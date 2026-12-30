/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { openDatabase } from '$lib/server/database';
import type { JobOutput } from '$lib/server/jobs/jobManager';
import { serverLogger } from '$lib/server/logger';
import type {
  JobFilters,
  JobFilterOptions,
  JobListFacets,
  JobListItem,
  JobSource,
  JobSourceKind,
  JobStatus,
  JobsSummary,
} from '$lib/types/jobs';
import type { SelectedJob } from '$lib/utils/jobSelection';

const db = openDatabase();

function getCurrentTimestamp(): number {
  return Date.now();
}

export interface DatabaseJob {
  id: string;
  url: string;
  status: JobStatus;
  startTime: number;
  endTime?: number;
  exitCode?: number;
  downloadCount: number;
  skipCount: number;
  batchCount?: number;
  queuePayload?: string;
  retryOfJobId?: string;
  source?: JobSource;
  outputs: JobOutput[];
}

export interface JobsPageOptions {
  limit: number;
  offset: number;
  filters: JobFilters;
  sort: 'time' | 'downloads';
  dir: 'asc' | 'desc';
}

interface JobListRow {
  id: string;
  url: string;
  status: string;
  startTime: number;
  endTime: number | null;
  exitCode: number | null;
  downloadCount: number;
  skipCount: number;
  batchCount: number | null;
  retryOfJobId: string | null;
  retriedByJobId: string | null;
  retryable: number;
  source: string | null;
  sourceKeyName: string | null;
}

interface SourceRow {
  source: string | null;
  sourceKeyId: string | null;
  sourceKeyName: string | null;
}

export interface QueuedJobRow {
  id: string;
  url: string;
  queuePayload: string | null;
}

export type MatchingJobsResult =
  | { overflow: false; jobs: SelectedJob[] }
  | { overflow: true; total: number };

export interface RetrySourceRow {
  id: string;
  url: string;
  status: string;
  batchCount: number | null;
  queuePayload: string | null;
  retriedByJobId: string | null;
  source: JobSource | undefined;
}

const VALID_STATUSES: readonly JobStatus[] = [
  'waiting',
  'running',
  'success',
  'no_action',
  'error',
];

const SORT_COLUMN_MAP: Record<JobsPageOptions['sort'], string> = {
  time: 'startTime',
  downloads: 'downloadCount',
};

// Correlated against an unaliased outer `FROM jobs`.
const RETRY_CHILD_SQL = 'SELECT child.id FROM jobs child WHERE child.retryOfJobId = jobs.id';
const RETRIED_BY_SQL = `(${RETRY_CHILD_SQL} ORDER BY child.createdAt DESC, child.rowid DESC LIMIT 1)`;
const RETRYABLE_SQL = `(status = 'error' AND queuePayload IS NOT NULL AND NOT EXISTS (${RETRY_CHILD_SQL}))`;

const JOB_LIST_COLUMNS = `id, url, status, startTime, endTime, exitCode, downloadCount, skipCount, batchCount,
  retryOfJobId, ${RETRIED_BY_SQL} AS retriedByJobId, ${RETRYABLE_SQL} AS retryable, source, sourceKeyName`;

const JOB_SOURCE_KINDS: readonly JobSourceKind[] = ['web', 'api_key', 'schedule'];

const SCHEDULE_LINK_SQL =
  'SELECT 1 FROM schedule_run_jobs srj JOIN schedule_runs sr ON sr.id = srj.runId WHERE srj.jobId = jobs.id';

const EMPTY_FACETS: JobListFacets = {
  counts: { waiting: 0, running: 0, success: 0, no_action: 0, error: 0, total: 0 },
  retryableCount: 0,
};

// Staying clear of SQLite's bound parameter ceiling
const DELETE_CHUNK_SIZE = 500;

const MAX_JOB_OUTPUTS = 10000;

