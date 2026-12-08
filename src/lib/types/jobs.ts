/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

export type JobStatus = 'waiting' | 'running' | 'success' | 'no_action' | 'error';

export type JobSourceKind = 'web' | 'api_key' | 'schedule';

export interface JobSource {
  kind: JobSourceKind;
  keyId?: string;
  keyName?: string;
}

export type JobSourceFilter =
  | { kind: JobSourceKind | 'unknown' }
  | { kind: 'key'; keyId: string }
  | { kind: 'schedule_id'; scheduleId: string }
  | { kind: 'schedule_name'; scheduleName: string };

export interface JobFilters {
  statuses?: JobStatus[];
  q?: string;
  from?: number;
  to?: number;
  source?: JobSourceFilter;
  retryable?: boolean;
}

export interface JobStatusCounts {
  waiting: number;
  running: number;
  success: number;
  no_action: number;
  error: number;
  total: number;
}

export interface JobListFacets {
  counts: JobStatusCounts;
  retryableCount: number;
}

export interface JobFilterOptions {
  /** scheduleId is null for a deleted schedule, matched by its saved name. */
  schedules: Array<{ scheduleId: string | null; name: string }>;
  apiKeys: Array<{ keyId: string; name: string }>;
}

export interface JobScheduleOrigin {
  scheduleId: string | null;
  scheduleName: string;
}

export interface JobListItem {
  id: string;
  url: string;
  status: JobStatus;
  startTime: number;
  endTime?: number;
  exitCode?: number;
  downloadCount: number;
  skipCount: number;
  batchCount?: number;
  retryOfJobId?: string;
  retriedByJobId?: string;
  retryable: boolean;
  source?: JobSourceKind;
  sourceKeyName?: string;
  origin?: JobScheduleOrigin;
}

export interface JobsSummary {
  counts: JobStatusCounts;
  totals: {
    downloads: number;
    skips: number;
  };
  retryableFailedCount: number;
  runningJobIds: string[];
  recent: JobListItem[];
}

export const ACTIVE_JOB_STATUSES: readonly JobStatus[] = ['waiting', 'running'];

export function isActiveJobStatus(status: JobStatus): boolean {
  return ACTIVE_JOB_STATUSES.includes(status);
}
