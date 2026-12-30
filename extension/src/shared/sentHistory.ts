/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { isRecord } from '#src/shared/extractionProfiles';

export const SENT_URLS_KEY = 'gdluxx_sent_urls';
export const JOB_RESULTS_KEY = 'gdluxx_job_results';

const MAX_SENT_HOSTS = 20;
const MAX_SENT_URLS_PER_HOST = 500;

export type SentStatus = 'sent' | 'success' | 'no_action' | 'error' | 'untracked';

export interface SentEntry {
  sentAt: number;
  status: SentStatus;
  jobId?: string;
}

export interface SentHostRecord {
  urls: Record<string, SentEntry>;
  savedAt: number;
}

export type SentUrlsMap = Record<string, SentHostRecord>;

// Mirror of gdluxx_job_results element shape - jobTracker.ts CompletedJobResult
export interface JobResultEntry {
  jobId: string;
  url: string;
  status: 'success' | 'no_action' | 'error' | 'unknown' | 'untracked';
  downloadCount: number;
  skipCount: number;
  endTime?: number;
  batchId: string;
}

export function normaliseHost(host: string): string {
  return host.trim().toLowerCase();
}

function isSentStatus(value: unknown): value is SentStatus {
  return (
    value === 'sent' ||
    value === 'success' ||
    value === 'no_action' ||
    value === 'error' ||
    value === 'untracked'
  );
}

function cloneSentEntry(entry: unknown): SentEntry | null {
  if (!entry || typeof entry !== 'object') return null;
  const candidate = entry as Partial<SentEntry>;
  if (typeof candidate.sentAt !== 'number' || !isSentStatus(candidate.status)) return null;
  return {
    sentAt: candidate.sentAt,
    status: candidate.status,
    jobId: typeof candidate.jobId === 'string' ? candidate.jobId : undefined,
  };
}

function cloneHostRecord(record: unknown): SentHostRecord | null {
  if (!record || typeof record !== 'object') return null;
  const candidate = record as Partial<SentHostRecord>;
  if (!candidate.urls || typeof candidate.urls !== 'object') return null;
  const urls: Record<string, SentEntry> = {};
  for (const [url, entry] of Object.entries(candidate.urls)) {
    const cloned = cloneSentEntry(entry);
    if (cloned) urls[url] = cloned;
  }
  return {
    urls,
    savedAt: typeof candidate.savedAt === 'number' ? candidate.savedAt : Date.now(),
  };
}

export function parseSentUrlsMap(stored: unknown): SentUrlsMap | null {
  if (!isRecord(stored)) return null;
  const map: SentUrlsMap = {};
  for (const [host, record] of Object.entries(stored)) {
    const cloned = cloneHostRecord(record);
    if (cloned) map[host] = cloned;
  }
  return map;
}

export function pruneSentUrlsMap(map: SentUrlsMap): void {
  const hostEntries = Object.entries(map);
  if (hostEntries.length <= MAX_SENT_HOSTS) return;
  hostEntries
    .sort(([, a], [, b]) => a.savedAt - b.savedAt)
    .slice(0, hostEntries.length - MAX_SENT_HOSTS)
    .forEach(([host]) => {
      delete map[host];
    });
}

export function pruneHostUrls(record: SentHostRecord): void {
  const urlEntries = Object.entries(record.urls);
  if (urlEntries.length <= MAX_SENT_URLS_PER_HOST) return;
  urlEntries
    .sort(([, a], [, b]) => a.sentAt - b.sentAt)
    .slice(0, urlEntries.length - MAX_SENT_URLS_PER_HOST)
    .forEach(([url]) => {
      delete record.urls[url];
    });
}
