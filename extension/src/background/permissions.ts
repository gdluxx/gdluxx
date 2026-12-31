/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

const OVERLAY_SCRIPT_ID = 'gdluxx-overlay-script';
const OVERLAY_SCRIPT_PATH = 'content-scripts/overlay.js';

// Firefox forgets about the click after any await, so nothing can go before the request
export async function requestOrigins(origins: string[]): Promise<boolean> {
  try {
    return await browser.permissions.request({ origins });
  } catch (error) {
    console.error('Failed to request origins', error);
    return false;
  }
}

export type CookieAccessCheck =
  { ok: true } | { ok: false; reason: 'cookies' | 'origin' | 'error'; detail?: string };

/**
 * Report whether cookie capture is currently permitted for an origin
 *
 * Deliberately check-only, `permissions.request()` must run inside a user
 * input handler, and `runtime.onMessage` is not one, so requesting from the
 * background would throw. The `cookies` permission is granted from the popup
 * instead and the origin from the popup's existing enable buttons.
 *
 * The two `contains()` calls are kept separate caller can tell user
 * which grant is actually missing
 */
export async function checkCookieAccess(originPattern: string): Promise<CookieAccessCheck> {
  try {
    const hasCookies = await browser.permissions.contains({ permissions: ['cookies'] });
    if (!hasCookies) return { ok: false, reason: 'cookies' };

    const hasOrigin = await browser.permissions.contains({ origins: [originPattern] });
    if (!hasOrigin) return { ok: false, reason: 'origin' };

    return { ok: true };
  } catch (error) {
    console.error('Failed to check cookie permissions', error);
    return {
      ok: false,
      reason: 'error',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function registerOverlayForGrantedOrigins(): Promise<void> {
  const { origins = [] } = await browser.permissions.getAll();

  await browser.scripting
    .unregisterContentScripts({ ids: [OVERLAY_SCRIPT_ID] })
    .catch(() => undefined);

  if (!origins.length) return;

  await browser.scripting.registerContentScripts([
    {
      id: OVERLAY_SCRIPT_ID,
      js: [OVERLAY_SCRIPT_PATH],
      matches: origins,
      runAt: 'document_idle',
    },
  ]);
}

let syncQueue: Promise<string | null> = Promise.resolve(null);
let syncWaiting = false;

/** Never throws. Resolves to an error message, or null if it worked. */
export function syncOverlayRegistration(): Promise<string | null> {
  if (syncWaiting) return syncQueue;
  syncWaiting = true;
  syncQueue = syncQueue.then(async () => {
    syncWaiting = false;
    try {
      await registerOverlayForGrantedOrigins();
      return null;
    } catch (error) {
      console.error('Failed to sync overlay registration', error);
      const detail = error instanceof Error ? error.message : String(error);
      return `Could not update where the overlay runs: ${detail}`;
    }
  });
  return syncQueue;
}

browser.permissions.onRemoved.addListener(async (perms) => {
  if (!perms.origins?.length) return;

  await syncOverlayRegistration();
});
