/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { browser } from '$app/environment';
import type { JobOutput } from '$lib/server/jobs/jobManager';
import {
  isActiveJobStatus,
  type JobFilters,
  type JobListFacets,
  type JobListItem,
  type JobStatus,
  type JobsSummary,
} from '$lib/types/jobs';
import { filtersToApiParams, hasActiveFilter } from '$lib/utils/jobFilters';
import type { SelectedJob } from '$lib/utils/jobSelection';
import { isOutdatedStatus, pickPollBatch, pickStreamedJobs } from '$lib/utils/jobStreams';
import {
  beginLoadMore,
  beginReset,
  beginViewChange,
  createListGate,
  finishReset,
  isCurrent,
  isReadyAndCurrent,
  liveChangeAffectsMembership,
  readyToken,
  seedGate,
  type ListGate,
  type ListToken,
  type LiveRowChange,
} from '$lib/utils/jobsListGate';
import { isSubmittableOption } from '$lib/utils/commandOptions';
import type { OptionWithSource } from '$lib/types/command-form';
import { clientLogger as logger } from '$lib/client/logger';

export interface ClientJob {
  id: string;
  url: string;
  status: JobStatus;
  output: JobOutput[];
  startTime: number;
  endTime?: number;
  exitCode?: number;
  downloadCount: number;
  skipCount: number;
  batchCount?: number;
  retryOfJobId?: string;
  retriedByJobId?: string;
  retryable: boolean;
  isVisible: boolean;
  eventSource?: EventSource;
}

export interface BatchUrlResult {
  jobId?: string;
  url: string;
  success: boolean;
  status?: 'waiting' | 'running';
  message?: string;
  error?: string;
}

export interface BatchJobStartResult {
  overallSuccess: boolean;
  results: BatchUrlResult[];
  error?: string;
}

export type RetryJobResult = { success: true; jobId: string } | { success: false; error: string };

export type DeleteJobsResult =
  | { success: true; deletedCount: number }
  | { success: false; error: string };

export type DeleteJobResult = { success: true } | { success: false; error: string };

export type FetchMatchingJobsResult =
  | { ok: true; jobs: SelectedJob[] }
  | { ok: false; stale: true }
  | { ok: false; stale: false; error: string };

export interface SeedState {
  ready: boolean;
  error: string | null;
}

type JobsRemovedListener = (ids: readonly string[]) => void;

export type RetryAllFailedJobsResult =
  | { success: true; total: number; accepted: number; failed: number }
  | { success: false; error: string };

interface NewJob {
  id: string;
  url: string;
  status: JobStatus;
  batchCount?: number;
  retryOfJobId?: string;
}

export interface ListParams {
  filters: JobFilters;
  sort: 'time' | 'downloads';
  dir: 'asc' | 'desc';
}

const DEFAULT_LIST_PARAMS: ListParams = { filters: {}, sort: 'time', dir: 'desc' };

const LIST_PAGE_SIZE = 50;
const JOB_POLL_INTERVAL_MS = 3000;
const MAX_JOB_POLL_IDS = 100;
// Browsers only allow about six connections per site, shared by every tab
const MAX_JOB_STREAMS = 2;
const HIDDEN_PAGE_PAUSE_MS = 60_000;

function zeroSummary(): JobsSummary {
  return {
    counts: { waiting: 0, running: 0, success: 0, no_action: 0, error: 0, total: 0 },
    totals: { downloads: 0, skips: 0 },
    retryableFailedCount: 0,
    runningJobIds: [],
    recent: [],
  };
}

// Paginated job list (metadata only, no output transcripts)
let listJobs = $state<JobListItem[]>([]);
let listTotal = $state(0);
let listOffset = $state(0);
let listLoading = $state(false);
let listLoadingMore = $state(false);
let listParams = $state<ListParams>(DEFAULT_LIST_PARAMS);
let listFacets = $state<JobListFacets | null>(null);
const listGate = $state<ListGate>(createListGate());
let listError = $state<string | null>(null);
let loadMoreError = $state<string | null>(null);
// Set from navigation start until the next seed, so nothing reloads the outgoing view.
let listNavigating = $state(false);
let liveRefreshScheduled = false;
// A listener registry, not rendered state.
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const removalListeners = new Set<JobsRemovedListener>();

// Cheap, always-fresh aggregate counts/totals for the whole job set
let summary = $state<JobsSummary>(zeroSummary());

// Full job records, output is only kept for jobs that are visible (modal open)
let detailJobs = $state<Record<string, ClientJob>>({});

let isJobListModalOpen = $state(false);

let jobPollTimer: ReturnType<typeof setTimeout> | undefined;
let jobPollOffset = 0;
let livePaused = false;

const visibleJobs = $derived(Object.values(detailJobs).filter((job) => job.isVisible));