function coerceStatus(status: string, jobId: string): JobStatus {
  if (VALID_STATUSES.includes(status as JobStatus)) {
    return status as JobStatus;
  }
  serverLogger.error('Invalid job status found, defaulting to error', {
    invalidStatus: status,
    jobId,
  });
  return 'error';
}

function mapListRow(row: JobListRow): JobListItem {
  return {
    id: row.id,
    url: row.url,
    status: coerceStatus(row.status, row.id),
    startTime: row.startTime,
    endTime: row.endTime ?? undefined,
    exitCode: row.exitCode ?? undefined,
    downloadCount: row.downloadCount || 0,
    skipCount: row.skipCount || 0,
    batchCount: row.batchCount ?? undefined,
    retryOfJobId: row.retryOfJobId ?? undefined,
    retriedByJobId: row.retriedByJobId ?? undefined,
    retryable: Boolean(row.retryable),
    source: coerceSourceKind(row.source),
    sourceKeyName: row.sourceKeyName ?? undefined,
  };
}

function coerceSourceKind(value: string | null): JobSourceKind | undefined {
  return JOB_SOURCE_KINDS.includes(value as JobSourceKind) ? (value as JobSourceKind) : undefined;
}

function toJobSource(row: SourceRow): JobSource | undefined {
  const kind = coerceSourceKind(row.source);
  if (!kind) {
    return undefined;
  }
  return {
    kind,
    keyId: row.sourceKeyId ?? undefined,
    keyName: row.sourceKeyName ?? undefined,
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Every list, count, selection and retry query filters through this, so they cannot disagree. */
export function buildJobFilter(filters: JobFilters): {
  where: string;
  params: Array<string | number>;
} {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  const statuses = filters.statuses ?? [];
  if (statuses.length > 0) {
    // Dropping an invalid status could empty the list and remove the clause entirely.
    if (hasInvalidStatus(statuses)) {
      clauses.push('0');
    } else {
      clauses.push(`status IN (${statuses.map(() => '?').join(', ')})`);
      params.push(...statuses);
    }
  }
  if (filters.q) {
    clauses.push("url LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(filters.q)}%`);
  }
  if (filters.from !== undefined) {
    clauses.push('startTime >= ?');
    params.push(filters.from);
  }
  if (filters.to !== undefined) {
    clauses.push('startTime <= ?');
    params.push(filters.to);
  }
  if (filters.retryable) {
    clauses.push(RETRYABLE_SQL);
  }

  const source = filters.source;
  if (source) {
    switch (source.kind) {
      case 'unknown':
        clauses.push('source IS NULL');
        break;
      case 'key':
        clauses.push("source = 'api_key' AND sourceKeyId = ?");
        params.push(source.keyId);
        break;
      case 'schedule_id':
        clauses.push(`EXISTS (${SCHEDULE_LINK_SQL} AND sr.scheduleId = ?)`);
        params.push(source.scheduleId);
        break;
      case 'schedule_name':
        clauses.push(
          `EXISTS (${SCHEDULE_LINK_SQL} AND sr.scheduleId IS NULL AND sr.scheduleName = ?)`,
        );
        params.push(source.scheduleName);
        break;
      default:
        clauses.push('source = ?');
        params.push(source.kind);
    }
  }

  return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function hasInvalidStatus(statuses: readonly string[]): boolean {
  return statuses.some((status) => !VALID_STATUSES.includes(status as JobStatus));
}

/** Throws on a read failure: an empty page would look like an empty list. */
export function readJobsPage(options: JobsPageOptions): JobListItem[] {
  try {
    const column = SORT_COLUMN_MAP[options.sort] ?? 'startTime';
    const direction = options.dir === 'asc' ? 'ASC' : 'DESC';

    const { where, params } = buildJobFilter(options.filters);
    params.push(options.limit, options.offset);

    const stmt = db.prepare(`
      SELECT ${JOB_LIST_COLUMNS}
      FROM jobs
      ${where}
      ORDER BY ${column} ${direction}, id DESC
      LIMIT ? OFFSET ?
    `);
    const rows = stmt.all(...params) as JobListRow[];
    return rows.map(mapListRow);
  } catch (error) {
    serverLogger.error('Error reading jobs page from database:', error);
    throw new Error('Failed to read jobs.', { cause: error });
  }
}

/** Throws on a read failure. */
export function countJobs(filters: JobFilters): number {
  try {
    const { where, params } = buildJobFilter(filters);
    const row = db.prepare(`SELECT COUNT(*) as count FROM jobs ${where}`).get(...params) as {
      count: number;
    };
    return row.count;
  } catch (error) {
    serverLogger.error('Error counting jobs in database:', error);
    throw new Error('Failed to count jobs.', { cause: error });
  }
}

/** Status chip counts: every filter applied except status and retryable themselves. Throws on a read failure. */
export function readJobListFacets(filters: JobFilters): JobListFacets {
  try {
    const base = { ...filters, statuses: undefined, retryable: undefined };
    const { where, params } = buildJobFilter(base);
    const grouped = db
      .prepare(`SELECT status, COUNT(*) as count FROM jobs ${where} GROUP BY status`)
      .all(...params) as Array<{ status: string; count: number }>;

    const counts = { ...EMPTY_FACETS.counts };
    for (const row of grouped) {
      counts[coerceStatus(row.status, 'facets')] += row.count;
      counts.total += row.count;
    }

    const retryable = buildJobFilter({ ...base, retryable: true });
    const { count } = db
      .prepare(`SELECT COUNT(*) as count FROM jobs ${retryable.where}`)
      .get(...retryable.params) as { count: number };

    return { counts, retryableCount: count };
  } catch (error) {
    serverLogger.error('Error reading job list facets from database:', error);
    throw new Error('Failed to read job list facets.', { cause: error });
  }
}

/**
 * Membership and status are fixed by this read. Above the cap only the total
 * is returned, counted inside the same read transaction so both come from one
 * snapshot. Throws on invalid statuses and on read failures.
 */
export function readMatchingJobs(filters: JobFilters, cap: number): MatchingJobsResult {
  if (filters.statuses && hasInvalidStatus(filters.statuses)) {
    throw new Error('Invalid job status filter.');
  }
  const { where, params } = buildJobFilter(filters);
  try {
    return db.transaction((): MatchingJobsResult => {
      const rows = db
        .prepare(
          `SELECT id, url, status, startTime FROM jobs ${where}
           ORDER BY startTime DESC, id DESC LIMIT ?`,
        )
        .all(...params, cap + 1) as Array<{
        id: string;
        url: string;
        status: string;
        startTime: number;
      }>;
      if (rows.length <= cap) {
        return {
          overflow: false,
          jobs: rows.map((row) => ({
            id: row.id,
            url: row.url,
            status: coerceStatus(row.status, row.id),
            startTime: row.startTime,
          })),
        };
      }
      const { count } = db
        .prepare(`SELECT COUNT(*) as count FROM jobs ${where}`)
        .get(...params) as { count: number };
      return { overflow: true, total: count };
    })();
  } catch (error) {
    serverLogger.error('Error reading matching jobs from database:', error);
    throw new Error('Failed to read matching jobs.', { cause: error });
  }
}

export function readJobSource(id: string): JobSource | undefined {
  try {
    const row = db
      .prepare('SELECT source, sourceKeyId, sourceKeyName FROM jobs WHERE id = ?')
      .get(id) as SourceRow | undefined;
    return row ? toJobSource(row) : undefined;
  } catch (error) {
    serverLogger.error('Error reading job source from database:', error);
    return undefined;
  }
}

/** Keys are listed by their most recently saved name. */
export function readApiKeyFilterOptions(): JobFilterOptions['apiKeys'] {
  try {
    const rows = db
      .prepare(
        `SELECT sourceKeyId AS keyId,
                (SELECT j2.sourceKeyName FROM jobs j2
                  WHERE j2.sourceKeyId = jobs.sourceKeyId
                  ORDER BY j2.createdAt DESC LIMIT 1) AS name
         FROM jobs
         WHERE source = 'api_key' AND sourceKeyId IS NOT NULL
         GROUP BY sourceKeyId
         ORDER BY name COLLATE NOCASE`,
      )
      .all() as Array<{ keyId: string; name: string | null }>;
    return rows.map((row) => ({ keyId: row.keyId, name: row.name ?? 'Unnamed key' }));
  } catch (error) {
    serverLogger.error('Error reading API key filter options from database:', error);
    return [];
  }
}

export function readJobsSummary(): JobsSummary {
  try {
    const counts = { waiting: 0, running: 0, success: 0, no_action: 0, error: 0, total: 0 };
    const totals = { downloads: 0, skips: 0 };

    const grouped = db
      .prepare(
        `SELECT status, COUNT(*) as count, SUM(downloadCount) as downloads, SUM(skipCount) as skips
         FROM jobs
         GROUP BY status`,
      )
      .all() as Array<{
      status: string;
      count: number;
      downloads: number | null;
      skips: number | null;
    }>;

    for (const row of grouped) {
      const status = coerceStatus(row.status, 'summary');
      counts[status] += row.count;
      counts.total += row.count;
      totals.downloads += row.downloads ?? 0;
      totals.skips += row.skips ?? 0;
    }

    const { retryableFailedCount } = db
      .prepare(`SELECT COUNT(*) AS retryableFailedCount FROM jobs WHERE ${RETRYABLE_SQL}`)
      .get() as { retryableFailedCount: number };

    const runningRows = db.prepare("SELECT id FROM jobs WHERE status = 'running'").all() as Array<{
      id: string;
    }>;
    const runningJobIds = runningRows.map((row) => row.id);

    const recentRows = db
      .prepare(
        `SELECT ${JOB_LIST_COLUMNS}
         FROM jobs
         ORDER BY startTime DESC, id DESC
         LIMIT 5`,
      )
      .all() as JobListRow[];
    const recent = recentRows.map(mapListRow);

    return { counts, totals, retryableFailedCount, runningJobIds, recent };
  } catch (error) {
    serverLogger.error('Error reading jobs summary from database:', error);
    return {
      counts: { waiting: 0, running: 0, success: 0, no_action: 0, error: 0, total: 0 },
      totals: { downloads: 0, skips: 0 },
      retryableFailedCount: 0,
      runningJobIds: [],
      recent: [],
    };
  }
}

export function readRunningJobIds(): string[] {
  try {
    const rows = db.prepare("SELECT id FROM jobs WHERE status = 'running'").all() as Array<{
      id: string;
    }>;
    return rows.map((row) => row.id);
  } catch (error) {
    serverLogger.error('Error reading running job ids from database:', error);
    return [];
  }
}

export function readJobById(id: string): JobListItem | undefined {
  try {
    const row = db.prepare(`SELECT ${JOB_LIST_COLUMNS} FROM jobs WHERE id = ?`).get(id) as
      | JobListRow
      | undefined;
    return row ? mapListRow(row) : undefined;
  } catch (error) {
    serverLogger.error('Error reading job by id from database:', error);
    return undefined;
  }
}

export function readJobsByIds(ids: string[]): JobListItem[] {
  if (ids.length === 0) {
    return [];
  }
  try {
    const rows = db
      .prepare(
        `SELECT ${JOB_LIST_COLUMNS} FROM jobs WHERE id IN (${ids.map(() => '?').join(', ')})`,
      )
      .all(...ids) as JobListRow[];
    return rows.map(mapListRow);
  } catch (error) {
    serverLogger.error('Error reading jobs by ids from database:', error);
    // Never return [] here, callers read a missing id as a deleted job.
    throw error;
  }
}

export function readJobOutputs(id: string): JobOutput[] {
  try {
    const rows = db
      .prepare(
        `SELECT type, data, timestamp
         FROM job_outputs
         WHERE jobId = ?
         ORDER BY timestamp DESC, id DESC
         LIMIT ?`,
      )
      .all(id, MAX_JOB_OUTPUTS) as Array<{ type: string; data: string; timestamp: number }>;
    return rows.reverse().map((row) => ({
      type: row.type as JobOutput['type'],
      data: row.data,
      timestamp: row.timestamp,
    }));
  } catch (error) {
    serverLogger.error('Error reading job outputs from database:', error);
    return [];
  }
}

function insertJob(job: Omit<DatabaseJob, 'outputs'>): void {
  const now = getCurrentTimestamp();

  db.prepare(
    `
      INSERT INTO jobs (id, url, status, startTime, endTime, exitCode, downloadCount, skipCount,
                        batchCount, queuePayload, retryOfJobId, source, sourceKeyId, sourceKeyName,
                        createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  ).run(
    job.id,
    job.url,
    job.status,
    job.startTime,
    job.endTime || null,
    job.exitCode || null,
    job.downloadCount || 0,
    job.skipCount || 0,
    job.batchCount || null,
    job.queuePayload || null,
    job.retryOfJobId || null,
    job.source?.kind ?? null,
    job.source?.keyId ?? null,
    job.source?.keyName ?? null,
    now,
    now,
  );
}

export async function createJob(job: Omit<DatabaseJob, 'outputs'>): Promise<void> {
  try {
    insertJob(job);
  } catch (error) {
    serverLogger.error('Error creating job in database:', error);
    throw new Error('Failed to create job.', { cause: error });
  }
}

export function readRetrySource(id: string): RetrySourceRow | undefined {
  try {
    const row = db
      .prepare(
        `SELECT id, url, status, batchCount, queuePayload, ${RETRIED_BY_SQL} AS retriedByJobId,
                source, sourceKeyId, sourceKeyName
         FROM jobs WHERE id = ?`,
      )
      .get(id) as (Omit<RetrySourceRow, 'source'> & SourceRow) | undefined;
    if (!row) {
      return undefined;
    }
    const { source, sourceKeyId, sourceKeyName, ...rest } = row;
    return { ...rest, source: toJobSource({ source, sourceKeyId, sourceKeyName }) };
  } catch (error) {
    serverLogger.error('Error reading retry source job from database:', error);
    return undefined;
  }
}

/**
 * Returns false, inserting nothing, when the parent stopped being retryable
 * after the caller read it.
 */
export function createRetryJob(
  job: Omit<DatabaseJob, 'outputs'> & { retryOfJobId: string },
): boolean {
  try {
    return db.transaction((): boolean => {
      const parent = db
        .prepare(`SELECT ${RETRYABLE_SQL} AS retryable FROM jobs WHERE id = ?`)
        .get(job.retryOfJobId) as { retryable: number } | undefined;
      if (!parent?.retryable) {
        return false;
      }
      insertJob(job);
      return true;
    })();
  } catch (error) {
    serverLogger.error('Error creating retry job in database:', error);
    throw new Error('Failed to create retry job.', { cause: error });
  }
}

export function readRetryableFailedJobIds(limit: number, filters: JobFilters = {}): string[] {
  try {
    const { where, params } = buildJobFilter({ ...filters, retryable: true });
    const rows = db
      .prepare(`SELECT id FROM jobs ${where} ORDER BY createdAt, rowid LIMIT ?`)
      .all(...params, limit) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  } catch (error) {
    serverLogger.error('Error reading retryable failed jobs from database:', error);
    return [];
  }
}

export async function updateJob(
  jobId: string,
  updates: Partial<
    Pick<DatabaseJob, 'status' | 'endTime' | 'exitCode' | 'downloadCount' | 'skipCount'> & {
      queuePayload: string | null;
    }
  >,
): Promise<void> {
  try {
    const now = getCurrentTimestamp();
    const setParts: string[] = [];
    const values: Array<string | number | null> = [];

    if (updates.status !== undefined) {
      setParts.push('status = ?');
      values.push(updates.status);
    }
    if (updates.endTime !== undefined) {
      setParts.push('endTime = ?');
      values.push(updates.endTime);
    }
    if (updates.exitCode !== undefined) {
      setParts.push('exitCode = ?');
      values.push(updates.exitCode);
    }
    if (updates.downloadCount !== undefined) {
      setParts.push('downloadCount = ?');
      values.push(updates.downloadCount);
    }
    if (updates.skipCount !== undefined) {
      setParts.push('skipCount = ?');
      values.push(updates.skipCount);
    }
    if (updates.queuePayload !== undefined) {
      setParts.push('queuePayload = ?');
      values.push(updates.queuePayload);
    }

    if (setParts.length === 0) {
      return;
    }

    setParts.push('updatedAt = ?');
    values.push(now);
    values.push(jobId);

    const stmt = db.prepare(`
      UPDATE jobs 
      SET ${setParts.join(', ')} 
      WHERE id = ?
    `);

    stmt.run(...values);
  } catch (error) {
    serverLogger.error('Error updating job in database:', error);
    throw new Error('Failed to update job.', { cause: error });
  }
}

export function readWaitingJobs(): QueuedJobRow[] {
  try {
    return db
      .prepare(
        "SELECT id, url, queuePayload FROM jobs WHERE status = 'waiting' ORDER BY createdAt, rowid",
      )
      .all() as QueuedJobRow[];
  } catch (error) {
    serverLogger.error('Error reading waiting jobs from database:', error);
    return [];
  }
}

export function readRunningPayloads(): Array<Pick<QueuedJobRow, 'id' | 'queuePayload'>> {
  try {
    return db.prepare("SELECT id, queuePayload FROM jobs WHERE status = 'running'").all() as Array<
      Pick<QueuedJobRow, 'id' | 'queuePayload'>
    >;
  } catch (error) {
    serverLogger.error('Error reading running jobs from database:', error);
    return [];
  }
}

// Returns false when the job is no longer waiting (deleted or already started)
export function reserveWaitingJob(id: string, startTime: number): boolean {
  try {
    const result = db
      .prepare(
        "UPDATE jobs SET status = 'running', startTime = ?, updatedAt = ? WHERE id = ? AND status = 'waiting'",
      )
      .run(startTime, getCurrentTimestamp(), id);
    return result.changes > 0;
  } catch (error) {
    serverLogger.error('Error reserving waiting job in database:', error);
    throw new Error('Failed to reserve waiting job.', { cause: error });
  }
}

export async function addJobOutput(jobId: string, output: JobOutput): Promise<void> {
  try {
    const stmt = db.prepare(`
      INSERT INTO job_outputs (jobId, type, data, timestamp)
      VALUES (?, ?, ?, ?)
    `);

    stmt.run(jobId, output.type, output.data, output.timestamp);
  } catch (error) {
    serverLogger.error('Error adding job output to database:', error);
    throw new Error('Failed to add job output.', { cause: error });
  }
}

/**
 * Deletes in one transaction and returns the IDs whose rows it removed. IDs
 * with no row are left out, so the result never exceeds the distinct input.
 * Throws, with every chunk rolled back, if any statement fails.
 */
export function deleteJobsByIds(ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return [];
  }
  try {
    // Foreign key constraints will automatically delete related job_outputs
    const deleteMany = db.transaction((jobIds: string[]): string[] => {
      const deleted: string[] = [];
      for (let i = 0; i < jobIds.length; i += DELETE_CHUNK_SIZE) {
        const chunk = jobIds.slice(i, i + DELETE_CHUNK_SIZE);
        const rows = db
          .prepare(`DELETE FROM jobs WHERE id IN (${chunk.map(() => '?').join(', ')}) RETURNING id`)
          .all(...chunk) as Array<{ id: string }>;
        for (const row of rows) {
          deleted.push(row.id);
        }
      }
      return deleted;
    });
    return deleteMany(unique);
  } catch (error) {
    serverLogger.error('Error deleting jobs from database:', error);
    throw new Error('Failed to delete jobs.', { cause: error });
  }
}
