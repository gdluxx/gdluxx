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
import { createApiResponse, handleApiError } from '$lib/server/api-utils';
import { requireUser } from '$lib/server/auth/requireUser';
import { readApiKeyFilterOptions } from '$lib/server/jobs/jobsManager';
import { readScheduleFilterOptions } from '$lib/server/schedules/scheduleRunManager';
import type { JobFilterOptions } from '$lib/types/jobs';

export const GET: RequestHandler = async ({ locals }): Promise<Response> => {
  requireUser(locals);
  try {
    const options: JobFilterOptions = {
      schedules: readScheduleFilterOptions(),
      apiKeys: readApiKeyFilterOptions(),
    };
    const resp = createApiResponse(options);
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    return handleApiError(error as Error);
  }
};
