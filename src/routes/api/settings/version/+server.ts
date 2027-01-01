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
import {
  readVersionInfo,
  writeVersionInfo,
  getCurrentVersionFromBinary,
  checkBinaryExists,
  checkForUpdate,
  getSourceInfo,
  type VersionInfo,
} from '$lib/server/version/versionManager';
import { serverLogger as logger } from '$lib/server/logger';
import { createApiError, createApiResponse, handleApiError } from '$lib/server/api-utils';
import { requireUser } from '$lib/server/auth/requireUser';

export const GET: RequestHandler = async ({ locals }): Promise<Response> => {
  requireUser(locals);
  try {
    let versionInfo: VersionInfo = await readVersionInfo();
    const binaryExists: boolean = await checkBinaryExists();

    // If the binary isn't found, clear the stored version
    if (!binaryExists && versionInfo.current !== null) {
      versionInfo.current = null;
      await writeVersionInfo(versionInfo);
    }

    // If no current version, get it from binary
    if (versionInfo.current === null && binaryExists) {
      const currentActualVersion = await getCurrentVersionFromBinary();
      if (currentActualVersion) {
        // An update may have finished while the old binary was answering
        versionInfo = await readVersionInfo();
        if (versionInfo.current === null) {
          versionInfo.current = currentActualVersion;
          await writeVersionInfo(versionInfo);
        }
      }
    }

    const resp = createApiResponse({ ...versionInfo, source: getSourceInfo(), binaryExists });
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    logger.error('Error in version status:', error);
    return createApiError('Failed to get version status', 500);
  }
};

export const POST: RequestHandler = async ({ locals }): Promise<Response> => {
  requireUser(locals);
  try {
    const versionInfo: VersionInfo = await checkForUpdate();
    const binaryExists: boolean = await checkBinaryExists();

    const resp = createApiResponse({ ...versionInfo, source: getSourceInfo(), binaryExists });
    resp.headers.set('Cache-Control', 'no-store');
    return resp;
  } catch (error) {
    logger.error('Error checking for updates:', error);
    return handleApiError(error);
  }
};
