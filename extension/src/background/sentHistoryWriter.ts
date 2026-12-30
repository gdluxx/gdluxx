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
  JOB_RESULTS_KEY,
  normaliseHost,
  parseSentUrlsMap,
  pruneHostUrls,
  pruneSentUrlsMap,
  SENT_URLS_KEY,
  type JobResultEntry,
  type SentUrlsMap,
} from '#src/shared/sentHistory';
import type { SentUrl } from '#src/shared/storageOperations';
import { getValue, readForUpdate, removeValue, setValue } from '#utils/storage';

function readSentUrls(): Promise<SentUrlsMap> {
  return readForUpdate(SENT_URLS_KEY, parseSentUrlsMap, {});
}

export async function recordSent({
  host,
  accepted,
}: {
  host: string;
  accepted: SentUrl[];
}): Promise<void> {
  const safeHost = normaliseHost(host);
  if (!safeHost || accepted.length === 0) return;

  const map = await readSentUrls();
  const now = Date.now();
  const record = map[safeHost] ?? { urls: {}, savedAt: now };
  for (const { url, jobId } of accepted) {
    record.urls[url] = { sentAt: now, status: 'sent', jobId };
  }
  record.savedAt = now;
  pruneHostUrls(record);
  map[safeHost] = record;
  pruneSentUrlsMap(map);
  await setValue(SENT_URLS_KEY, map);
}

export async function reconcileSent({ host }: { host: string }): Promise<boolean> {
  const map = await readSentUrls();
  const record = map[normaliseHost(host)];
  if (!record || Object.keys(record.urls).length === 0) return false;

  const jobResults = await getValue<JobResultEntry[]>(JOB_RESULTS_KEY, []);
  if (!Array.isArray(jobResults) || jobResults.length === 0) return false;

  // Feed is newest-first; first match per key wins.
  const byJobId = new Map<string, JobResultEntry>();
  const byUrl = new Map<string, JobResultEntry>();
  for (const entry of jobResults) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.jobId && !byJobId.has(entry.jobId)) byJobId.set(entry.jobId, entry);
    if (entry.url && !byUrl.has(entry.url)) byUrl.set(entry.url, entry);
  }

  let changed = false;
  for (const [url, sentEntry] of Object.entries(record.urls)) {
    // A known jobId is matched exclusively by jobId - falling back to a
    // URL match when that jobId isn't (yet) in the feed risks
    // attributing a different job's outcome to this entry.
    const match = sentEntry.jobId ? byJobId.get(sentEntry.jobId) : byUrl.get(url);
    if (!match || match.status === 'unknown' || match.status === sentEntry.status) continue;
    sentEntry.status = match.status;
    changed = true;
  }

  if (!changed) return false;

  record.savedAt = Date.now();
  await setValue(SENT_URLS_KEY, map);
  return true;
}

export async function clearSent({ host }: { host?: string }): Promise<void> {
  if (host === undefined) {
    await removeValue(SENT_URLS_KEY);
    return;
  }
  const map = await readSentUrls();
  const safeHost = normaliseHost(host);
  if (!Object.hasOwn(map, safeHost)) return;
  delete map[safeHost];
  await setValue(SENT_URLS_KEY, map);
}
