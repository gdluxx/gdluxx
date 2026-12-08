/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { JobFilters } from '$lib/types/jobs';

const { db } = await vi.hoisted(async () => {
  const { default: Database } = await import('better-sqlite3');
  const { readFileSync } = await import('node:fs');
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(readFileSync(new URL('../src/lib/server/schema.sql', import.meta.url), 'utf8'));
  return { db: database };
});

vi.mock('$lib/server/database', () => ({
  openDatabase: () => db,
  getSharedDatabase: () => db,
}));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { jobManager } = await import('$lib/server/jobs/jobManager');
const { countJobs, readJobsPage, readJobListFacets, readApiKeyFilterOptions } =
  await import('$lib/server/jobs/jobsManager');
const { readScheduleFilterOptions } = await import('$lib/server/schedules/scheduleRunManager');
const { jobsDeleteSchema, jobsQuerySchema } =
  await import('$lib/server/validation/jobs-validation');

interface JobSeed {
  id: string;
  url?: string;
  status?: string;
  startTime?: number;
  source?: string | null;
  sourceKeyId?: string | null;
  sourceKeyName?: string | null;
  queuePayload?: string | null;
}

let createdAt = 0;

function insertJob(seed: JobSeed): void {
  createdAt += 1;
  db.prepare(
    `INSERT INTO jobs (id, url, status, startTime, queuePayload, source, sourceKeyId, sourceKeyName,
                       createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    seed.id,
    seed.url ?? `https://example.test/${seed.id}`,
    seed.status ?? 'success',
    seed.startTime ?? createdAt,
    seed.queuePayload ?? null,
    seed.source ?? null,
    seed.sourceKeyId ?? null,
    seed.sourceKeyName ?? null,
    createdAt,
    createdAt,
  );
}

