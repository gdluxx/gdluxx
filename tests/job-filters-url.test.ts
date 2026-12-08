/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { describe, expect, test } from 'vitest';
import {
  DEFAULT_JOB_LIST_VIEW,
  filtersToApiParams,
  formatSourceFilter,
  parseSourceFilter,
  viewFromSearchParams,
  viewToFilters,
  viewToSearchParams,
  type JobListView,
} from '$lib/utils/jobFilters';

function fromQuery(query: string): JobListView {
  return viewFromSearchParams(new URLSearchParams(query));
}

describe('source tokens', () => {
  test.each([
    'web',
    'api_key',
    'schedule',
    'unknown',
    'key:abc',
    'schedule:s1',
    'schedule-name:Nightly: art',
  ])('%s round-trips', (token) => {
    const parsed = parseSourceFilter(token);
    expect(parsed).toBeDefined();
    expect(formatSourceFilter(parsed!)).toBe(token);
  });

  test.each(['', 'bogus', 'key:', ':abc', 'other:1'])('rejects %j', (token) => {
    expect(parseSourceFilter(token)).toBeUndefined();
  });
});

describe('page URL', () => {
  test('an unfiltered view is a bare URL', () => {
    expect(viewToSearchParams(DEFAULT_JOB_LIST_VIEW).toString()).toBe('');
    expect(fromQuery('')).toEqual(DEFAULT_JOB_LIST_VIEW);
  });

  test('a full view round-trips', () => {
    const view: JobListView = {
      statuses: ['error', 'success'],
      q: 'pixiv',
      range: null,
      fromDate: '2026-11-01',
      toDate: '2026-11-30',
      source: 'schedule-name:Nightly',
      retryable: true,
      sort: 'downloads',
      dir: 'asc',
    };

    expect(fromQuery(viewToSearchParams(view).toString())).toEqual(view);
  });

  test('a preset range wins over custom dates', () => {
    expect(fromQuery('range=7d&from=2026-11-01')).toMatchObject({
      range: '7d',
      fromDate: null,
      toDate: null,
    });
  });

  test('invalid params fall back to defaults', () => {
    expect(
      fromQuery(
        'status=nope,error&range=1y&from=2026-13-45&source=bogus&sort=size&dir=up&retryable=yes',
      ),
    ).toEqual({ ...DEFAULT_JOB_LIST_VIEW, statuses: ['error'] });
  });
});

describe('API filters', () => {
  const now = Date.UTC(2026, 11, 4, 12);

  test('a preset resolves relative to now', () => {
    expect(viewToFilters({ ...DEFAULT_JOB_LIST_VIEW, range: '24h' }, now)).toEqual({
      from: now - 24 * 60 * 60 * 1000,
    });
  });

  test('custom dates cover the whole local day', () => {
    const filters = viewToFilters({
      ...DEFAULT_JOB_LIST_VIEW,
      fromDate: '2026-11-01',
      toDate: '2026-11-01',
    });

    expect(filters.from).toBe(new Date(2026, 10, 1).getTime());
    expect(filters.to).toBe(new Date(2026, 10, 2).getTime() - 1);
  });

  test('search is trimmed and an empty search is no filter', () => {
    expect(viewToFilters({ ...DEFAULT_JOB_LIST_VIEW, q: '  pixiv ' })).toEqual({ q: 'pixiv' });
    expect(viewToFilters({ ...DEFAULT_JOB_LIST_VIEW, q: '   ' })).toEqual({});
  });

  test('filters serialize to the API parameter names', () => {
    const params = filtersToApiParams({
      statuses: ['error'],
      q: 'pixiv',
      from: 1,
      to: 2,
      source: { kind: 'key', keyId: 'k1' },
      retryable: true,
    });

    expect(Object.fromEntries(params)).toEqual({
      status: 'error',
      q: 'pixiv',
      from: '1',
      to: '2',
      source: 'key:k1',
      retryable: '1',
    });
  });
});