const jobCount = $derived(summary.counts.total);
const runningJobCount = $derived(summary.counts.running);
const waitingJobCount = $derived(summary.counts.waiting);
const successJobCount = $derived(summary.counts.success);
const noActionJobCount = $derived(summary.counts.no_action);
const errorJobCount = $derived(summary.counts.error);
const totalDownloads = $derived(summary.totals.downloads);
const totalSkips = $derived(summary.totals.skips);
const hasMoreListJobs = $derived(listJobs.length < listTotal);

function buildListQuery(offset: number): string {
  const params = filtersToApiParams(listParams.filters);
  params.set('limit', String(LIST_PAGE_SIZE));
  params.set('offset', String(offset));
  params.set('sort', listParams.sort);
  params.set('dir', listParams.dir);
  return `/api/jobs?${params}`;
}

function filtersBody(): Record<string, string> | undefined {
  return hasActiveFilter(listParams.filters)
    ? Object.fromEntries(filtersToApiParams(listParams.filters))
    : undefined;
}

interface ListPagePayload {
  jobs: JobListItem[];
  total: number;
  facets?: JobListFacets;
}

async function fetchListPage(query: string): Promise<ListPagePayload | string> {
  try {
    const response = await fetch(query);
    const payload = await response.json();
    if (response.ok && payload.success && payload.data) {
      return payload.data as ListPagePayload;
    }
    return payload.error ?? 'Failed to load jobs.';
  } catch (error) {
    logger.error('Failed to load jobs list:', error);
    return 'Failed to load jobs.';
  }
}

function applyListPage(page: ListPagePayload, reset: boolean): void {
  listFacets = page.facets ?? null;
  if (reset) {
    listJobs = page.jobs;
  } else {
    const existingIds = new Set(listJobs.map((job) => job.id));
    listJobs = [...listJobs, ...page.jobs.filter((job) => !existingIds.has(job.id))];
  }
  listTotal = page.total;
  listOffset = listJobs.length;
  scheduleJobPoll();
}

async function resetList(): Promise<void> {
  if (!browser || listNavigating) {
    return;
  }
  const token = beginReset(listGate);
  listLoading = true;
  listLoadingMore = false;
  loadMoreError = null;

  const result = await fetchListPage(buildListQuery(0));
  if (!finishReset(listGate, token, typeof result !== 'string')) {
    return;
  }
  listLoading = false;
  if (typeof result === 'string') {
    listError = result;
    return;
  }
  listError = null;
  applyListPage(result, true);
}

async function appendListPage(): Promise<void> {
  if (!browser || listLoadingMore || listLoading || listJobs.length >= listTotal) {
    return;
  }
  const token = beginLoadMore(listGate);
  if (!token) {
    return;
  }
  listLoadingMore = true;
  loadMoreError = null;

  const result = await fetchListPage(buildListQuery(listOffset));
  if (!isCurrent(listGate, token)) {
    return;
  }
  listLoadingMore = false;
  if (typeof result === 'string') {
    loadMoreError = result;
    return;
  }
  applyListPage(result, false);
}

function loadListPage(reset: boolean): Promise<void> {
  return reset ? resetList() : appendListPage();
}

function loadMore(): Promise<void> {
  return appendListPage();
}

function setListParams(params: ListParams): void {
  beginViewChange(listGate);
  listParams = params;
  listError = null;
  void resetList();
}

/** Navigation has begun: pending list responses and actions belong to the outgoing view. */
function invalidateView(): void {
  beginViewChange(listGate);
  listNavigating = true;
}

/** Navigation was canceled or failed: reload the view that is still shown. */
function recoverView(): void {
  listNavigating = false;
  void resetList();
}

// Called before the change is applied, so a list response issued earlier
// cannot mark the changed list ready.
function noteLiveRowChange(jobId: string, change: LiveRowChange): void {
  if (!listJobs.some((row) => row.id === jobId)) {
    return;
  }
  if (!liveChangeAffectsMembership(listParams.filters, change)) {
    return;
  }
  beginReset(listGate);
  listLoadingMore = false;
  if (liveRefreshScheduled || listNavigating) {
    return;
  }
  liveRefreshScheduled = true;
  setTimeout(() => {
    liveRefreshScheduled = false;
    void resetList();
  }, 0);
}

function onJobsRemoved(listener: JobsRemovedListener): () => void {
  removalListeners.add(listener);
  return () => removalListeners.delete(listener);
}

function notifyRemoved(ids: readonly string[]): void {
  if (ids.length === 0) {
    return;
  }
  for (const listener of removalListeners) {
    try {
      listener(ids);
    } catch (error) {
      logger.error('Jobs removal listener failed:', error);
    }
  }
}

