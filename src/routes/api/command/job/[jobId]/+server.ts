/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { RequestEvent } from '@sveltejs/kit';
import { type Job, jobManager } from '$lib/server/jobs/jobManager';
import type { RequestHandler } from './$types';
import { createApiError, createApiResponse, handleApiError } from '$lib/server/api-utils';
import { requireUser } from '$lib/server/auth/requireUser';
import { jobIdParamsSchema } from '$lib/server/validation/jobs-validation';

export const GET: RequestHandler = async ({ params, locals }: RequestEvent): Promise<Response> => {
  requireUser(locals);
  try {
    const parsed = jobIdParamsSchema.safeParse(params);
    if (!parsed.success) {
      return createApiError('Invalid job ID.', 400);
    }

    const job: Job | undefined = await jobManager.getJob(parsed.data.jobId);
    if (!job) {
      return createApiError('Job not found', 404);
    }

    const { process: _process, subscribers: _subscribers, ...jobData } = job;
    return createApiResponse({ job: jobData });
  } catch (error) {
    return handleApiError(error as Error);
  }
};

export const DELETE: RequestHandler = async ({
  params,
  locals,
}: RequestEvent): Promise<Response> => {
  requireUser(locals);
  try {
    const parsed = jobIdParamsSchema.safeParse(params);
    if (!parsed.success) {
      return createApiError('Invalid job ID.', 400);
    }

    const deleted: boolean = await jobManager.deleteJob(parsed.data.jobId);

    if (!deleted) {
      return createApiError('Job not found', 404);
    }

    return createApiResponse({ message: 'Job deleted successfully' });
  } catch (error) {
    return handleApiError(error as Error);
  }
};
