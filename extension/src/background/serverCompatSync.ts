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
  isEndpointAbsent,
  mightBeEndpointAbsent,
  proxyPing,
  type PingData,
  type ProxyApiResult,
} from '#src/background/apiProxy';
import {
  computeFingerprint,
  getServerCompat,
  hasCapability,
  invalidateServerCompat,
  isBlocked,
  markCapabilityAbsent,
  recordPingFailure,
  recordPingSuccess,
} from '#src/shared/serverCompat';
import { API_KEY_KEY, readConnection, SERVER_URL_KEY } from '#src/shared/connection';

const STALE_COMPAT_TTL_MS = 5 * 60 * 60 * 1000; // 5h

export const COMPAT_ALARM_NAME = 'gdluxx-compat-refresh';
const COMPAT_ALARM_PERIOD_MINUTES = 6 * 60; // 6h

const DEMAND_REPING_KEY = 'gdluxx_compat_reping';
// Has its own cooldown so job polling while offline can't use up the overlay's refresh
const UNCLEAR_REPING_KEY = 'gdluxx_compat_unclear_reping';
const PING_COOLDOWN_MS = 15 * 60 * 1000; // 15m per fingerprint

export type CompatRefreshReason = 'capability-blocked' | 'overlay-open';

interface PingMarker {
  fingerprint: string;
  attemptedAt: number;
}

export interface CompatRefreshResult {
  pinged: boolean;
  throttled: boolean;
}

const inFlightPings = new Map<string, Promise<ProxyApiResult<PingData> | null>>();

export async function pingAndRecordCompat(
  serverUrl: string,
  apiKey: string,
): Promise<ProxyApiResult<PingData>> {
  const fingerprint = computeFingerprint(serverUrl, apiKey);
  const result = await proxyPing(serverUrl, apiKey);
  if (result.success) {
    await recordPingSuccess(fingerprint, {
      serverVersion: result.data?.serverVersion,
      protocolVersion: result.data?.protocolVersion,
      capabilities: result.data?.capabilities,
      maxBatchUrls: result.data?.maxBatchUrls,
    });
  } else {
    await recordPingFailure(fingerprint);
  }
  return result;
}

async function pingIfConfigured(): Promise<void> {
  const { serverUrl, apiKey } = await readConnection();
  if (!serverUrl || !apiKey) return;
  try {
    await pingAndRecordCompat(serverUrl, apiKey);
  } catch (error) {
    console.error('gdluxx: automatic compat ping failed', error);
  }
}

export async function refreshCompatOnLaunch(): Promise<void> {
  await pingIfConfigured();
}

export async function ensureFreshCompat(): Promise<void> {
  const compat = await getServerCompat();
  const now = Date.now();
  const lastSuccess = typeof compat?.pingedAt === 'number' ? compat.pingedAt : null;
  if (lastSuccess !== null && now - lastSuccess < STALE_COMPAT_TTL_MS) {
    return; // confirmed within the TTL
  }
  await pingIfConfigured();
}

async function readPingMarker(markerKey: string): Promise<PingMarker | null> {
  try {
    const stored = await browser.storage.local.get(markerKey);
    const value = stored[markerKey];
    if (typeof value !== 'object' || value === null) return null;
    const record = value as Partial<PingMarker>;
    return typeof record.fingerprint === 'string' && typeof record.attemptedAt === 'number'
      ? { fingerprint: record.fingerprint, attemptedAt: record.attemptedAt }
      : null;
  } catch {
    return null;
  }
}

async function pingUnlessCoolingDown(
  markerKey: string,
  reason: string,
  serverUrl: string,
  apiKey: string,
): Promise<ProxyApiResult<PingData> | null> {
  const fingerprint = computeFingerprint(serverUrl, apiKey);
  const now = Date.now();
  const marker = await readPingMarker(markerKey);
  if (marker?.fingerprint === fingerprint && now - marker.attemptedAt < PING_COOLDOWN_MS) {
    return null;
  }

  try {
    await browser.storage.local.set({
      [markerKey]: { fingerprint, attemptedAt: now } satisfies PingMarker,
    });
  } catch (error) {
    console.error('gdluxx: failed to persist the compat re-ping marker', error);
  }

  console.warn(`gdluxx: re-pinging server compatibility (reason: ${reason})`);

  try {
    return await pingAndRecordCompat(serverUrl, apiKey);
  } catch (error) {
    console.error('gdluxx: compat re-ping failed', error);
    return { success: false, error: 'Compatibility check failed' };
  }
}