function insertSchedule(id: string, name: string): void {
  db.prepare(
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt)
     VALUES ('u1', 'u', 'u@example.test', 1, 0, 0)`,
  ).run();
  db.prepare(
    `INSERT INTO schedules (id, userId, name, status, timezone, recurrence, startDate, misfirePolicy,
                            commandSource, siteOptionsSnapshot, createdAt, updatedAt)
     VALUES (?, 'u1', ?, 'paused', 'UTC', '{}', '2026-01-01', 'skip', '{}', '{}', 0, 0)`,
  ).run(id, name);
}

function linkRun(runId: string, scheduleId: string | null, scheduleName: string, jobId: string) {
  db.prepare(
    `INSERT OR IGNORE INTO schedule_runs (id, scheduleId, userId, scheduleName, trigger, outcome,
                                          scheduledFor, urlCount, createdAt, updatedAt)
     VALUES (?, ?, 'u1', ?, 'scheduled', 'launched', 0, 1, 0, 0)`,
  ).run(runId, scheduleId, scheduleName);
  db.prepare('INSERT INTO schedule_run_jobs (runId, jobId, url) VALUES (?, ?, ?)').run(
    runId,
    jobId,
    'https://example.test',
  );
}

function ids(filters: JobFilters): string[] {
  return readJobsPage({ limit: 100, offset: 0, filters, sort: 'time', dir: 'asc' }).map(
    (job) => job.id,
  );
}

function remainingIds(): string[] {
  return (db.prepare('SELECT id FROM jobs ORDER BY id').all() as Array<{ id: string }>).map(
    (row) => row.id,
  );
}

beforeEach(async () => {
  await jobManager.whenReady();
});

afterEach(() => {
  db.exec('DELETE FROM schedule_run_jobs; DELETE FROM schedule_runs; DELETE FROM schedules;');
  db.exec('DELETE FROM jobs;');
});

describe('URL search', () => {
  test('matches a case-insensitive substring', () => {
    insertJob({ id: 'a', url: 'https://www.Pixiv.net/artworks/1' });
    insertJob({ id: 'b', url: 'https://other.test/x' });

    expect(ids({ q: 'pixiv' })).toEqual(['a']);
  });

  test('treats % and _ as literal characters', () => {
    insertJob({ id: 'pct', url: 'https://example.test/100%25off' });
    insertJob({ id: 'plain', url: 'https://example.test/100x25off' });
    insertJob({ id: 'under', url: 'https://example.test/a_b' });
    insertJob({ id: 'nounder', url: 'https://example.test/aXb' });

    expect(ids({ q: '100%25' })).toEqual(['pct']);
    expect(ids({ q: 'a_b' })).toEqual(['under']);
  });
});

describe('date range', () => {
  beforeEach(() => {
    insertJob({ id: 'early', startTime: 1000 });
    insertJob({ id: 'mid', startTime: 2000 });
    insertJob({ id: 'late', startTime: 3000 });
  });

  test('from is inclusive', () => {
    expect(ids({ from: 2000 })).toEqual(['mid', 'late']);
  });

  test('to is inclusive', () => {
    expect(ids({ to: 2000 })).toEqual(['early', 'mid']);
  });

  test('from and to together', () => {
    expect(ids({ from: 1500, to: 2500 })).toEqual(['mid']);
  });
});

describe('source', () => {
  beforeEach(() => {
    insertSchedule('sched-live', 'Nightly');
    insertJob({ id: 'web', source: 'web' });
    insertJob({ id: 'key1', source: 'api_key', sourceKeyId: 'k1', sourceKeyName: 'Laptop' });
    insertJob({ id: 'key2', source: 'api_key', sourceKeyId: 'k2', sourceKeyName: 'Script' });
    insertJob({ id: 'live', source: 'schedule' });
    insertJob({ id: 'gone', source: 'schedule' });
    insertJob({ id: 'old' });
    linkRun('run-live', 'sched-live', 'Nightly', 'live');
    linkRun('run-gone', null, 'Weekly', 'gone');
  });

  test('by kind', () => {
    expect(ids({ source: { kind: 'web' } })).toEqual(['web']);
    expect(ids({ source: { kind: 'api_key' } })).toEqual(['key1', 'key2']);
    expect(ids({ source: { kind: 'schedule' } })).toEqual(['live', 'gone']);
  });

  test('unknown matches jobs from before source tracking', () => {
    expect(ids({ source: { kind: 'unknown' } })).toEqual(['old']);
  });

  test('a specific API key', () => {
    expect(ids({ source: { kind: 'key', keyId: 'k2' } })).toEqual(['key2']);
  });

  test('a live schedule by id', () => {
    expect(ids({ source: { kind: 'schedule_id', scheduleId: 'sched-live' } })).toEqual(['live']);
  });

  test('a deleted schedule by its saved name', () => {
    expect(ids({ source: { kind: 'schedule_name', scheduleName: 'Weekly' } })).toEqual(['gone']);
    expect(ids({ source: { kind: 'schedule_name', scheduleName: 'Nightly' } })).toEqual([]);
  });

  test('filter options list schedules (live by id, deleted by name) and keys', () => {
    expect(readScheduleFilterOptions()).toEqual([
      { scheduleId: 'sched-live', name: 'Nightly' },
      { scheduleId: null, name: 'Weekly' },
    ]);
    expect(readApiKeyFilterOptions()).toEqual([
      { keyId: 'k1', name: 'Laptop' },
      { keyId: 'k2', name: 'Script' },
    ]);
  });

  test('a renamed key is listed by its newest saved name', () => {
    insertJob({ id: 'key1b', source: 'api_key', sourceKeyId: 'k1', sourceKeyName: 'Desktop' });

    expect(readApiKeyFilterOptions()).toContainEqual({ keyId: 'k1', name: 'Desktop' });
  });
});

describe('combined filters, totals and facets', () => {
  beforeEach(() => {
    const payload = JSON.stringify({ version: 1 });
    insertJob({ id: 'p1', url: 'https://pixiv.test/1', status: 'error', queuePayload: payload });
    insertJob({ id: 'p2', url: 'https://pixiv.test/2', status: 'error' });
    insertJob({ id: 'p3', url: 'https://pixiv.test/3', status: 'success' });
    insertJob({ id: 'o1', url: 'https://other.test/1', status: 'error', queuePayload: payload });
  });

  test('every filter combines with AND and the total matches the page', () => {
    const filters: JobFilters = { q: 'pixiv', statuses: ['error'] };

    expect(ids(filters)).toEqual(['p1', 'p2']);
    expect(countJobs(filters)).toBe(2);
  });

  test('retryable keeps only failed jobs with a stored command', () => {
    expect(ids({ q: 'pixiv', retryable: true })).toEqual(['p1']);
  });

  test('facets count statuses within the non-status filters', () => {
    expect(readJobListFacets({ q: 'pixiv', statuses: ['success'], retryable: true })).toEqual({
      counts: { waiting: 0, running: 0, success: 1, no_action: 0, error: 2, total: 3 },
      retryableCount: 1,
    });
  });
});

describe('filtered delete', () => {
  test('deletes every match, including rows past the first page, and nothing else', async () => {
    for (let i = 0; i < 120; i += 1) {
      insertJob({ id: `m${String(i).padStart(3, '0')}`, url: `https://pixiv.test/${i}` });
    }
    insertJob({ id: 'keep', url: 'https://other.test/1' });

    const deleted = await jobManager.deleteMatchingJobs({ q: 'pixiv' });

    expect(deleted).toBe(120);
    expect(remainingIds()).toEqual(['keep']);
  });

  test('stops a waiting match through the in-memory path', async () => {
    const jobId = await jobManager.createQueuedJob(
      'https://pixiv.test/queued',
      {
        version: 1,
        policy: 'restricted',
        kind: 'single',
        url: 'https://pixiv.test/queued',
        cliArgs: [],
      },
      { kind: 'web' },
    );
    insertJob({ id: 'keep', url: 'https://other.test/1' });

    await jobManager.deleteMatchingJobs({ source: { kind: 'web' } });

    expect(await jobManager.getJob(jobId)).toBeUndefined();
    expect(remainingIds()).toEqual(['keep']);
  });

  test('no filters deletes everything', async () => {
    insertJob({ id: 'a' });
    insertJob({ id: 'b' });

    await jobManager.deleteMatchingJobs({});

    expect(remainingIds()).toEqual([]);
  });
});

