/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { jobManager } from '$lib/server/jobs/jobManager';
import type { RequestHandler } from './$types';
import { createApiError, createApiResponse, handleApiError } from '$lib/server/api-utils';
import { parseJson } from '$lib/server/validation/zod';
import {
  JOB_FILTER_QUERY_KEYS,
  jobsDeleteSchema,
  jobsQuerySchema,
} from '$lib/server/validation/jobs-validation';
import { attachOrigins } from '$lib/server/jobs/jobOrigins';
import { requireUser } from '$lib/server/auth/requireUser';

const QUERY_KEYS = ['limit', 'offset', 'sort', 'dir', 'ids', ...JOB_FILTER_QUERY_KEYS];

export const GET: RequestHandler = async ({ url, locals }): Promise<Response> => {
  const user = requireUser(locals);
  try {
    const raw: Record<string, string> = {};
    for (const key of QUERY_KEYS) {
      const value = url.searchParams.get(key);
      if (value !== null) {
        raw[key] = value;
      }
    }

    const parsed = jobsQuerySchema.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues[0]?.message ?? 'Invalid query parameters.';
      return createApiError(message, 400);
    }

    const { limit, offset, sort, dir, ids, filters } = parsed.data;
    const result = ids
      ? await jobManager.getJobsByIds(ids)
      : await jobManager.getJobsList({ limit, offset, filters, sort, dir });

    const enrichedJobs = attachOrigins(result.jobs, user.id);

    const resp = createApiResponse({
      jobs: enrichedJobs,
      total: result.total,
      facets: 'facets' in result ? result.facets : undefined,
      limit,
      offset,
    });
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    return handleApiError(error as Error);
  }
};

export const DELETE: RequestHandler = async ({ request, locals }): Promise<Response> => {
  requireUser(locals);
  try {
    const parseResult = await parseJson(request, jobsDeleteSchema);
    if ('errorResponse' in parseResult) {
      return parseResult.errorResponse;
    }

    const { ids, all, filters } = parseResult.data;
    const deletedCount = all
      ? await jobManager.deleteMatchingJobs(filters ?? {})
      : await jobManager.deleteJobs(ids ?? []);

    return createApiResponse({ deletedCount });
  } catch (error) {
    return handleApiError(error as Error);
  }
};
