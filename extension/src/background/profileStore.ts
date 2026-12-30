/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { ExtractionBundle } from '#src/content/types';
import {
  applyImportPlan,
  buildSavedProfile,
  BUNDLE_VERSION,
  cloneActiveConfig,
  cloneExtractionBundle,
  emptyBundle,
  isRecord,
  MAX_DRAFT_HOSTS,
  ProfileError,
  pruneByLimits,
} from '#src/shared/extractionProfiles';
import {
  DRAFT_CONFIGS_KEY,
  PROFILES_KEY,
  PROFILES_VERSION_KEY,
  readProfileBundle,
  requireProfileBundle,
} from '#src/shared/profileStorage';
import type {
  StorageOperation,
  StorageOperationType,
  StorageResponse,
  StorageResult,
} from '#src/shared/storageOperations';
import { readForUpdate, setValue, setValues } from '#utils/storage';
import { clearSent, reconcileSent, recordSent } from '#src/background/sentHistoryWriter';

type Handlers = {
  [T in StorageOperationType]: (
    operation: Extract<StorageOperation, { type: T }>,
  ) => Promise<StorageResult<T>>;
};

async function writeBundle(bundle: ExtractionBundle): Promise<void> {
  await setValues({
    [PROFILES_KEY]: cloneExtractionBundle(bundle),
    [PROFILES_VERSION_KEY]: BUNDLE_VERSION,
  });
}

function pruneDrafts(drafts: Record<string, unknown>): void {
  const savedAt = (entry: unknown) =>
    isRecord(entry) && typeof entry.savedAt === 'number' ? entry.savedAt : 0;
  Object.entries(drafts)
    .sort(([, a], [, b]) => savedAt(b) - savedAt(a))
    .slice(MAX_DRAFT_HOSTS)
    .forEach(([host]) => {
      delete drafts[host];
    });
}

function readDrafts(): Promise<Record<string, unknown>> {
  return readForUpdate(DRAFT_CONFIGS_KEY, (value) => (isRecord(value) ? value : null), {});
}

const handlers: Handlers = {
  async saveProfile({ input }) {
    const bundle = await requireProfileBundle();
    const profile = buildSavedProfile(input, bundle.profiles);
    bundle.profiles[profile.id] = profile;
    pruneByLimits(bundle);
    await writeBundle(bundle);
    return profile;
  },

  async deleteProfile({ id }) {
    const bundle = await requireProfileBundle();
    if (!Object.hasOwn(bundle.profiles, id)) return;
    delete bundle.profiles[id];
    await writeBundle(bundle);
  },

  async renameProfile({ id, name }) {
    const bundle = await requireProfileBundle();
    if (!Object.hasOwn(bundle.profiles, id)) return;
    const profile = bundle.profiles[id];
    profile.name = name.trim() || undefined;
    profile.updatedAt = Date.now();
    await writeBundle(bundle);
  },

  async touchProfile({ id }) {
    const bundle = await requireProfileBundle();
    if (!Object.hasOwn(bundle.profiles, id)) return;
    bundle.profiles[id].lastUsed = Date.now();
    await writeBundle(bundle);
  },

  async importProfiles({ plan }) {
    const { bundle, applied } = applyImportPlan(plan, await requireProfileBundle());
    await writeBundle(bundle);
    return applied;
  },

  async clearProfiles() {
    await requireProfileBundle();
    await writeBundle(emptyBundle());
  },

  async resetProfiles() {
    const { state } = await readProfileBundle();
    if (state !== 'malformed') {
      throw new ProfileError('Saved extraction profiles are not damaged, so nothing was reset.');
    }
    await writeBundle(emptyBundle());
  },

  async saveDraft({ host, config }) {
    const drafts = await readDrafts();
    drafts[host] = { config: cloneActiveConfig(config), savedAt: Date.now() };
    pruneDrafts(drafts);
    await setValue(DRAFT_CONFIGS_KEY, drafts);
  },

  async clearDraft({ host }) {
    const drafts = await readDrafts();
    if (!Object.hasOwn(drafts, host)) return;
    delete drafts[host];
    await setValue(DRAFT_CONFIGS_KEY, drafts);
  },

  recordSent,
  reconcileSent,
  clearSent,
};

let queue: Promise<unknown> = Promise.resolve();

export function runStorageOperation(operation: StorageOperation): Promise<StorageResponse> {
  const run = async (): Promise<StorageResponse> => {
    try {
      const handler = handlers[operation.type] as (
        op: StorageOperation,
      ) => Promise<StorageResult<StorageOperationType>>;
      return { success: true, data: await handler(operation) };
    } catch (error) {
      console.error(`gdluxx: storage update "${operation.type}" failed`, error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown storage error',
        errorName: error instanceof ProfileError ? error.name : undefined,
      };
    }
  };
  const result = queue.then(run);
  queue = result;
  return result;
}