/** Captures the jobs matching the committed filters, as the server reads them. */
async function fetchMatchingJobs(): Promise<FetchMatchingJobsResult> {
  const token: ListToken | null = readyToken(listGate);
  if (!browser || !token) {
    return { ok: false, stale: true };
  }
  const params = filtersToApiParams(listParams.filters);
  try {
    const response = await fetch(`/api/jobs/ids?${params}`);
    const payload = await response.json();
    if (!isReadyAndCurrent(listGate, token)) {
      return { ok: false, stale: true };
    }
    if (!response.ok || !payload.success || !payload.data) {
      return { ok: false, stale: false, error: payload.error ?? 'Failed to select jobs.' };
    }
    return { ok: true, jobs: payload.data.jobs as SelectedJob[] };
  } catch (error) {
    logger.error('Failed to select matching jobs:', error);
    if (!isReadyAndCurrent(listGate, token)) {
      return { ok: false, stale: true };
    }
    return { ok: false, stale: false, error: 'Failed to select jobs.' };
  }
}

async function loadSummary(): Promise<void> {
  if (!browser) {
    return;
  }
  try {
    const response = await fetch('/api/jobs/summary');
    const payload = await response.json();
    if (payload.success && payload.data) {
      summary = payload.data as JobsSummary;
    }
  } catch (error) {
    logger.error('Failed to load jobs summary:', error);
  }
}

function createClientJob(id: string, seed?: Partial<JobListItem>): ClientJob {
  return {
    id,
    url: seed?.url ?? '',
    status: seed?.status ?? 'running',
    output: [],
    startTime: seed?.startTime ?? Date.now(),
    endTime: seed?.endTime,
    exitCode: seed?.exitCode,
    downloadCount: seed?.downloadCount ?? 0,
    skipCount: seed?.skipCount ?? 0,
    batchCount: seed?.batchCount,
    retryOfJobId: seed?.retryOfJobId,
    retriedByJobId: seed?.retriedByJobId,
    retryable: seed?.retryable ?? false,
    isVisible: false,
    eventSource: undefined,
  };
}

function ensureDetailJob(id: string, seed?: Partial<JobListItem>): ClientJob {
  let job = detailJobs[id];
  if (!job) {
    job = createClientJob(id, seed);
    detailJobs[id] = job;
  }
  return job;
}

function findListRow(id: string): JobListItem | undefined {
  return listJobs.find((job) => job.id === id) ?? summary.recent.find((job) => job.id === id);
}

function addNewJob(newJob: NewJob, isVisible: boolean): void {
  const startTime = Date.now();
  detailJobs[newJob.id] = {
    ...createClientJob(newJob.id, { ...newJob, startTime }),
    isVisible,
  };

  // The new job may not match an active filter so it appears on the next reload
  if (!hasActiveFilter(listParams.filters)) {
    listJobs.unshift({
      id: newJob.id,
      url: newJob.url,
      status: newJob.status,
      startTime,
      downloadCount: 0,
      skipCount: 0,
      batchCount: newJob.batchCount,
      retryOfJobId: newJob.retryOfJobId,
      retryable: false,
    });
    listTotal += 1;
    listOffset += 1;
  }

  summary.counts[newJob.status] += 1;
  summary.counts.total += 1;
  if (newJob.status === 'running') {
    summary.runningJobIds.push(newJob.id);
  }

  if (isVisible) {
    syncStreams();
  }
  scheduleJobPoll();
}

function markRetried(jobId: string, retriedByJobId: string): void {
  if (listJobs.some((row) => row.id === jobId && row.retryable)) {
    noteLiveRowChange(jobId, { retryable: true });
  }
  for (const target of [detailJobs[jobId], ...listJobs, ...summary.recent]) {
    if (target?.id === jobId) {
      target.retriedByJobId = retriedByJobId;
      target.retryable = false;
    }
  }
}

async function startJob(
  urls: string[],
  selectedOptions = new Map<string, OptionWithSource>(),
  excludedOptions: string[] = [],
): Promise<BatchJobStartResult> {
  if (!browser) {
    return {
      overallSuccess: false,
      results: urls.map((url) => ({
        url,
        success: false,
        error: 'Cannot start job during SSR',
      })),
    };
  }
  if (!urls || urls.length === 0) {
    return {
      overallSuccess: false,
      results: [],
    };
  }

  // Convert OptionWithSource map to key-value for API
  const optionsArray = Array.from(selectedOptions.entries())
    .filter(([key, data]) => isSubmittableOption(key, data))
    .map(([key, data]) => [key, data.value]);

  try {
    const response: Response = await fetch('/api/command/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        urls,
        args: optionsArray,
        excludedOptions,
      }),
    });

    const payload = await response.json();

    if (response.ok && payload.success && payload.data?.results) {
      const { overallSuccess, results } = payload.data as {
        overallSuccess: boolean;
        results: BatchUrlResult[];
      };
      let firstJobMadeVisible = false;

      for (const result of results) {
        if (result.success && result.jobId) {
          addNewJob(
            { id: result.jobId, url: result.url, status: result.status ?? 'running' },
            !firstJobMadeVisible,
          );
          firstJobMadeVisible = true;
        }
      }

      return { overallSuccess, results };
    } else {
      const errorMsg: string =
        payload.error ??
        (response.ok ? 'Batch job submission reported failure.' : `API Error: ${response.status}`);
      logger.error('Failed to start one or more jobs:', payload.data?.results ?? errorMsg);
      return {
        overallSuccess: false,
        results:
          payload.data?.results ??
          urls.map((url) => ({
            url,
            success: false,
            error: errorMsg || 'Unknown API error for this URL',
          })),
        error: payload.error,
      };
    }
  } catch (error) {
    logger.error('Network or parsing error starting jobs:', error);
    return {
      overallSuccess: false,
      results: urls.map((url) => ({
        url,
        success: false,
        error: error instanceof Error ? error.message : 'Network/parsing error',
      })),
      error: error instanceof Error ? error.message : 'Network/parsing error',
    };
  }
}

