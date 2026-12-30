/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import {
  normaliseHost,
  parseSentUrlsMap,
  SENT_URLS_KEY,
  type SentEntry,
} from '#src/shared/sentHistory';
import type { SentUrl } from '#src/shared/storageOperations';
import { readStored } from './storage';
import { updateStorage } from './storageWriter';

export { JOB_RESULTS_KEY, SENT_URLS_KEY, type SentStatus } from '#src/shared/sentHistory';

export async function loadSentUrlsForHost(host: string): Promise<Record<string, SentEntry>> {
  const read = await readStored(SENT_URLS_KEY, parseSentUrlsMap);
  if (read.state !== 'valid') return {};
  return read.value[normaliseHost(host)]?.urls ?? {};
}

export async function recordSentUrls(host: string, accepted: SentUrl[]): Promise<void> {
  if (!accepted.length) return;
  try {
    await updateStorage<'recordSent'>({ type: 'recordSent', host, accepted });
  } catch (error) {
    console.error('Failed to record sent URL history', error);
  }
}

export async function reconcileWithJobResults(host: string): Promise<boolean> {
  try {
    return await updateStorage<'reconcileSent'>({ type: 'reconcileSent', host });
  } catch (error) {
    console.error('Failed to reconcile sent URL history', error);
    return false;
  }
}

export async function clearSentHistory(host?: string): Promise<void> {
  await updateStorage<'clearSent'>({ type: 'clearSent', host });
}
