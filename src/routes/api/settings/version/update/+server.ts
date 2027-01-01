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
import { updateBinary } from '$lib/server/version/versionManager';
import { serverLogger as logger } from '$lib/server/logger';
import { createApiResponse, handleApiError } from '$lib/server/api-utils';
import { requireUser } from '$lib/server/auth/requireUser';

export const POST: RequestHandler = async ({ locals }): Promise<Response> => {
  requireUser(locals);
  try {
    const { info, updated } = await updateBinary();
    return createApiResponse({
      ...info,
      binaryExists: true,
      message: updated ? 'Update completed successfully.' : 'Already up to date.',
    });
  } catch (error) {
    logger.error('Error in update:', error);
    return handleApiError(error);
  }
};