function disconnectJob(job: ClientJob): void {
  job.eventSource?.close();
  job.eventSource = undefined;
}

function syncStreams(): void {
  if (!browser) {
    return;
  }
  const wanted = livePaused ? [] : pickStreamedJobs(Object.values(detailJobs), MAX_JOB_STREAMS);
  for (const job of Object.values(detailJobs)) {
    if (job.eventSource && !wanted.includes(job.id)) {
      disconnectJob(job);
    }
  }
  for (const id of wanted) {
    connectToJob(id);
  }
}

function connectToJob(jobId: string): void {
  const job = detailJobs[jobId];
  if (!job || job.eventSource) {
    return;
  }

  const eventSource = new EventSource(`/api/command/stream/${jobId}`);
  job.eventSource = eventSource;

  eventSource.onopen = () => {
    logger.info(`EventSource connected for job ${jobId}`);
  };

  // Comes first on every connect, reconnects included, with all the output so far
  eventSource.addEventListener('snapshot', (event: MessageEvent) => {
    try {
      applyJobDetails(jobId, JSON.parse(event.data) as JobDetails);
    } catch (error) {
      logger.warn(`Failed to parse snapshot for job ${jobId}:`, error);
    }
  });

  ['stdout', 'info', 'stderr', 'error', 'fatal', 'status'].forEach((eventType) => {
    eventSource.addEventListener(eventType, (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        addOutput(jobId, eventType as JobOutput['type'], data);
      } catch {
        addOutput(jobId, eventType as JobOutput['type'], event.data);
      }
    });
  });

  eventSource.addEventListener('queue', (event: MessageEvent) => {
    try {
      const data = JSON.parse(event.data) as { status?: JobStatus };
      if (data.status) {
        updateJobStatus(jobId, data.status);
      }
    } catch (error) {
      logger.warn(`Failed to parse queue status for job ${jobId}:`, error);
    }
  });

  // Listening for count updates
  eventSource.addEventListener('counts', (event: MessageEvent) => {
    try {
      const countData = JSON.parse(event.data);
      if (countData.downloadCount !== undefined && countData.skipCount !== undefined) {
        patchJobCounts(jobId, countData.downloadCount, countData.skipCount);
      }
    } catch (error) {
      logger.warn(`Failed to parse count update for job ${jobId}:`, error);
    }
  });

  eventSource.onmessage = (event: MessageEvent) => {
    addOutput(jobId, 'stdout', event.data);
  };

  eventSource.addEventListener('close', (event: MessageEvent) => {
    logger.info(`EventSource received close event for job ${jobId}. Event data: '${event.data}'`);

    let serverInitiatedProperClose = false;
    try {
      if (event.data) {
        const parsedData = JSON.parse(event.data);

        if (typeof parsedData.code === 'number') {
          // Fall back to exit code logic if server-determined status isn't available
          const status = parsedData.status ?? (parsedData.code === 0 ? 'success' : 'error');
          updateJobStatus(
            jobId,
            status,
            parsedData.code,
            parsedData.downloadCount,
            parsedData.skipCount,
          );
          serverInitiatedProperClose = true;
          if (status === 'error') {
            // Only the server knows whether the failed job can be retried .
            void fetchJobDetails(jobId);
          }
        } else {
          logger.warn(
            `EventSource close event for job ${jobId} had data, but no 'code' field:`,
            parsedData,
          );
        }
      } else {
        logger.info(
          `EventSource close event for job ${jobId} had no data. Likely a client/browser initiated closure or network issue.`,
        );
      }
    } catch (e) {
      logger.warn(
        `Failed to parse close event data for job ${jobId}: '${event.data}'. Error: ${e}. Assuming client/browser initiated or abrupt closure.`,
      );
    }

    const currentJob = detailJobs[jobId];
    if (currentJob?.eventSource === eventSource) {
      currentJob.eventSource.close();
      currentJob.eventSource = undefined;
      logger.info(
        `Cleared eventSource for job ${jobId} after its close event (serverInitiatedProperClose: ${serverInitiatedProperClose}).`,
      );
    }
  });

  eventSource.onerror = (err) => {
    logger.error(`EventSource error for job ${jobId}:`, err);

    const currentJob = detailJobs[jobId];
    if (currentJob?.eventSource === eventSource && eventSource.readyState === EventSource.CLOSED) {
      logger.info(
        `EventSource for job ${jobId} is now CLOSED due to an error. Clearing reference.`,
      );
      currentJob.eventSource = undefined;
      scheduleJobPoll();
    }
  };
}

