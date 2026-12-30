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
  createApiError,
  createApiResponse,
  handleApiError,
  readJsonObject,
} from '$lib/server/api-utils';
import { ClientError } from '$lib/server/clientError';
import { validateInput } from '$lib/server/validation/validation-utils';
import { configUpdateSchema } from '$lib/server/validation/config-validation';
import { readConfigFile, writeConfigFile } from '$lib/server/config-utils';
import type { ConfigReadResult, ConfigWriteResult } from '$lib/server/config-utils';
import { requireUser } from '$lib/server/auth/requireUser';
import { ProhibitedConfigError } from '$lib/server/validation/exec-policy';

export const GET: RequestHandler = async ({ locals }): Promise<Response> => {
  requireUser(locals);
  try {
    const result: ConfigReadResult = await readConfigFile();
    const resp = createApiResponse(result);
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    logger.error('Error reading config file:', error);
    return handleApiError(error as Error);
  }
};

export const POST: RequestHandler = async ({ request, locals }): Promise<Response> => {
  requireUser(locals);
  try {
    const contentType = request.headers.get('content-type') || '';

    let content: string;

    if (contentType.includes('multipart/form-data')) {
      // Handling file upload
      const formData = await request.formData();
      const file = formData.get('file');

      if (!(file instanceof File)) {
        throw new ClientError('No file uploaded', 400);
      }

      if (!file.name.endsWith('.json')) {
        throw new ClientError('Only JSON files are allowed', 400);
      }

      content = await file.text();
    } else {
      const body = await readJsonObject(request);
      validateInput(body, configUpdateSchema);
      content = body.content as string;
    }

    const result: ConfigWriteResult = await writeConfigFile(content);
    const resp = createApiResponse(result);
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    if (error instanceof ProhibitedConfigError) {
      logger.warn('Rejected config write:', error.violations);
      return createApiError(error.clientMessage, 400);
    }
    logger.error('Error saving file:', error);
    return handleApiError(error as Error);
  }
};
