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
import { serverLogger as logger } from '$lib/server/logger';
import { deleteApiKey } from '$lib/server/apikey/apiKeyManager';
import { createApiError, createApiResponse, handleApiError } from '$lib/server/api-utils';
import { ClientError } from '$lib/server/clientError';
import { requireUser } from '$lib/server/auth/requireUser';

export const DELETE: RequestHandler = async ({ params, locals }): Promise<Response> => {
  const user = requireUser(locals);
  try {
    const { keyId } = params;

    if (!keyId) {
      return createApiError('API key ID is required', 400);
    }

    await deleteApiKey(keyId, user.id);

    return createApiResponse({
      message: 'API key deleted successfully',
      deletedKeyId: keyId,
    });
  } catch (error) {
    if (error instanceof ClientError) {
      return handleApiError(error);
    }
    logger.error('Error deleting API key:', error);
    return createApiError('Failed to delete API key', 500);
  }
};