function addOutput(jobId: string, type: JobOutput['type'], data: string) {
  const job = detailJobs[jobId];
  if (!job) {
    return;
  }

  job.output.push({ type, data, timestamp: Date.now() });
  if (job.output.length > 10000) {
    job.output = job.output.slice(-10000);
  }
}

// Applies a count update (from an SSE 'counts' event or a poll) to the detail record,
// the matching list row (if loaded), and the running summary totals
function patchJobCounts(jobId: string, downloadCount?: number, skipCount?: number): void {
  if (downloadCount === undefined && skipCount === undefined) {
    return;
  }

  const job = detailJobs[jobId];
  const listRow = listJobs.find((row) => row.id === jobId);
  const known = job ?? listRow;
  if (!known) {
    return;
  }
  const prevDownload = known.downloadCount;
  const prevSkip = known.skipCount;

  if (job) {
    if (downloadCount !== undefined) {
      job.downloadCount = downloadCount;
    }
    if (skipCount !== undefined) {
      job.skipCount = skipCount;
    }
  }

  if (listRow) {
    if (downloadCount !== undefined) {
      listRow.downloadCount = downloadCount;
    }
    if (skipCount !== undefined) {
      listRow.skipCount = skipCount;
    }
  }

  const newDownload = downloadCount ?? prevDownload;
  const newSkip = skipCount ?? prevSkip;
  summary.totals.downloads += newDownload - prevDownload;
  summary.totals.skips += newSkip - prevSkip;
}

// Applies a terminal (or otherwise updated) status to the detail record, the
// matching list row (if loaded), and the summary counts/totals.
function updateJobStatus(
  jobId: string,
  status: JobStatus,
  exitCode?: number,
  downloadCount?: number,
  skipCount?: number,
): void {
  const job = detailJobs[jobId];
  const prevStatus = job?.status;
  const prevDownload = job?.downloadCount ?? 0;
  const prevSkip = job?.skipCount ?? 0;
  const endTime = Date.now();
  const terminal = !isActiveJobStatus(status);

  if (job) {
    job.status = status;
    if (exitCode !== undefined) {
      job.exitCode = exitCode;
    }
    if (downloadCount !== undefined) {
      job.downloadCount = downloadCount;
    }
    if (skipCount !== undefined) {
      job.skipCount = skipCount;
    }
    if (terminal) {
      job.endTime = endTime;
      disconnectJob(job);
    }
  }

  const listRow = listJobs.find((row) => row.id === jobId);
  if (listRow) {
    if (listRow.status !== status) {
      noteLiveRowChange(jobId, { status: true });
    }
    listRow.status = status;
    if (exitCode !== undefined) {
      listRow.exitCode = exitCode;
    }
    if (downloadCount !== undefined) {
      listRow.downloadCount = downloadCount;
    }
    if (skipCount !== undefined) {
      listRow.skipCount = skipCount;
    }
    if (terminal) {
      listRow.endTime = endTime;
    }
  }

  if (terminal && (prevStatus === 'running' || prevStatus === 'waiting')) {
    summary.counts[prevStatus] = Math.max(0, summary.counts[prevStatus] - 1);
    summary.counts[status] += 1;
    summary.runningJobIds = summary.runningJobIds.filter((id) => id !== jobId);

    const finalDownload = downloadCount ?? prevDownload;
    const finalSkip = skipCount ?? prevSkip;
    summary.totals.downloads += finalDownload - prevDownload;
    summary.totals.skips += finalSkip - prevSkip;
  }
  if (status === 'running' && prevStatus === 'waiting') {
    summary.counts.waiting = Math.max(0, summary.counts.waiting - 1);
    summary.counts.running += 1;
    summary.runningJobIds.push(jobId);
  }
  if (terminal) {
    syncStreams();
  }
}

type JobDetails = Omit<ClientJob, 'isVisible' | 'eventSource'>;

function applyJobDetails(jobId: string, jobData: JobDetails): void {
  const existingJob = detailJobs[jobId];
  if (existingJob && isOutdatedStatus(existingJob.status, jobData.status)) {
    return;
  }

  if (existingJob) {
    if (existingJob.status !== jobData.status) {
      updateJobStatus(
        jobId,
        jobData.status,
        jobData.exitCode,
        jobData.downloadCount,
        jobData.skipCount,
      );
    } else {
      patchJobCounts(jobId, jobData.downloadCount, jobData.skipCount);
    }
    existingJob.url = jobData.url;
    existingJob.startTime = jobData.startTime;
    existingJob.batchCount = jobData.batchCount;
    existingJob.output = jobData.output;
    existingJob.endTime = jobData.endTime;
    existingJob.exitCode = jobData.exitCode;
    existingJob.retryOfJobId = jobData.retryOfJobId;
    existingJob.retriedByJobId = jobData.retriedByJobId;
    existingJob.retryable = jobData.retryable ?? false;
  }

  const listRow = listJobs.find((row) => row.id === jobId);
  if (listRow) {
    const retryable = jobData.retryable ?? false;
    if (listRow.retryable !== retryable) {
      noteLiveRowChange(jobId, { retryable: true });
    }
    listRow.endTime = jobData.endTime;
    listRow.retriedByJobId = jobData.retriedByJobId;
    listRow.retryable = retryable;
  }
}

