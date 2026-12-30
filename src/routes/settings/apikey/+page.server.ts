/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { fail } from '@sveltejs/kit';
import { dev } from '$app/environment';
import type { Actions } from './$types';
import { serverLogger as logger } from '$lib/server/logger';
import { createPageLoad } from '$lib/utils/page-load';
import { ClientError } from '$lib/server/clientError';
import { requireUser } from '$lib/server/auth/requireUser';
import {
  createApiKey,
  findApiKeyByName,
  deleteApiKey,
  API_KEY_VALIDATION,
  validateApiKeyName,
  validateExpirationDate,
  type ApiKey,
  type NewApiKeyResponse,
} from '$lib/server/apikey';

const getClientSafeMessage = (error: Error) => {
  if (dev) {
    return error.message;
  }

  if (error.name === 'ValidationError') {
    return 'Invalid input provided.';
  }
  if (error.name === 'NotFoundError') {
    return 'Resource not found.';
  }

  return 'An unexpected error occurred.';
};

export const load = createPageLoad({
  endpoint: '/api/settings/apikey',
  fallback: { apiKeys: [] },
  errorMessage: 'Failed to load API keys',
});

export const actions: Actions = {
  create: async ({ request, locals }) => {
    const user = requireUser(locals);
    try {
      const formData = await request.formData();
      const name = formData.get('name') as string;
      const expiresAt = formData.get('expiresAt') as string;
      const neverExpires = formData.get('neverExpires') !== null;

      if (!name?.trim()) {
        return fail(400, {
          error: API_KEY_VALIDATION.NAME.REQUIRED_MESSAGE,
          success: false,
        });
      }

      const nameError: string | null = validateApiKeyName(name);
      if (nameError) {
        return fail(400, {
          error: nameError,
          success: false,
        });
      }

      const trimmedName: string = name.trim();
      const existingKey: ApiKey | null = await findApiKeyByName(trimmedName, user.id);
      if (existingKey) {
        return fail(400, {
          error: API_KEY_VALIDATION.NAME.DUPLICATE_MESSAGE,
          success: false,
        });
      }

      const expirationDate = !neverExpires && expiresAt ? expiresAt : undefined;
      if (expirationDate) {
        const expirationError: string | null = validateExpirationDate(expirationDate);
        if (expirationError) {
          return fail(400, {
            error: expirationError,
            success: false,
          });
        }
      }

      // Three states: neverExpires -> null (never-expiring), no date given ->
      // undefined (manager's 365-day default), explicit date -> that Date.
      const expiresAtInput: Date | null | undefined = neverExpires
        ? null
        : expirationDate
          ? new Date(expirationDate)
          : undefined;
      const result = await createApiKey(trimmedName, user.id, expiresAtInput);

      const response: NewApiKeyResponse = {
        apiKey: {
          id: result.id,
          name: result.name,
          userId: result.userId,
          createdAt: new Date(result.createdAt).toISOString(),
          expiresAt: result.expiresAt ? new Date(result.expiresAt).toISOString() : null,
          lastUsedAt: null,
        },
        plainKey: result.key,
      };

      return {
        success: true,
        apiKey: response.apiKey,
        plainKey: response.plainKey,
      };
    } catch (error) {
      logger.error('Error creating API key:', error);
      return fail(500, {
        error: getClientSafeMessage(error as Error),
        success: false,
      });
    }
  },

  delete: async ({ request, locals }) => {
    const user = requireUser(locals);
    try {
      const formData = await request.formData();
      const keyId = formData.get('keyId') as string;

      if (!keyId) {
        return fail(400, {
          error: 'API key ID is required',
          success: false,
        });
      }

      await deleteApiKey(keyId, user.id);

      return {
        success: true,
        message: 'API key deleted successfully',
        deletedKeyId: keyId,
      };
    } catch (error) {
      if (error instanceof ClientError) {
        return fail(error.statusCode, { error: error.message, success: false });
      }
      logger.error('Error deleting API key:', error);
      return fail(500, {
        error: getClientSafeMessage(error as Error),
        success: false,
      });
    }
  },
};
