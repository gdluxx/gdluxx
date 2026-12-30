/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { ActiveExtractionConfig, ExtractionProfile } from '#src/content/types';
import {
  isRecord,
  type ExtractionImportApplyResult,
  type ExtractionImportPlan,
  type SaveExtractionProfileInput,
} from '#src/shared/extractionProfiles';

export const UPDATE_STORAGE_ACTION = 'updateStorage';

export type SentUrl = { url: string; jobId?: string };

export type StorageOperation =
  | { type: 'saveProfile'; input: SaveExtractionProfileInput }
  | { type: 'deleteProfile'; id: string }
  | { type: 'renameProfile'; id: string; name: string }
  | { type: 'touchProfile'; id: string }
  | { type: 'importProfiles'; plan: ExtractionImportPlan }
  | { type: 'clearProfiles' }
  | { type: 'resetProfiles' }
  | { type: 'saveDraft'; host: string; config: ActiveExtractionConfig }
  | { type: 'clearDraft'; host: string }
  | { type: 'recordSent'; host: string; accepted: SentUrl[] }
  | { type: 'reconcileSent'; host: string }
  | { type: 'clearSent'; host?: string };

export type StorageOperationType = StorageOperation['type'];

interface StorageResults {
  saveProfile: ExtractionProfile;
  importProfiles: ExtractionImportApplyResult;
  reconcileSent: boolean;
}

export type StorageResult<T extends StorageOperationType> = T extends keyof StorageResults
  ? StorageResults[T]
  : void;

export type StorageResponse<T extends StorageOperationType = StorageOperationType> =
  { success: true; data: StorageResult<T> } | { success: false; error: string; errorName?: string };

const isString = (value: unknown): value is string => typeof value === 'string';

const VALIDATORS: Record<StorageOperationType, (op: Record<string, unknown>) => boolean> = {
  saveProfile: ({ input }) =>
    isRecord(input) &&
    isString(input.host) &&
    isRecord(input.extraction) &&
    Array.isArray(input.rules),
  deleteProfile: ({ id }) => isString(id),
  renameProfile: ({ id, name }) => isString(id) && isString(name),
  touchProfile: ({ id }) => isString(id),
  importProfiles: ({ plan }) =>
    isRecord(plan) && Array.isArray(plan.toAdd) && Array.isArray(plan.toOverwrite),
  clearProfiles: () => true,
  resetProfiles: () => true,
  saveDraft: ({ host, config }) =>
    isString(host) && host !== '' && isRecord(config) && isRecord(config.extraction),
  clearDraft: ({ host }) => isString(host),
  recordSent: ({ host, accepted }) =>
    isString(host) &&
    Array.isArray(accepted) &&
    accepted.every((entry) => isRecord(entry) && isString(entry.url)),
  reconcileSent: ({ host }) => isString(host),
  clearSent: ({ host }) => host === undefined || isString(host),
};

export function isStorageOperation(value: unknown): value is StorageOperation {
  return (
    isRecord(value) &&
    isString(value.type) &&
    Object.hasOwn(VALIDATORS, value.type) &&
    VALIDATORS[value.type as StorageOperationType](value)
  );
}