async function fetchJobDetails(jobId: string) {
  if (!browser) {
    return;
  }

  try {
    const response = await fetch(`/api/command/job/${jobId}`);
    const payload = await response.json();
    const jobData = payload?.data?.job;
    // A live connection that opened meanwhile has newer output than this.
    if (payload.success && jobData && !detailJobs[jobId]?.eventSource) {
      applyJobDetails(jobId, jobData as JobDetails);
    }
  } catch (error) {
    logger.error(`Failed to fetch job details for ${jobId}:`, error);
  }
}

async function retryJob(jobId: string): Promise<RetryJobResult> {
  if (!browser) {
    return { success: false, error: 'Cannot retry a job during SSR' };
  }
  try {
    const response = await fetch(`/api/command/job/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    });
    const payload = await response.json();
    if (!response.ok || !payload.success || !payload.data?.jobId) {
      // A refused retry may have cleared the job's stored command. Refresh so Retry goes away.
      void fetchJobDetails(jobId);
      return { success: false, error: payload.error ?? 'Failed to retry job.' };
    }

    const { jobId: newJobId, status } = payload.data as { jobId: string; status: JobStatus };
    const source = detailJobs[jobId] ?? findListRow(jobId);
    addNewJob(
      {
        id: newJobId,
        url: source?.url ?? '',
        status,
        batchCount: source?.batchCount,
        retryOfJobId: jobId,
      },
      false,
    );
    markRetried(jobId, newJobId);
    void loadSummary();
    return { success: true, jobId: newJobId };
  } catch (error) {
    logger.error('Failed to retry job:', error);
    return { success: false, error: 'Failed to retry job.' };
  }
}

// Idempotent: a poll that raced a same-tab delete shouldn't lower listTotal twice.
// Listeners hear about the removal even when the job was never loaded here,
// since it may still be part of an off-page selection.
function removeJobLocally(jobId: string): void {
  summary.runningJobIds = summary.runningJobIds.filter((id) => id !== jobId);
  const job = detailJobs[jobId];
  const wasListed = listJobs.some((row) => row.id === jobId);
  if (job || wasListed) {
    if (job?.eventSource) {
      job.eventSource.close();
    }
    if (job) {
      const { [jobId]: _removed, ...rest } = detailJobs;
      detailJobs = rest;
    }
    if (wasListed) {
      listJobs = listJobs.filter((row) => row.id !== jobId);
      listOffset = listJobs.length;
    }
    listTotal = Math.max(0, listTotal - 1);
  }
  notifyRemoved([jobId]);
}

async function deleteJob(jobId: string): Promise<DeleteJobResult> {
  if (!browser) {
    return { success: false, error: 'Cannot delete a job during SSR' };
  }

  try {
    const response = await fetch(`/api/command/job/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    });
    const payload = await response.json();
    if (response.ok && payload.success) {
      removeJobLocally(jobId);
      void loadSummary();
      return { success: true };
    }
    // The job may already be gone; a reload shows what is left.
    void resetList();
    return { success: false, error: payload.error ?? 'Failed to delete job.' };
  } catch (error) {
    logger.error('Failed to delete job:', error);
    return { success: false, error: 'Failed to delete job.' };
  }
}

function forgetDeletedJobs(ids: readonly string[]): void {
  const idSet = new Set(ids);
  const remaining: Record<string, ClientJob> = {};
  for (const [key, value] of Object.entries(detailJobs)) {
    if (idSet.has(key)) {
      value.eventSource?.close();
    } else {
      remaining[key] = value;
    }
  }
  detailJobs = remaining;
  listJobs = listJobs.filter((row) => !idSet.has(row.id));
  listOffset = listJobs.length;
}

/** Deletes exactly these IDs. The reported count excludes jobs that were already gone. */
async function deleteJobs(ids: readonly string[]): Promise<DeleteJobsResult> {
  if (!browser || ids.length === 0) {
    return { success: false, error: 'No jobs to delete.' };
  }

  try {
    const response = await fetch('/api/jobs', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.success || !payload.data) {
      return { success: false, error: payload.error ?? 'Failed to delete jobs.' };
    }

    // Every submitted ID is absent now, whether this request or something else removed it.
    forgetDeletedJobs(ids);
    notifyRemoved(ids);
    void loadSummary();
    void resetList();
    return { success: true, deletedCount: payload.data.deletedCount as number };
  } catch (error) {
    logger.error('Failed to delete jobs:', error);
    return { success: false, error: 'Failed to delete jobs.' };
  }
}

