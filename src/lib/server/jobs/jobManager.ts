/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { IPty } from '@homebridge/node-pty-prebuilt-multiarch';
import { v4 as uuidv4 } from 'uuid';
import { serverLogger as logger } from '$lib/server/logger';
import {
  createJob as dbCreateJob,
  updateJob as dbUpdateJob,
  addJobOutput as dbAddJobOutput,
  deleteJobsByIds as dbDeleteJobsByIds,
  readJobById,
  readJobOutputs,
  readJobsPage,
  readJobsByIds,
  countJobs,
  readJobsSummary,
  readRunningJobIds,
  readWaitingJobs,
  readRetrySource,
  readRetryableFailedJobIds,
  readJobListFacets,
  readMatchingJobs,
  readJobSource,
  createRetryJob,
  type JobsPageOptions,
  type MatchingJobsResult,
} from './jobsManager';
import {
  isActiveJobStatus,
  type JobFilters,
  type JobListFacets,
  type JobListItem,
  type JobSource,
  type JobStatus,
  type JobsSummary,
} from '$lib/types/jobs';
import { GALLERY_DL_MODE } from '$lib/server/galleryDlMode';
import { jobQueue } from './jobQueue';
import { parseQueuedExecution, type QueuedExecution } from './queuedExecution';
import { MAX_SELECTED_JOBS } from '$lib/utils/jobSelection';

export interface JobOutput {
  type: 'info' | 'stdout' | 'stderr' | 'error' | 'fatal' | 'status';
  data: string;
  timestamp: number;
}

export interface Job {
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
  process?: IPty;
  subscribers: Set<ReadableStreamDefaultController<Uint8Array>>;
}

export class RetryJobError extends Error {
  constructor(
    message: string,
    readonly statusCode: 404 | 409,
  ) {
    super(message);
    this.name = 'RetryJobError';
  }
}

interface JobCompletion {
  status: JobStatus;
  endTime: number;
  exitCode: number;
  retryable: boolean;
}

const COMPLETION_RETRY_MS = 10_000;
// Only the start of a line matters for counting
const MAX_PARTIAL_LINE_LENGTH = 1024;

const SHUTDOWN_CHECK_MS = 50;
const SHUTDOWN_NICE_SHARE = 0.8;
const INTERRUPTED_EXIT_CODE = 137;

const encoder = new TextEncoder();

