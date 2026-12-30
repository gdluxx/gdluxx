/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { ProfileCapacityError, ProfileError } from '#src/shared/extractionProfiles';
import {
  UPDATE_STORAGE_ACTION,
  type StorageOperation,
  type StorageOperationType,
  type StorageResponse,
  type StorageResult,
} from '#src/shared/storageOperations';

function toError({ error, errorName }: { error: string; errorName?: string }): Error {
  if (errorName === 'ProfileCapacityError') return new ProfileCapacityError(error);
  return errorName ? new ProfileError(error) : new Error(error);
}

export async function updateStorage<T extends StorageOperationType>(
  operation: Extract<StorageOperation, { type: T }>,
): Promise<StorageResult<T>> {
  const response = (await browser.runtime.sendMessage({
    action: UPDATE_STORAGE_ACTION,
    // Firefox can't send Svelte's $state proxies, so this turns them back into plain objects
    operation: JSON.parse(JSON.stringify(operation)),
  })) as StorageResponse<T> | undefined;

  if (!response) throw new Error('No response from the background script');
  if (!response.success) throw toError(response);
  return response.data;
}
