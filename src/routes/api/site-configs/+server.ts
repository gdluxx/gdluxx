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
import { siteConfigManager, type SiteConfig } from '$lib/server/siteConfigManager';
import { validateInput } from '$lib/server/validation/validation-utils';
import { createApiResponse, handleApiError, readJsonObject } from '$lib/server/api-utils';
import { siteConfigSchema } from '$lib/server/validation/site-config-validation';
import { serverLogger as logger } from '$lib/server/logger';
import { requireUser } from '$lib/server/auth/requireUser';

export const GET: RequestHandler = async ({ locals }) => {
  requireUser(locals);
  try {
    const configs = await siteConfigManager.getSiteConfigsAll();

    return createApiResponse({ configs });
  } catch (error) {
    logger.error('Failed to fetch site configs:', error);
    return handleApiError(error as Error);
  }
};

export const POST: RequestHandler = async ({ request, locals }) => {
  requireUser(locals);
  try {
    const data = await readJsonObject(request);

    validateInput(data, siteConfigSchema);

    const id = await siteConfigManager.createSiteConfig(data as unknown as SiteConfig);
    const config = await siteConfigManager.getSiteConfigById(id);

    return createApiResponse({ config });
  } catch (error) {
    logger.error('Failed to create site config:', error);
    return handleApiError(error as Error);
  }
};
