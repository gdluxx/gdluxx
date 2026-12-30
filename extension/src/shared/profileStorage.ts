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
  BUNDLE_VERSION,
  BundleVersionTooNewError,
  cloneExtractionBundle,
  emptyBundle,
  isRecord,
  ProfileError,
  repairStoredProfiles,
} from '#src/shared/extractionProfiles';
import { readValues } from '#utils/storage';

export const PROFILES_KEY = 'gdluxx_extraction_profiles';
export const PROFILES_VERSION_KEY = 'gdluxx_extraction_profiles_version';
export const DRAFT_CONFIGS_KEY = 'gdluxx_extraction_draft_configs';

export const UNREADABLE_BUNDLE_MESSAGE =
  'Saved extraction profiles are stored in a shape this version of the extension does not recognize, so they have been left untouched. To start over, use "Reset local profiles" in the Extraction Profiles settings.';
export const STORAGE_FAILED_MESSAGE =
  'Saved extraction profiles could not be read from browser storage, so nothing was changed. Try again in a moment.';
export const STORED_TOO_NEW_MESSAGE =
  'Saved extraction profiles were written by a newer version of the extension. Update the extension to use them.';

export type ProfileBundleRead =
  | { state: 'absent' }
  | { state: 'valid'; bundle: ExtractionBundle }
  | { state: 'malformed' | 'failed' | 'newer'; error: ProfileError };

function finiteVersion(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : BUNDLE_VERSION;
}

/** Never writes and never throws. */
export async function readProfileBundle(): Promise<ProfileBundleRead> {
  let entries: Record<string, unknown>;
  try {
    entries = await readValues([PROFILES_KEY, PROFILES_VERSION_KEY]);
  } catch (error) {
    console.error('Failed to read extraction profiles', error);
    return { state: 'failed', error: new ProfileError(STORAGE_FAILED_MESSAGE) };
  }

  const stored = entries[PROFILES_KEY];
  const newest = Math.max(
    finiteVersion(entries[PROFILES_VERSION_KEY]),
    finiteVersion(isRecord(stored) ? stored.version : undefined),
  );
  if (newest > BUNDLE_VERSION) {
    return { state: 'newer', error: new BundleVersionTooNewError(newest, STORED_TOO_NEW_MESSAGE) };
  }
  if (stored === undefined || stored === null) return { state: 'absent' };

  try {
    if (isRecord(stored) && isRecord(stored.profiles)) {
      const bundle = cloneExtractionBundle(stored as unknown as ExtractionBundle);
      repairStoredProfiles(bundle);
      return { state: 'valid', bundle };
    }
  } catch (error) {
    console.error('Stored extraction profiles are damaged', error);
  }
  return { state: 'malformed', error: new ProfileError(UNREADABLE_BUNDLE_MESSAGE) };
}

export async function requireProfileBundle(): Promise<ExtractionBundle> {
  const read = await readProfileBundle();
  if (read.state === 'absent') return emptyBundle();
  if (read.state === 'valid') return read.bundle;
  throw read.error;
}