describe('request schemas', () => {
  test('the list query parses filters into JobFilters', () => {
    const parsed = jobsQuerySchema.parse({
      q: '  pixiv ',
      status: 'error,success',
      from: '1000',
      to: '2000',
      source: 'schedule-name:My: schedule',
      retryable: '1',
    });

    expect(parsed.filters).toEqual({
      q: 'pixiv',
      statuses: ['error', 'success'],
      from: 1000,
      to: 2000,
      source: { kind: 'schedule_name', scheduleName: 'My: schedule' },
      retryable: true,
    });
  });

  test('no filter params yields empty filters', () => {
    expect(jobsQuerySchema.parse({}).filters).toEqual({});
  });

  test.each([
    { source: 'bogus' },
    { source: 'key:' },
    { from: '-1' },
    { status: 'nope' },
    { q: 'x'.repeat(201) },
  ])('rejects %o', (input) => {
    expect(jobsQuerySchema.safeParse(input).success).toBe(false);
  });

  test('delete accepts filters only together with all', () => {
    expect(jobsDeleteSchema.safeParse({ all: true, filters: { q: 'x' } }).success).toBe(true);
    expect(jobsDeleteSchema.safeParse({ ids: ['a'], filters: { q: 'x' } }).success).toBe(false);
    expect(jobsDeleteSchema.safeParse({ all: true, filters: { nope: '1' } }).success).toBe(false);
  });
});