async function retryAllFailedJobs(): Promise<RetryAllFailedJobsResult> {
  if (!browser) {
    return { success: false, error: 'Cannot retry jobs during SSR' };
  }

  try {
    const response = await fetch('/api/jobs/retry-failed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filters: filtersBody() }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.success || !payload.data) {
      return { success: false, error: payload.error ?? 'Failed to retry failed jobs.' };
    }

    const { total, accepted, failed, results } = payload.data as {
      total: number;
      accepted: number;
      failed: number;
      results: Array<{ retryOfJobId: string; success: boolean; jobId?: string }>;
    };
    for (const result of results) {
      if (result.success && result.jobId) {
        markRetried(result.retryOfJobId, result.jobId);
      }
    }

    await Promise.all([loadSummary(), resetList()]);
    refreshActiveJobs();
    return { success: true, total, accepted, failed };
  } catch (error) {
    logger.error('Failed to retry all failed jobs:', error);
    return { success: false, error: 'Failed to retry failed jobs.' };
  }
}

function markStartedLocally(jobId: string): void {
  const job = detailJobs[jobId];
  if (job?.status === 'waiting') {
    job.status = 'running';
  }
  const listRow = listJobs.find((row) => row.id === jobId);
  if (listRow?.status === 'waiting') {
    // The server also moved startTime to the moment the job left the queue.
    noteLiveRowChange(jobId, { status: true, startTime: true });
    listRow.status = 'running';
  }
}

function localStatus(jobId: string): JobStatus | undefined {
  return (
    detailJobs[jobId]?.status ??
    listJobs.find((row) => row.id === jobId)?.status ??
    (summary.runningJobIds.includes(jobId) ? 'running' : undefined)
  );
}

function jobIdsToPoll(): { running: string[]; waiting: string[] } {
  // Scratch sets, nothing renders from them.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const running = new Set<string>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const waiting = new Set<string>();
  for (const job of [...Object.values(detailJobs), ...listJobs]) {
    if (detailJobs[job.id]?.eventSource) {
      continue;
    }
    if (job.status === 'running') {
      running.add(job.id);
    } else if (job.status === 'waiting') {
      waiting.add(job.id);
    }
  }
  for (const id of summary.runningJobIds) {
    if (!detailJobs[id]?.eventSource && localStatus(id) === 'running') {
      running.add(id);
    }
  }
  return { running: [...running], waiting: [...waiting].filter((id) => !running.has(id)) };
}

function scheduleJobPoll(): void {
  if (!browser || jobPollTimer || livePaused) {
    return;
  }
  const { running, waiting } = jobIdsToPoll();
  if (running.length + waiting.length === 0) {
    return;
  }
  jobPollTimer = setTimeout(() => {
    void pollJobs().finally(() => {
      jobPollTimer = undefined;
      scheduleJobPoll();
    });
  }, JOB_POLL_INTERVAL_MS);
}

function applyPolledRow(row: JobListItem): boolean {
  const previous = localStatus(row.id);
  if (
    detailJobs[row.id]?.eventSource ||
    (previous !== undefined && isOutdatedStatus(previous, row.status))
  ) {
    return false;
  }

  const listRow = listJobs.find((item) => item.id === row.id);
  const statusChanged = previous !== row.status;
  if (listRow && (listRow.status !== row.status || listRow.startTime !== row.startTime)) {
    noteLiveRowChange(row.id, {
      status: listRow.status !== row.status,
      startTime: listRow.startTime !== row.startTime,
      retryable: listRow.retryable !== row.retryable,
    });
  }

  if (isActiveJobStatus(row.status)) {
    patchJobCounts(row.id, row.downloadCount, row.skipCount);
  } else {
    updateJobStatus(row.id, row.status, row.exitCode, row.downloadCount, row.skipCount);
  }

  if (listRow && (statusChanged || listRow.startTime !== row.startTime)) {
    Object.assign(listRow, row);
  }
  const job = detailJobs[row.id];
  if (job) {
    job.status = row.status;
    job.startTime = row.startTime;
    job.endTime = row.endTime;
    job.retryable = row.retryable;
    if (job.isVisible) {
      void fetchJobDetails(row.id);
    }
  }
  return statusChanged;
}

// The summary poll is too slow to catch a queued job that starts and
// finishes between two polls, which would leave its row stuck on Waiting
async function pollJobs(): Promise<void> {
  if (livePaused) {
    return;
  }
  const { running, waiting } = jobIdsToPoll();
  const { ids, nextOffset } = pickPollBatch(running, waiting, MAX_JOB_POLL_IDS, jobPollOffset);
  jobPollOffset = nextOffset;
  if (ids.length === 0) {
    return;
  }

  try {
    const params = new URLSearchParams({ ids: ids.join(','), limit: String(ids.length) });
    const response = await fetch(`/api/jobs?${params}`);
    const payload = await response.json();
    if (!response.ok || !payload.success || !payload.data) {
      return;
    }

    let changed = false;
    const rows = payload.data.jobs as JobListItem[];
    // Deleted elsewhere (another tab, "Delete all") or otherwise they'd be polled until reload.
    for (const id of ids) {
      if (!rows.some((row) => row.id === id)) {
        removeJobLocally(id);
        changed = true;
      }
    }
    for (const row of rows) {
      changed = applyPolledRow(row) || changed;
    }
    if (changed) {
      void loadSummary();
    }
  } catch (error) {
    logger.error('Failed to poll jobs:', error);
  }
}

