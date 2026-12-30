/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type {
  ActiveExtractionConfig,
  ExtractionBundle,
  ExtractionProfile,
  GalleryDisplayConfig,
} from '#src/content/types';
import {
  assertSavable,
  cloneActiveConfig,
  cloneGalleryConfig,
  DEFAULT_GALLERY_CONFIG,
  findProfileForUrl,
  isRecord,
  planImport,
  profilesForHost,
  type ExtractionImportApplyResult,
  type ExtractionImportPlan,
  type ExtractionProfileLookupResult,
  type ProfileScope,
  type SaveExtractionProfileInput,
} from '#src/shared/extractionProfiles';
import {
  DRAFT_CONFIGS_KEY,
  readProfileBundle,
  requireProfileBundle,
} from '#src/shared/profileStorage';
import { getValue, readStored, removeValue, setValue } from './storage';
import { updateStorage } from './storageWriter';

export * from '#src/shared/extractionProfiles';
export { UNREADABLE_BUNDLE_MESSAGE } from '#src/shared/profileStorage';

export interface StorageStatus {
  degraded: boolean;
  error?: string;
  resettable: boolean;
}

const SCOPE_PREF_KEY = 'gdluxx_extraction_scope_preference';
const ACTIVE_CONFIG_KEY = 'gdluxx_extraction_active_config';
const GALLERY_DEFAULTS_KEY = 'gdluxx_extraction_gallery_defaults';

export async function loadExtractionProfiles(): Promise<ExtractionProfile[]> {
  return Object.values((await requireProfileBundle()).profiles);
}

export async function exportExtractionProfiles(): Promise<ExtractionBundle> {
  return requireProfileBundle();
}

export async function getExtractionStorageStatus(): Promise<StorageStatus> {
  const read = await readProfileBundle();
  return 'error' in read
    ? { degraded: true, error: read.error.message, resettable: read.state === 'malformed' }
    : { degraded: false, resettable: false };
}

export async function saveExtractionProfile(
  input: SaveExtractionProfileInput,
): Promise<ExtractionProfileLookupResult> {
  assertSavable(input);
  const profile = await updateStorage<'saveProfile'>({ type: 'saveProfile', input });
  return { id: profile.id, profile };
}

export async function deleteExtractionProfile(id: string): Promise<void> {
  await updateStorage<'deleteProfile'>({ type: 'deleteProfile', id });
}

export async function renameExtractionProfile(id: string, name: string): Promise<void> {
  await updateStorage<'renameProfile'>({ type: 'renameProfile', id, name });
}

export async function getProfilesForHost(host: string): Promise<ExtractionProfile[]> {
  return profilesForHost(await requireProfileBundle(), host);
}

export async function getProfileForUrl(
  urlString: string,
): Promise<ExtractionProfileLookupResult | null> {
  const match = findProfileForUrl(await requireProfileBundle(), urlString);
  if (!match) return null;
  updateStorage<'touchProfile'>({ type: 'touchProfile', id: match.id }).catch((error) => {
    console.warn('Failed to update when the profile was last used', error);
  });
  return match;
}

export async function planExtractionImport(
  bundle: ExtractionBundle,
  options?: { newerWins?: boolean },
): Promise<ExtractionImportPlan> {
  return planImport(bundle, await requireProfileBundle(), options?.newerWins === true);
}

export async function applyExtractionImportPlan(
  plan: ExtractionImportPlan,
): Promise<ExtractionImportApplyResult> {
  return updateStorage<'importProfiles'>({ type: 'importProfiles', plan });
}

export async function importExtractionProfiles(
  bundle: ExtractionBundle,
): Promise<ExtractionImportApplyResult> {
  return applyExtractionImportPlan(await planExtractionImport(bundle));
}

export async function clearExtractionProfiles(): Promise<void> {
  await updateStorage<'clearProfiles'>({ type: 'clearProfiles' });
}

export async function resetExtractionProfiles(): Promise<void> {
  await updateStorage<'resetProfiles'>({ type: 'resetProfiles' });
}

export async function getPreferredScope(): Promise<ProfileScope | null> {
  return getValue<ProfileScope | null>(SCOPE_PREF_KEY, null);
}

export async function setPreferredScope(scope: ProfileScope): Promise<void> {
  try {
    await setValue(SCOPE_PREF_KEY, scope);
  } catch {
    // setValue already logged it, and losing the preference shouldn't fail a save
  }
}

export async function loadDraftConfig(host: string): Promise<ActiveExtractionConfig | null> {
  // Legacy global draft can't be attributed to a host, discard it
  removeValue(ACTIVE_CONFIG_KEY).catch(() => {});

  if (!host) return null;
  const read = await readStored(DRAFT_CONFIGS_KEY, (drafts) => {
    const entry = isRecord(drafts) ? drafts[host] : null;
    return isRecord(entry) && isRecord(entry.config)
      ? cloneActiveConfig(entry.config as unknown as ActiveExtractionConfig)
      : null;
  });
  return read.state === 'valid' ? read.value : null;
}

export async function persistDraftConfig(
  host: string,
  config: ActiveExtractionConfig,
): Promise<void> {
  if (!host) return;
  await updateStorage<'saveDraft'>({ type: 'saveDraft', host, config });
}

export async function clearDraftConfig(host: string): Promise<void> {
  if (!host) return;
  await updateStorage<'clearDraft'>({ type: 'clearDraft', host });
}

export async function loadGalleryDefaults(): Promise<GalleryDisplayConfig> {
  try {
    const stored = await getValue<GalleryDisplayConfig | null>(GALLERY_DEFAULTS_KEY, null);
    if (!stored || typeof stored !== 'object') return { ...DEFAULT_GALLERY_CONFIG };
    return cloneGalleryConfig(stored) ?? { ...DEFAULT_GALLERY_CONFIG };
  } catch {
    return { ...DEFAULT_GALLERY_CONFIG };
  }
}

export async function saveGalleryDefaults(config: GalleryDisplayConfig): Promise<void> {
  await setValue(GALLERY_DEFAULTS_KEY, cloneGalleryConfig(config) ?? { ...DEFAULT_GALLERY_CONFIG });
}
