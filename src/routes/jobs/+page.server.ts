/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { PageServerLoad } from './$types';
import { serverLogger as logger } from '$lib/server/logger';
import type { JobFilterOptions, JobListFacets, JobListItem } from '$lib/types/jobs';
import { filtersToApiParams, viewFromSearchParams, viewToFilters } from '$lib/utils/jobFilters';

interface JobsPayload {
  jobs: JobListItem[];
  total: number;
  facets?: JobListFacets;
}

const EMPTY_FILTER_OPTIONS: JobFilterOptions = { schedules: [], apiKeys: [] };

async function fetchData<T>(fetch: typeof globalThis.fetch, endpoint: string): Promise<T | null> {
  try {
    const response = await fetch(endpoint);
    const payload = await response.json();
    return response.ok && payload.success ? (payload.data as T) : null;
  } catch (error) {
    logger.error(`Error loading ${endpoint}:`, error);
    return null;
  }
}

export const load: PageServerLoad = async ({ fetch, url }) => {
  const view = viewFromSearchParams(url.searchParams);
  // Returned with the rows so the client seeds with the exact filters behind
  // them, rather than resolving date presets a second time.
  const filters = viewToFilters(view);
  const params = filtersToApiParams(filters);
  params.set('sort', view.sort);
  params.set('dir', view.dir);

  const [jobs, filterOptions] = await Promise.all([
    fetchData<JobsPayload>(fetch, `/api/jobs?${params}`),
    fetchData<JobFilterOptions>(fetch, '/api/jobs/filter-options'),
  ]);

  return {
    success: jobs !== null,
    error: jobs === null ? 'Failed to load jobs' : undefined,
    jobs: jobs?.jobs ?? [],
    total: jobs?.total ?? 0,
    facets: jobs?.facets ?? null,
    filterOptions: filterOptions ?? EMPTY_FILTER_OPTIONS,
    view,
    filters,
  };
};
