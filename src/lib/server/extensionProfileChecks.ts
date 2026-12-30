/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { listApiKeys } from '$lib/server/apikey';
import { createApiError } from '$lib/server/api-utils';
import {
  MAX_PROFILES_PER_HOST,
  MAX_TOTAL_PROFILES,
} from '$lib/server/validation/extensionProfiles';

export async function checkKeyOwner(apiKeyId: string, userId: string): Promise<Response | null> {
  const apiKeys = await listApiKeys(userId);
  return apiKeys.some((key) => key.id === apiKeyId)
    ? null
    : createApiError('API key not found', 404);
}

export function checkNewProfile(
  existing: Record<string, { host: string }>,
  id: string,
  host: string,
): Response | null {
  if (Object.hasOwn(existing, id)) {
    return createApiError('A profile with this scope/host/path already exists.', 409);
  }

  const profiles = Object.values(existing);
  if (profiles.length >= MAX_TOTAL_PROFILES) {
    return createApiError(
      `Backup already holds the maximum of ${MAX_TOTAL_PROFILES} profiles.`,
      400,
    );
  }
  if (profiles.filter((profile) => profile.host === host).length >= MAX_PROFILES_PER_HOST) {
    return createApiError(
      `Host "${host}" already has the maximum of ${MAX_PROFILES_PER_HOST} profiles.`,
      400,
    );
  }
  return null;
}