function refreshActiveJobs(): void {
  if (!browser) {
    return;
  }
  for (const id of summary.runningJobIds) {
    markStartedLocally(id);
  }
  syncStreams();
  scheduleJobPoll();
}

function setLivePaused(paused: boolean): void {
  if (livePaused === paused) {
    return;
  }
  livePaused = paused;
  refreshActiveJobs();
}

function watchPageVisibility(): void {
  let pauseTimer: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener('visibilitychange', () => {
    clearTimeout(pauseTimer);
    if (document.hidden) {
      pauseTimer = setTimeout(() => setLivePaused(true), HIDDEN_PAGE_PAUSE_MS);
    } else {
      setLivePaused(false);
    }
  });
}

if (browser) {
  watchPageVisibility();
}

/** Seeding starts a new view, so responses to requests made before it are dropped. */
function initializeWithJobs(
  jobs: JobListItem[],
  total: number,
  params: ListParams = DEFAULT_LIST_PARAMS,
  facets: JobListFacets | null = null,
  seed: SeedState = { ready: true, error: null },
): void {
  seedGate(listGate, seed.ready);
  listNavigating = false;
  listLoading = false;
  listLoadingMore = false;
  listError = seed.error;
  loadMoreError = null;
  listParams = params;
  listFacets = facets;
  listJobs = jobs;
  listTotal = total;
  listOffset = jobs.length;

  loadSummary()
    .then(() => refreshActiveJobs())
    .catch((error) => logger.error('Failed to initialize jobs summary:', error));
}

function toggleJobVisibility(jobId: string) {
  const job = detailJobs[jobId];
  if (!job) {
    return;
  }
  if (job.isVisible) {
    hideJob(jobId);
  } else {
    showJob(jobId);
  }
}

function showJob(jobId: string) {
  const job = ensureDetailJob(jobId, findListRow(jobId));
  job.isVisible = true;

  if (isActiveJobStatus(job.status)) {
    syncStreams();
    scheduleJobPoll();
  } else if (job.output.length === 0) {
    fetchJobDetails(jobId).catch((e) => logger.error(`Error fetching details for ${jobId}:`, e));
  }
}

function hideJob(jobId: string) {
  const job = detailJobs[jobId];
  if (!job) {
    return;
  }
  job.isVisible = false;

  if (isActiveJobStatus(job.status)) {
    job.output = [];
    syncStreams();
    scheduleJobPoll();
  } else {
    const { [jobId]: _removed, ...rest } = detailJobs;
    detailJobs = rest;
  }
}

export const jobStore = {
  // Paginated list
  get listJobs() {
    return listJobs;
  },
  get listTotal() {
    return listTotal;
  },
  get listLoading() {
    return listLoading;
  },
  get listLoadingMore() {
    return listLoadingMore;
  },
  get hasMoreListJobs() {
    return hasMoreListJobs;
  },
  get listParams() {
    return listParams;
  },
  get listFacets() {
    return listFacets;
  },
  get listReady() {
    return listGate.ready;
  },
  get listViewVersion() {
    return listGate.viewVersion;
  },
  get listError() {
    return listError;
  },
  get loadMoreError() {
    return loadMoreError;
  },
  get listNavigating() {
    return listNavigating;
  },
  loadListPage,
  loadMore,
  setListParams,
  invalidateView,
  recoverView,
  fetchMatchingJobs,
  onJobsRemoved,

  // Summary
  get summary() {
    return summary;
  },
  loadSummary,

  // Actions
  startJob,
  deleteJob,
  retryJob,
  deleteJobs,
  retryAllFailedJobs,
  toggleJobVisibility,
  showJob,
  hideJob,
  refreshActiveJobs,
  initializeWithJobs,

  showJobListModal: () => {
    isJobListModalOpen = true;
  },
  hideJobListModal: () => {
    isJobListModalOpen = false;
  },
  toggleJobListModal: () => {
    isJobListModalOpen = !isJobListModalOpen;
  },

  get isJobListModalOpen() {
    return isJobListModalOpen;
  },
  get visibleJobs() {
    return visibleJobs;
  },
  get jobCount() {
    return jobCount;
  },
  get runningJobCount() {
    return runningJobCount;
  },
  get waitingJobCount() {
    return waitingJobCount;
  },

  // Enhanced status tracking getters
  get successJobCount() {
    return successJobCount;
  },
  get noActionJobCount() {
    return noActionJobCount;
  },
  get errorJobCount() {
    return errorJobCount;
  },
  get totalDownloads() {
    return totalDownloads;
  },
  get totalSkips() {
    return totalSkips;
  },
};
