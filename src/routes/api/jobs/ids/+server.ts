/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { RequestHandler } from './$types';
import { jobManager } from '$lib/server/jobs/jobManager';
import { createApiError, createApiResponse, handleApiError } from '$lib/server/api-utils';
import { requireUser } from '$lib/server/auth/requireUser';
import { jobFiltersSchema } from '$lib/server/validation/jobs-validation';
import { MAX_SELECTED_JOBS } from '$lib/utils/jobSelection';

const formatCount = (value: number) => value.toLocaleString('en-US');

/** Captures the jobs matching the filters for an explicit selection. An empty query selects from every job. */
export const GET: RequestHandler = async ({ url, locals }): Promise<Response> => {
  requireUser(locals);
  try {
    const raw: Record<string, string> = {};
    for (const [key, value] of url.searchParams) {
      if (key in raw) {
        return createApiError(`Repeated query parameter: ${key}.`, 400);
      }
      raw[key] = value;
    }

    const parsed = jobFiltersSchema.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? 'Invalid query parameters.';
      return createApiError(message, 400);
    }

    const result = await jobManager.getMatchingJobs(parsed.data);
    if (result.overflow) {
      return createApiError(
        `${formatCount(result.total)} jobs match. Narrow the filters to ${formatCount(MAX_SELECTED_JOBS)} or fewer to select them.`,
        400,
      );
    }

    const resp = createApiResponse({ jobs: result.jobs });
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    return handleApiError(error);
  }
};
