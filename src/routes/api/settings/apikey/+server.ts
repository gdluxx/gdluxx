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
import {
  createApiKey,
  listApiKeys,
  findApiKeyByName,
  API_KEY_VALIDATION,
  validateApiKeyName,
  validateExpirationDate,
  type ApiKey,
  type CreateApiKeyRequest,
  type NewApiKeyResponse,
  createApiKeySchema,
} from '$lib/server/apikey';
import {
  createApiError,
  createApiResponse,
  handleApiError,
  readJsonObject,
} from '$lib/server/api-utils';
import { ClientError } from '$lib/server/clientError';
import { validateInput } from '$lib/server/validation/validation-utils';
import { requireUser } from '$lib/server/auth/requireUser';

export const GET: RequestHandler = async ({ locals }): Promise<Response> => {
  const user = requireUser(locals);
  try {
    const apiKeys: ApiKey[] = await listApiKeys(user.id);
    const resp = createApiResponse({ apiKeys });
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    logger.error('Error loading API keys:', error);
    return handleApiError(new Error(API_KEY_VALIDATION.SERVER.LOAD_FAILED));
  }
};

export const POST: RequestHandler = async ({ request, locals }): Promise<Response> => {
  const user = requireUser(locals);
  try {
    const payload = await readJsonObject(request);
    validateInput(payload, createApiKeySchema);
    const body = payload as unknown as CreateApiKeyRequest;

    const nameError: string | null = validateApiKeyName(body.name || '');
    if (nameError) {
      return createApiError(nameError, 400);
    }

    const trimmedName: string = body.name.trim();
    const existingKey: ApiKey | null = await findApiKeyByName(trimmedName, user.id);
    if (existingKey) {
      return createApiError(API_KEY_VALIDATION.NAME.DUPLICATE_MESSAGE, 409);
    }

    if (body.expiresAt) {
      const expirationError: string | null = validateExpirationDate(body.expiresAt);
      if (expirationError) {
        return createApiError(expirationError, 400);
      }
    }

    const expiresAt: Date | undefined = body.expiresAt ? new Date(body.expiresAt) : undefined;
    const result = await createApiKey(trimmedName, user.id, expiresAt);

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

    const resp = createApiResponse(response);
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    if (error instanceof ClientError) {
      return handleApiError(error);
    }
    logger.error('Error creating API key:', error);
    return handleApiError(new Error(API_KEY_VALIDATION.SERVER.CREATION_FAILED));
  }
};
