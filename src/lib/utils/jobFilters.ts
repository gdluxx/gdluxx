/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { JobFilters, JobSourceFilter, JobStatus } from '$lib/types/jobs';

export const JOB_STATUSES: readonly JobStatus[] = [
  'waiting',
  'running',
  'success',
  'no_action',
  'error',
];

export const MAX_SEARCH_LENGTH = 200;

export type DateRangePreset = '24h' | '7d' | '30d';

const PRESET_DURATIONS_MS: Record<DateRangePreset, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

export type JobSort = 'time' | 'downloads';
export type JobSortDir = 'asc' | 'desc';

/** The Jobs page's filter state as it appears in the page URL. */
export interface JobListView {
  statuses: JobStatus[];
  q: string;
  range: DateRangePreset | null;
  /** YYYY-MM-DD local dates; only used when range is null. */
  fromDate: string | null;
  toDate: string | null;
  /** A source token, see parseSourceFilter. */
  source: string | null;
  retryable: boolean;
  sort: JobSort;
  dir: JobSortDir;
}

export const DEFAULT_JOB_LIST_VIEW: JobListView = {
  statuses: [],
  q: '',
  range: null,
  fromDate: null,
  toDate: null,
  source: null,
  retryable: false,
  sort: 'time',
  dir: 'desc',
};

const SIMPLE_SOURCE_KINDS = ['web', 'api_key', 'schedule', 'unknown'] as const;

const SOURCE_PREFIXES = {
  key: 'key',
  schedule_id: 'schedule',
  schedule_name: 'schedule-name',
} as const;

export function parseSourceFilter(token: string): JobSourceFilter | undefined {
  if ((SIMPLE_SOURCE_KINDS as readonly string[]).includes(token)) {
    return { kind: token as (typeof SIMPLE_SOURCE_KINDS)[number] };
  }
  const separator = token.indexOf(':');
  if (separator <= 0) {
    return undefined;
  }
  const prefix = token.slice(0, separator);
  const value = token.slice(separator + 1);
  if (!value) {
    return undefined;
  }
  switch (prefix) {
    case SOURCE_PREFIXES.key:
      return { kind: 'key', keyId: value };
    case SOURCE_PREFIXES.schedule_id:
      return { kind: 'schedule_id', scheduleId: value };
    case SOURCE_PREFIXES.schedule_name:
      return { kind: 'schedule_name', scheduleName: value };
    default:
      return undefined;
  }
}

export function formatSourceFilter(filter: JobSourceFilter): string {
  switch (filter.kind) {
    case 'key':
      return `${SOURCE_PREFIXES.key}:${filter.keyId}`;
    case 'schedule_id':
      return `${SOURCE_PREFIXES.schedule_id}:${filter.scheduleId}`;
    case 'schedule_name':
      return `${SOURCE_PREFIXES.schedule_name}:${filter.scheduleName}`;
    default:
      return filter.kind;
  }
}

export function hasActiveFilter(filters: JobFilters): boolean {
  return Boolean(
    (filters.statuses && filters.statuses.length > 0) ||
    filters.q ||
    filters.from !== undefined ||
    filters.to !== undefined ||
    filters.source ||
    filters.retryable,
  );
}

function isDateString(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  return !Number.isNaN(new Date(`${value}T00:00:00`).getTime());
}

function isPreset(value: string | null): value is DateRangePreset {
  return value !== null && value in PRESET_DURATIONS_MS;
}

export function viewFromSearchParams(params: URLSearchParams): JobListView {
  const statuses = (params.get('status') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part): part is JobStatus => (JOB_STATUSES as readonly string[]).includes(part));

  const range = params.get('range');
  const fromDate = params.get('from');
  const toDate = params.get('to');
  const source = params.get('source');
  const sort = params.get('sort');
  const dir = params.get('dir');

  return {
    statuses: [...new Set(statuses)],
    q: (params.get('q') ?? '').trim().slice(0, MAX_SEARCH_LENGTH),
    range: isPreset(range) ? range : null,
    fromDate: !isPreset(range) && isDateString(fromDate) ? fromDate : null,
    toDate: !isPreset(range) && isDateString(toDate) ? toDate : null,
    source: source && parseSourceFilter(source) ? source : null,
    retryable: params.get('retryable') === '1',
    sort: sort === 'downloads' ? 'downloads' : 'time',
    dir: dir === 'asc' ? 'asc' : 'desc',
  };
}

/** Omits defaults so an unfiltered view keeps a bare /jobs URL. */
export function viewToSearchParams(view: JobListView): URLSearchParams {
  const params = new URLSearchParams();
  if (view.q.trim()) {
    params.set('q', view.q.trim());
  }
  if (view.statuses.length > 0) {
    params.set('status', view.statuses.join(','));
  }
  if (view.range) {
    params.set('range', view.range);
  } else {
    if (view.fromDate) {
      params.set('from', view.fromDate);
    }
    if (view.toDate) {
      params.set('to', view.toDate);
    }
  }
  if (view.source) {
    params.set('source', view.source);
  }
  if (view.retryable) {
    params.set('retryable', '1');
  }
  if (view.sort !== DEFAULT_JOB_LIST_VIEW.sort) {
    params.set('sort', view.sort);
  }
  if (view.dir !== DEFAULT_JOB_LIST_VIEW.dir) {
    params.set('dir', view.dir);
  }
  return params;
}

/**
 * Custom dates resolve in the caller's timezone, so a server-side call can
 * disagree with the browser by up to a day.
 */
export function viewToFilters(view: JobListView, now: number = Date.now()): JobFilters {
  const filters: JobFilters = {};
  if (view.statuses.length > 0) {
    filters.statuses = view.statuses;
  }
  const q = view.q.trim();
  if (q) {
    filters.q = q;
  }
  if (view.range) {
    filters.from = now - PRESET_DURATIONS_MS[view.range];
  } else {
    if (view.fromDate) {
      filters.from = new Date(`${view.fromDate}T00:00:00`).getTime();
    }
    if (view.toDate) {
      filters.to = new Date(`${view.toDate}T23:59:59.999`).getTime();
    }
  }
  const source = view.source ? parseSourceFilter(view.source) : undefined;
  if (source) {
    filters.source = source;
  }
  if (view.retryable) {
    filters.retryable = true;
  }
  return filters;
}

/** Query string for /api/jobs and the filtered bulk endpoints. */
export function filtersToApiParams(filters: JobFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.statuses && filters.statuses.length > 0) {
    params.set('status', filters.statuses.join(','));
  }
  if (filters.q) {
    params.set('q', filters.q);
  }
  if (filters.from !== undefined) {
    params.set('from', String(filters.from));
  }
  if (filters.to !== undefined) {
    params.set('to', String(filters.to));
  }
  if (filters.source) {
    params.set('source', formatSourceFilter(filters.source));
  }
  if (filters.retryable) {
    params.set('retryable', '1');
  }
  return params;
}

export function hasCustomDateRange(view: JobListView): boolean {
  return view.range === null && (view.fromDate !== null || view.toDate !== null);
}