/** Resolves to null when the cooldown skipped the ping. */
function sharePing(
  markerKey: string,
  reason: string,
  serverUrl: string,
  apiKey: string,
): { joined: boolean; result: Promise<ProxyApiResult<PingData> | null> } {
  const key = `${markerKey}:${computeFingerprint(serverUrl, apiKey)}`;
  const running = inFlightPings.get(key);
  if (running) return { joined: true, result: running };

  const result = pingUnlessCoolingDown(markerKey, reason, serverUrl, apiKey).finally(() => {
    inFlightPings.delete(key);
  });
  inFlightPings.set(key, result);
  return { joined: false, result };
}

export async function refreshCompatOnDemand(
  reason: CompatRefreshReason,
  flag?: string,
): Promise<ProxyApiResult<CompatRefreshResult>> {
  const { serverUrl, apiKey } = await readConnection();
  if (!serverUrl || !apiKey) {
    return { success: true, data: { pinged: false, throttled: false } };
  }

  if (flag && hasCapability(await getServerCompat(), flag) === 'yes') {
    return { success: true, data: { pinged: false, throttled: false } };
  }

  const { joined, result } = sharePing(
    DEMAND_REPING_KEY,
    flag ? `${reason}, flag: ${flag}` : reason,
    serverUrl,
    apiKey,
  );
  const pinged = (await result) !== null && !joined;
  return { success: true, data: { pinged, throttled: !pinged } };
}

export async function invalidateAndRepingCompat(serverUrl: string, apiKey: string): Promise<void> {
  const fingerprint = computeFingerprint(serverUrl, apiKey);
  await invalidateServerCompat(fingerprint);
  if (!serverUrl || !apiKey) return;
  try {
    await pingAndRecordCompat(serverUrl, apiKey);
  } catch (error) {
    console.error('gdluxx: re-ping after credential change failed', error);
  }
}

// Firefox can report a key as changed when it was rewritten with the same value
export function connectionChanged(
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
): boolean {
  return [SERVER_URL_KEY, API_KEY_KEY].some(
    (key) => key in changes && changes[key].oldValue !== changes[key].newValue,
  );
}

let repingQueue: Promise<void> = Promise.resolve();
let repingQueued = false;

export function repingAfterConnectionChange(): Promise<void> {
  if (repingQueued) return repingQueue;
  repingQueued = true;
  repingQueue = repingQueue.then(async () => {
    repingQueued = false;
    try {
      const { serverUrl, apiKey } = await readConnection();
      await invalidateAndRepingCompat(serverUrl, apiKey);
    } catch (error) {
      console.error('gdluxx: failed to refresh after a connection change', error);
    }
  });
  return repingQueue;
}

export type CorroborationOutcome = 'confirmed-absent' | 'transient';

export async function corroborateAbsence(
  flag: string,
  failure: ProxyApiResult<unknown>,
  serverUrl: string,
  apiKey: string,
): Promise<CorroborationOutcome> {
  let ping: ProxyApiResult<PingData> | null = null;
  if (isEndpointAbsent(failure)) {
    ping = await pingAndRecordCompat(serverUrl, apiKey);
  } else if (mightBeEndpointAbsent(failure)) {
    ping = await sharePing(UNCLEAR_REPING_KEY, `unclear failure, flag: ${flag}`, serverUrl, apiKey)
      .result;
  }
  if (!ping?.success) {
    return 'transient';
  }

  const compat = await getServerCompat();
  if (compat?.fingerprint !== computeFingerprint(serverUrl, apiKey) || !isBlocked(compat, flag)) {
    return 'transient';
  }

  return 'confirmed-absent';
}

export async function markCapabilitiesAbsentFromEvidence(
  flags: readonly string[],
  serverUrl: string,
  apiKey: string,
): Promise<void> {
  if (flags.length === 0) return;

  const fingerprint = computeFingerprint(serverUrl, apiKey);
  const compat = await getServerCompat();
  if (!compat || compat.fingerprint !== fingerprint || compat.pingedAt === null) {
    try {
      await pingAndRecordCompat(serverUrl, apiKey);
    } catch (error) {
      console.error('gdluxx: ping before marking capability absence failed', error);
    }
  }

  for (const flag of flags) {
    await markCapabilityAbsent(flag);
  }
}

export async function ensureCompatAlarm(): Promise<void> {
  await browser.alarms.create(COMPAT_ALARM_NAME, {
    periodInMinutes: COMPAT_ALARM_PERIOD_MINUTES,
  });
}