function encodeEvent(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function closeStream(controller: ReadableStreamDefaultController<Uint8Array>): void {
  try {
    controller.close();
  } catch {
    // Already closed, or the browser hung up first
  }
}

class JobManager {
  private jobs = new Map<string, Job>();
  private readonly MAX_OUTPUT_LINES: number = 10000;
  private readonly initializationPromise: Promise<void>;
  // Finished jobs stay 'running' everywhere until their row is really updated
  private readonly unsavedCompletions = new Map<Job, JobCompletion>();
  private completionRetryTimer?: ReturnType<typeof setTimeout>;
  private readonly partialLines = new WeakMap<Job, string>();
  private shuttingDown = false;

  private parseGalleryDlOutput(data: string, job: Job): void {
    // gallery-dl uses \r to draw the finished line over the one in progress
    const lines = ((this.partialLines.get(job) ?? '') + data).split(/[\r\n]/);
    this.partialLines.set(job, (lines.pop() ?? '').slice(0, MAX_PARTIAL_LINE_LENGTH));

    for (const line of lines) {
      this.countOutputLine(line, job);
    }
  }

  private flushPartialLine(job: Job): void {
    this.countOutputLine(this.partialLines.get(job) ?? '', job);
    this.partialLines.delete(job);
  }

  private countOutputLine(line: string, job: Job): void {
    // Remove ANSI escape codes
    // eslint-disable-next-line no-control-regex
    const cleanLine = line.replace(/\x1b\[[0-9;]*m/g, '').trim();

    if (cleanLine.startsWith('✔ ')) {
      job.downloadCount++;
    }
    if (cleanLine.startsWith('# ')) {
      job.skipCount++;
    }
  }

  constructor() {
    this.initializationPromise = this.loadJobsInternal()
      .then(() => {
        logger.info('Jobs loaded successfully during initialization');
      })
      .catch((error) => {
        logger.error('Failed to load jobs during initialization:', error);
        throw error;
      });
    void this.initializationPromise.then(() => jobQueue.markReady()).catch(() => undefined);
  }

  private async loadJobsInternal(): Promise<void> {
    // The in-memory map starts EMPTY and only ever holds jobs created during
    // this process's lifetime. Historical jobs are read from the database on
    // demand. On startup we only reconcile jobs left in a 'running' state by a
    // previous process (interrupted by a server restart).
    try {
      const interruptedIds = readRunningJobIds();

      for (const id of interruptedIds) {
        const timestamp = Date.now();
        await dbUpdateJob(id, {
          status: 'error',
          endTime: timestamp,
        });
        await dbAddJobOutput(id, {
          type: 'error',
          data: 'Job was interrupted by server restart',
          timestamp,
        });
      }

      if (interruptedIds.length > 0) {
        logger.info(`Reconciled ${interruptedIds.length} interrupted job(s) after server restart`);
      }

      for (const queued of readWaitingJobs()) {
        this.hydrateActiveJob(queued.id);
      }
    } catch (error) {
      logger.warn('Error reconciling interrupted jobs on startup:', error);
    }
  }

  whenReady(): Promise<void> {
    return this.initializationPromise;
  }

  /** Loads a waiting or running job into memory; terminal jobs stay in the database. */
  private hydrateActiveJob(id: string): Job | undefined {
    const dbJob = readJobById(id);
    if (!dbJob || !isActiveJobStatus(dbJob.status)) {
      return undefined;
    }
    const job: Job = {
      id: dbJob.id,
      url: dbJob.url,
      status: dbJob.status,
      output: readJobOutputs(id),
      startTime: dbJob.startTime,
      downloadCount: dbJob.downloadCount,
      skipCount: dbJob.skipCount,
      batchCount: dbJob.batchCount,
      retryOfJobId: dbJob.retryOfJobId,
      retryable: false,
      subscribers: new Set(),
    };
    this.jobs.set(id, job);
    return job;
  }

  private createWaitingJob(url: string, batchCount?: number, retryOfJobId?: string): Job {
    return {
      id: uuidv4(),
      url,
      status: 'waiting',
      output: [],
      startTime: Date.now(),
      downloadCount: 0,
      skipCount: 0,
      batchCount,
      retryOfJobId,
      retryable: false,
      subscribers: new Set(),
    };
  }

  private enqueue(job: Job): void {
    this.jobs.set(job.id, job);
    logger.info(`Job queued: ${job.id} for URL: ${job.url}`);
    jobQueue.capacityChanged();
  }

  private broadcast(job: Job, event: string, data: unknown): void {
    const encoded = encodeEvent(event, data);
    for (const controller of job.subscribers) {
      try {
        controller.enqueue(encoded);
      } catch (error) {
        logger.warn(`Error sending ${event} event to subscriber for job ${job.id}:`, error);
        job.subscribers.delete(controller);
      }
    }
  }

  async createQueuedJob(
    url: string,
    payload: QueuedExecution,
    source: JobSource | undefined,
    batchCount?: number,
  ): Promise<string> {
    await this.initializationPromise;
    const job = this.createWaitingJob(url, batchCount);

    await dbCreateJob({
      id: job.id,
      url,
      status: 'waiting',
      startTime: job.startTime,
      downloadCount: 0,
      skipCount: 0,
      batchCount,
      queuePayload: JSON.stringify(payload),
      source,
    });

    this.enqueue(job);
    return job.id;
  }

  /** Replays the failed job's stored command as a new job; the failed job is left as is. */
  async retryJob(id: string): Promise<{ jobId: string; status: JobStatus }> {
    await this.initializationPromise;
    const source = readRetrySource(id);
    if (!source) {
      throw new RetryJobError('Job not found.', 404);
    }
    if (source.retriedByJobId) {
      throw new RetryJobError('This job has already been retried.', 409);
    }
    if (source.status !== 'error') {
      throw new RetryJobError('Only failed jobs can be retried.', 409);
    }
    if (!source.queuePayload) {
      throw new RetryJobError(
        'This job has no stored command to retry. Submit the URL again.',
        409,
      );
    }
    const parsed = parseQueuedExecution(source.queuePayload, GALLERY_DL_MODE);
    if (!parsed.ok) {
      await dbUpdateJob(id, { queuePayload: null });
      throw new RetryJobError(parsed.reason, 409);
    }

    const batchCount = source.batchCount ?? undefined;
    const job = this.createWaitingJob(source.url, batchCount, id);
    const created = createRetryJob({
      id: job.id,
      url: source.url,
      status: 'waiting',
      startTime: job.startTime,
      downloadCount: 0,
      skipCount: 0,
      batchCount,
      queuePayload: JSON.stringify(parsed.payload),
      retryOfJobId: id,
      source: source.source,
    });
    if (!created) {
      throw new RetryJobError('This job is no longer retryable.', 409);
    }

    this.enqueue(job);
    logger.info(`Job ${job.id} queued as a retry of ${id}`);
    return { jobId: job.id, status: job.status };
  }

  async getRetryableFailedJobIds(limit: number, filters?: JobFilters): Promise<string[]> {
    await this.initializationPromise;
    return readRetryableFailedJobIds(limit, filters);
  }

  async getJobSource(id: string): Promise<JobSource | undefined> {
    await this.initializationPromise;
    return readJobSource(id);
  }

  /** Only the queue calls this, and it starts after initialization. */
  markQueuedJobRunning(id: string, startTime: number): boolean {
    const job = this.jobs.get(id) ?? this.hydrateActiveJob(id);
    if (!job) {
      return false;
    }
    job.status = 'running';
    job.startTime = startTime;
    this.broadcast(job, 'queue', { status: 'running' });
    return true;
  }

  /** Never throws: the queue's failure paths rely on it. */
  async failJob(id: string, message: string, options?: { retryable?: boolean }): Promise<void> {
    await this.initializationPromise;
    const job = this.jobs.get(id) ?? this.hydrateActiveJob(id);
    if (!job || this.unsavedCompletions.has(job)) {
      return;
    }
    await this.addOutput(id, 'error', message);
    await this.completeJob(id, 1, options);
  }

  async getJob(id: string): Promise<Job | undefined> {
    await this.initializationPromise;
    const inMemory = this.jobs.get(id);
    if (inMemory) {
      return inMemory;
    }

    // Fall back to the database for completed/evicted jobs. The reconstructed
    // job is NOT inserted into the map and carries no process handle.
    const dbJob = readJobById(id);
    if (!dbJob) {
      return undefined;
    }
    return {
      id: dbJob.id,
      url: dbJob.url,
      status: dbJob.status,
      output: readJobOutputs(id),
      startTime: dbJob.startTime,
      endTime: dbJob.endTime,
      exitCode: dbJob.exitCode,
      downloadCount: dbJob.downloadCount,
      skipCount: dbJob.skipCount,
      batchCount: dbJob.batchCount,
      retryOfJobId: dbJob.retryOfJobId,
      retriedByJobId: dbJob.retriedByJobId,
      retryable: dbJob.retryable,
      subscribers: new Set(),
    };
  }

  async getJobsList(
    options: JobsPageOptions,
  ): Promise<{ jobs: JobListItem[]; total: number; facets: JobListFacets }> {
    await this.initializationPromise;
    const jobs = readJobsPage(options);
    const total = countJobs(options.filters);
    const facets = readJobListFacets(options.filters);
    return { jobs, total, facets };
  }

  async getJobsByIds(ids: string[]): Promise<{ jobs: JobListItem[]; total: number }> {
    await this.initializationPromise;
    const jobs = readJobsByIds(ids);
    return { jobs, total: jobs.length };
  }

  async getMatchingJobs(filters: JobFilters): Promise<MatchingJobsResult> {
    await this.initializationPromise;
    return readMatchingJobs(filters, MAX_SELECTED_JOBS);
  }

  async getJobsSummary(): Promise<JobsSummary> {
    await this.initializationPromise;
    return readJobsSummary();
  }

  // Returns false when the job was deleted before its process was attached.
  async setJobProcess(id: string, process: IPty): Promise<boolean> {
    await this.initializationPromise;
    const job: Job | undefined = this.jobs.get(id);
    if (!job) {
      return false;
    }
    job.process = process;
    if (this.shuttingDown) {
      this.signalJob(job, 'SIGTERM');
    }
    return true;
  }

  async addOutput(id: string, type: JobOutput['type'], data: string): Promise<void> {
    await this.initializationPromise;
    const job: Job | undefined = this.jobs.get(id);
    if (!job) {
      return;
    }
    const output: JobOutput = { type, data, timestamp: Date.now() };
    job.output.push(output);
    if (job.output.length > this.MAX_OUTPUT_LINES) {
      job.output = job.output.slice(-this.MAX_OUTPUT_LINES);
    }

    if (type === 'stdout' || type === 'stderr') {
      const previousDownloadCount = job.downloadCount;
      const previousSkipCount = job.skipCount;

      this.parseGalleryDlOutput(data, job);

      if (job.downloadCount !== previousDownloadCount || job.skipCount !== previousSkipCount) {
        const counts = { downloadCount: job.downloadCount, skipCount: job.skipCount };
        try {
          await dbUpdateJob(id, counts);
        } catch (error) {
          logger.warn(`Failed to update job counts in database for job ${id}:`, error);
        }
        this.broadcast(job, 'counts', counts);
      }
    }

    try {
      await dbAddJobOutput(id, output);
    } catch (error) {
      logger.warn(`Failed to save job output to database for job ${id}:`, error);
    }

    this.broadcast(job, type, data);
  }

  // `retryable: false` drops a failed job's stored command, so it offers no Retry.
  async completeJob(
    id: string,
    exitCode: number,
    { retryable = true }: { retryable?: boolean } = {},
  ): Promise<void> {
    await this.initializationPromise;
    const job: Job | undefined = this.jobs.get(id);
    if (!job || this.unsavedCompletions.has(job)) {
      return;
    }
    job.process = undefined;
    this.flushPartialLine(job);

    let status: JobStatus = 'error';
    if (exitCode === 0) {
      status = job.downloadCount > 0 ? 'success' : 'no_action';
    }
    const completion: JobCompletion = { status, endTime: Date.now(), exitCode, retryable };
    this.unsavedCompletions.set(job, completion);

    if (!(await this.saveCompletion(job, completion))) {
      if (!(await this.saveCompletion(job, completion))) {
        this.scheduleCompletionRetry();
      }
    }
  }

  /** Never throws. Returns false when the row could not be updated. */
  private async saveCompletion(job: Job, completion: JobCompletion): Promise<boolean> {
    const { status, endTime, exitCode, retryable } = completion;
    try {
      await dbUpdateJob(job.id, {
        status,
        endTime,
        exitCode,
        downloadCount: job.downloadCount,
        skipCount: job.skipCount,
        queuePayload: status === 'error' && retryable ? undefined : null,
      });
    } catch (error) {
      logger.warn(`Failed to update job completion in database for job ${job.id}:`, error);
      return false;
    }

    this.unsavedCompletions.delete(job);
    if (this.jobs.get(job.id) === job) {
      this.finishJob(job, completion);
    }
    return true;
  }

  private scheduleCompletionRetry(): void {
    if (this.completionRetryTimer) {
      return;
    }
    this.completionRetryTimer = setTimeout(() => {
      this.completionRetryTimer = undefined;
      void this.retryUnsavedCompletions();
    }, COMPLETION_RETRY_MS);
    this.completionRetryTimer.unref();
  }

  private async retryUnsavedCompletions(): Promise<void> {
    for (const [job, completion] of [...this.unsavedCompletions]) {
      if (this.jobs.get(job.id) !== job) {
        this.unsavedCompletions.delete(job);
      } else if (!(await this.saveCompletion(job, completion))) {
        this.scheduleCompletionRetry();
      }
    }
  }

  private finishJob(job: Job, { status, endTime, exitCode }: JobCompletion): void {
    job.status = status;
    job.endTime = endTime;
    job.exitCode = exitCode;

    logger.info(`Job ${job.id} completed with exit code: ${exitCode}, status: ${status}`);
    this.broadcast(job, 'close', {
      code: exitCode,
      status,
      downloadCount: job.downloadCount,
      skipCount: job.skipCount,
    });
    this.closeSubscribers(job);

    // The job is fully persisted; evict it from memory. Later reads are
    // served by the getJob / addSubscriber database fallbacks.
    this.jobs.delete(job.id);
    jobQueue.capacityChanged();
  }

  private closeSubscribers(job: Job): void {
    for (const controller of job.subscribers) {
      closeStream(controller);
    }
    job.subscribers.clear();
  }

  async addSubscriber(
    id: string,
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<void> {
    await this.initializationPromise;
    const active = this.jobs.get(id) ?? this.hydrateActiveJob(id);
    const job = active ?? (await this.getJob(id));
    if (!job || this.shuttingDown) {
      closeStream(controller);
      return;
    }

    const { process: _process, subscribers: _subscribers, ...snapshot } = job;
    try {
      controller.enqueue(encodeEvent('snapshot', snapshot));
      if (!isActiveJobStatus(job.status)) {
        controller.enqueue(
          encodeEvent('close', {
            code: job.exitCode ?? 0,
            status: job.status,
            downloadCount: job.downloadCount,
            skipCount: job.skipCount,
          }),
        );
      }
    } catch {
      logger.info(`Subscriber for job ${id} left before it was connected`);
      return;
    }

    if (active) {
      active.subscribers.add(controller);
      logger.info(`Subscriber added to job ${id}. Total subscribers: ${active.subscribers.size}`);
    } else {
      closeStream(controller);
    }
  }

  async removeSubscriber(
    id: string,
    controller: ReadableStreamDefaultController<Uint8Array>,
  ): Promise<void> {
    await this.initializationPromise;
    const job: Job | undefined = this.jobs.get(id);
    if (job?.subscribers.delete(controller)) {
      logger.info(`Subscriber removed from job ${id}. Total subscribers: ${job.subscribers.size}`);

      // A completed job with no remaining subscribers is fully persisted and
      // can be evicted; later reads use the getJob / addSubscriber DB fallbacks.
      if (!isActiveJobStatus(job.status) && job.subscribers.size === 0) {
        this.jobs.delete(id);
        logger.info(`Evicted completed job ${id} from memory`);
      }
    }
  }

  private async interruptJob(job: Job): Promise<void> {
    await this.addOutput(job.id, 'error', 'Job was interrupted by server shutdown');
    this.signalJob(job, 'SIGTERM');
  }

  private signalJob(job: Job, signal: NodeJS.Signals): void {
    try {
      job.process?.kill(signal);
    } catch (error) {
      logger.warn(`Failed to send ${signal} to job ${job.id}:`, error);
    }
  }

  private unfinishedJobs(): Job[] {
    return [...this.jobs.values()].filter(
      (job) => job.status === 'running' && !this.unsavedCompletions.has(job),
    );
  }

  private async waitForJobs(until: number): Promise<void> {
    while (this.unfinishedJobs().length > 0 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, SHUTDOWN_CHECK_MS));
    }
  }

  /** Stops every running job by the deadline. Stop the queue before calling this. */
  async shutdown(deadline: number): Promise<void> {
    this.shuttingDown = true;
    clearTimeout(this.completionRetryTimer);
    for (const job of this.jobs.values()) {
      this.closeSubscribers(job);
    }

    const now = Date.now();
    await Promise.all(this.unfinishedJobs().map((job) => this.interruptJob(job)));
    await this.waitForJobs(now + (deadline - now) * SHUTDOWN_NICE_SHARE);

    for (const job of this.unfinishedJobs()) {
      logger.warn(`Job ${job.id} didn't stop in time, killing it`);
      this.signalJob(job, 'SIGKILL');
    }
    await this.waitForJobs(deadline);

    for (const job of this.unfinishedJobs()) {
      await this.completeJob(job.id, INTERRUPTED_EXIT_CODE);
    }
    await this.retryUnsavedCompletions();
  }

  private terminateInMemoryJob(job: Job): void {
    if (job.process && job.status === 'running') {
      try {
        job.process.kill();
        logger.info(`Killed process for job ${job.id}`);
      } catch (error) {
        logger.error(`Failed to kill process for job ${job.id}:`, error);
      }
    }
    this.closeSubscribers(job);
  }

  /** Throws, leaving rows and in-memory jobs untouched, when the database delete fails. */
  async deleteJob(id: string): Promise<boolean> {
    return (await this.deleteJobs([id])).length > 0;
  }

  /**
   * Commits the row deletion first and only then stops in-memory work, so a
   * rejected delete never cancels a job whose row remains. Returns the IDs the
   * transaction actually removed. Throws when the database delete fails.
   */
  async deleteJobs(ids: readonly string[]): Promise<string[]> {
    await this.initializationPromise;
    const deletedIds = dbDeleteJobsByIds(ids);
    // No await between the commit and this cleanup: a starting job must not
    // find itself still in the map after its row is gone.
    for (const id of deletedIds) {
      const job = this.jobs.get(id);
      if (job) {
        this.jobs.delete(id);
        this.terminateInMemoryJob(job);
      }
    }
    if (deletedIds.length > 0) {
      logger.info(`Deleted ${deletedIds.length} job(s).`);
      jobQueue.capacityChanged();
    }
    return deletedIds;
  }
}

export const jobManager = new JobManager();
