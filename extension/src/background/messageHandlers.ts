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
  proxyCommand,
  proxyCookiesDelete,
  proxyCookiesGet,
  proxyCookiesPut,
  proxyExtractionDelete,
  proxyExtractionGet,
  proxyExtractionPut,
  proxyProfilesDelete,
  proxyProfilesGet,
  proxyProfilesPut,
  proxySubsDelete,
  proxySubsGet,
  proxySubsPut,
  type ExtractionBackupData,
  type ProfilesBundle,
  type ProxyApiResult,
  type SubsBundle,
} from '#src/background/apiProxy';
import { captureCookiesForDomain } from '#src/background/cookieCapture';
import { recordPendingBatch } from '#src/background/jobTracker';
import type { MessageHandler, MessagePayload, MessageSender } from '#src/background/messageRouter';
import { toggleOverlayInTab } from '#src/background/overlayToggle';
import {
  checkCookieAccess,
  syncOverlayRegistrationFromPermissions,
} from '#src/background/permissions';
import { runStorageOperation } from '#src/background/profileStore';
import {
  corroborateAndMarkAbsent,
  markCapabilitiesAbsentFromEvidence,
  pingAndRecordCompat,
  refreshCompatOnDemand,
  type CompatRefreshReason,
} from '#src/background/serverCompatSync';
import type { ExtractionBundle } from '#src/content/types';
import { isConfigured, readConnection, type Connection } from '#src/shared/connection';
import {
  FALLBACK_URLS_CAPABILITY,
  fallbackSuppressedLogMessage,
  fallbackSuppressedNoticeText,
} from '#src/shared/extractionFallback';
import {
  diffStrippedOptionalFields,
  OPTIONAL_PROFILE_FIELD_CAPABILITIES,
} from '#src/shared/extractionProfileFields';
import { formatOriginPattern } from '#src/shared/originPattern';
import {
  compatNoticePairKey,
  cookieSyncBlockedMessage,
  FALLBACK_NOTICE_KEY,
  getServerCompat,
  hasCapability,
  isBlocked,
  type ServerCompat,
} from '#src/shared/serverCompat';
import {
  isStorageOperation,
  UPDATE_STORAGE_ACTION,
  type StorageOperation,
} from '#src/shared/storageOperations';

const NOT_CONFIGURED_MESSAGE =
  'gdluxx is not configured. Add your server URL and API key in the connection settings.';

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || isString(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function hasBundle(message: MessagePayload): boolean {
  const { bundle, syncedBy } = message;
  if (typeof bundle !== 'object' || bundle === null) return false;
  const { version, profiles } = bundle as { version?: unknown; profiles?: unknown };
  return (
    typeof version === 'number' &&
    typeof profiles === 'object' &&
    profiles !== null &&
    isOptionalString(syncedBy)
  );
}

function hasValidDirectories(message: MessagePayload): boolean {
  return isOptionalString(message.customDirectory) && isOptionalString(message.siteDirectory);
}

function withConnection(
  run: (connection: Connection, message: MessagePayload, sender: MessageSender) => Promise<unknown>,
): MessageHandler['handle'] {
  return async (message, sender) => {
    const connection = await readConnection();
    if (!isConfigured(connection)) {
      return { success: false, error: NOT_CONFIGURED_MESSAGE, message: NOT_CONFIGURED_MESSAGE };
    }
    return run(connection, message, sender);
  };
}

function siteFromSender(sender: MessageSender): { domain: string; originPattern: string } | null {
  try {
    const url = new URL(sender.tab?.url ?? '');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const originPattern = formatOriginPattern(url.href);
    return originPattern ? { domain: url.hostname, originPattern } : null;
  } catch {
    return null;
  }
}

async function claimFallbackNotice(compat: ServerCompat | null): Promise<boolean> {
  if (!compat) return false;
  try {
    const key = compatNoticePairKey(compat);
    const stored = await browser.storage.local.get(FALLBACK_NOTICE_KEY);
    if (stored[FALLBACK_NOTICE_KEY] === key) return false;
    await browser.storage.local.set({ [FALLBACK_NOTICE_KEY]: key });
    return true;
  } catch (error) {
    console.error('gdluxx: failed to read/write the fallback notice flag', error);
    return false; // fail closed, a lost breadcrumb beats a notification loop
  }
}

async function withCookieCapabilityGate<T>(
  { serverUrl, apiKey }: Connection,
  call: () => Promise<ProxyApiResult<T>>,
): Promise<ProxyApiResult<T>> {
  const compat = await getServerCompat();
  if (isBlocked(compat, 'cookies.sync')) {
    return { success: false, error: cookieSyncBlockedMessage(compat) };
  }

  const result = await call();
  if (result.success || !isEndpointAbsent(result)) {
    return result;
  }

  const outcome = await corroborateAndMarkAbsent('cookies.sync', serverUrl, apiKey);
  if (outcome === 'confirmed-absent') {
    return { success: false, error: cookieSyncBlockedMessage(await getServerCompat()) };
  }
  return result; // transient - pass the original error through unchanged
}

async function saveExtraction(
  { serverUrl, apiKey }: Connection,
  bundle: ExtractionBundle,
  syncedBy?: string,
): Promise<ProxyApiResult<ExtractionBackupData>> {
  const result = await proxyExtractionPut(serverUrl, apiKey, bundle, syncedBy);
  if (!result.success || !result.data?.bundle) {
    return result;
  }

  const { fields, profileIds } = diffStrippedOptionalFields(bundle, result.data.bundle);
  if (fields.length === 0) {
    return result;
  }

  console.warn(
    `gdluxx: server dropped profile field(s) ${fields.join(', ')} on ${profileIds.length} profile(s) during backup`,
  );
  await markCapabilitiesAbsentFromEvidence(
    fields.map((field) => OPTIONAL_PROFILE_FIELD_CAPABILITIES[field]),
    serverUrl,
    apiKey,
  );

  return { ...result, strippedFields: fields };
}

interface SendUrlMessage {
  tabUrl: string;
  fallbackUrls?: string[];
  fallbackSuppressedCount?: number;
  customDirectory?: string;
  siteDirectory?: string;
}

async function sendUrl({ serverUrl, apiKey }: Connection, message: SendUrlMessage) {
  const { tabUrl, fallbackUrls, fallbackSuppressedCount, customDirectory, siteDirectory } = message;
  const result = await proxyCommand(
    serverUrl,
    apiKey,
    [tabUrl],
    customDirectory,
    siteDirectory,
    fallbackUrls,
  );
  if (!result.success) {
    return { success: false, message: result.error ?? 'Failed to send URL' };
  }

  try {
    await recordPendingBatch(result.data?.results ?? [], tabUrl, undefined, [tabUrl], true);
  } catch (error) {
    console.error('gdluxx: failed to record pending batch', error);
  }

  let successMessage = result.message ?? 'URL sent successfully!';
  if (siteDirectory || customDirectory) {
    successMessage += ` → ${[siteDirectory, customDirectory].filter(Boolean).join('/')}`;
  }
  if (fallbackUrls?.length) {
    const compat = await getServerCompat();
    if (hasCapability(compat, FALLBACK_URLS_CAPABILITY) === 'yes') {
      const count = fallbackUrls.length;
      successMessage += ` (direct-link fallback ready for ${count} extracted URL${
        count === 1 ? '' : 's'
      } if unsupported)`;
    }
  } else if (fallbackSuppressedCount) {
    const compat = await getServerCompat();
    const version = compat?.serverVersion ?? null;
    console.warn(fallbackSuppressedLogMessage(version, fallbackSuppressedCount));
    if (await claimFallbackNotice(compat)) {
      successMessage += fallbackSuppressedNoticeText(version, fallbackSuppressedCount);
    }
  }

  return { success: true, message: successMessage, data: result.data };
}

async function openOverlay(tabId: number): Promise<void> {
  try {
    await syncOverlayRegistrationFromPermissions();
    await toggleOverlayInTab(tabId);
  } catch (error) {
    console.error('Failed to open overlay', error);
    try {
      await browser.notifications.create({
        type: 'basic',
        iconUrl: 'icon/48.png',
        title: 'gdluxx Extension',
        message: 'Failed to open the overlay in that tab.',
      });
    } catch (notifyError) {
      console.error('Failed to show overlay-open failure notification', notifyError);
    }
  }
}

export const messageHandlers: Record<string, MessageHandler> = {
  getConnectionStatus: {
    handle: async () => ({
      success: true,
      data: { configured: isConfigured(await readConnection()) },
    }),
  },

  openOptions: {
    handle: async () => {
      await browser.runtime.openOptionsPage();
      return { success: true };
    },
  },

  ping: {
    extensionPageOnly: true,
    isValid: ({ serverUrl, apiKey }) =>
      isString(serverUrl) && serverUrl !== '' && isString(apiKey) && apiKey !== '',
    handle: async ({ serverUrl, apiKey }) =>
      pingAndRecordCompat(serverUrl as string, apiKey as string),
  },

  openOverlay: {
    extensionPageOnly: true,
    isValid: ({ tabId }) => Number.isInteger(tabId),
    handle: async ({ tabId }) => {
      // Not awaited because the popup closes itself as soon as this responds
      void openOverlay(tabId as number);
      return { success: true, message: 'Opening overlay' };
    },
  },

  syncOverlayRegistration: {
    extensionPageOnly: true,
    handle: async () => {
      await syncOverlayRegistrationFromPermissions();
      return { success: true, message: 'Overlay registration synced' };
    },
  },

  showNotification: {
    isValid: ({ title, message }) => isString(title) && isString(message),
    handle: async ({ title, message }) => {
      await browser.notifications.create({
        type: 'basic',
        iconUrl: 'icon/48.png',
        title: title as string,
        message: message as string,
      });
      return { success: true };
    },
  },

  refreshCompat: {
    isValid: ({ reason, flag }) =>
      (reason === 'capability-blocked' || reason === 'overlay-open') && isOptionalString(flag),
    handle: async ({ reason, flag }) =>
      refreshCompatOnDemand(reason as CompatRefreshReason, flag as string | undefined),
  },

  sendUrl: {
    isValid: (message) =>
      isString(message.tabUrl) &&
      hasValidDirectories(message) &&
      (message.fallbackUrls === undefined || isStringArray(message.fallbackUrls)) &&
      (message.fallbackSuppressedCount === undefined ||
        typeof message.fallbackSuppressedCount === 'number'),
    handle: withConnection((connection, message) =>
      sendUrl(connection, message as unknown as SendUrlMessage),
    ),
  },

  sendCommand: {
    isValid: (message) =>
      isStringArray(message.urls) &&
      hasValidDirectories(message) &&
      isOptionalString(message.batchId) &&
      (message.final === undefined || typeof message.final === 'boolean'),
    handle: withConnection(async ({ serverUrl, apiKey }, message, sender) => {
      const urls = message.urls as string[];
      const result = await proxyCommand(
        serverUrl,
        apiKey,
        urls,
        message.customDirectory as string | undefined,
        message.siteDirectory as string | undefined,
      );
      if (result.success && result.data?.results?.length) {
        try {
          await recordPendingBatch(
            result.data.results,
            sender.tab?.url,
            message.batchId as string | undefined,
            urls,
            message.final as boolean | undefined,
          );
        } catch (error) {
          console.error('gdluxx: failed to record pending batch', error);
        }
      }
      return result;
    }),
  },

  [UPDATE_STORAGE_ACTION]: {
    isValid: ({ operation }) => isStorageOperation(operation),
    handle: ({ operation }) => runStorageOperation(operation as StorageOperation),
  },

  getProfiles: {
    handle: withConnection(({ serverUrl, apiKey }) => proxyProfilesGet(serverUrl, apiKey)),
  },
  saveProfiles: {
    isValid: hasBundle,
    handle: withConnection(({ serverUrl, apiKey }, { bundle, syncedBy }) =>
      proxyProfilesPut(serverUrl, apiKey, bundle as ProfilesBundle, syncedBy as string | undefined),
    ),
  },
  deleteProfiles: {
    handle: withConnection(({ serverUrl, apiKey }) => proxyProfilesDelete(serverUrl, apiKey)),
  },

  getSubs: {
    handle: withConnection(({ serverUrl, apiKey }) => proxySubsGet(serverUrl, apiKey)),
  },
  saveSubs: {
    isValid: hasBundle,
    handle: withConnection(({ serverUrl, apiKey }, { bundle, syncedBy }) =>
      proxySubsPut(serverUrl, apiKey, bundle as SubsBundle, syncedBy as string | undefined),
    ),
  },
  deleteSubs: {
    handle: withConnection(({ serverUrl, apiKey }) => proxySubsDelete(serverUrl, apiKey)),
  },

  getExtraction: {
    handle: withConnection(({ serverUrl, apiKey }) => proxyExtractionGet(serverUrl, apiKey)),
  },
  saveExtraction: {
    isValid: hasBundle,
    handle: withConnection((connection, { bundle, syncedBy }) =>
      saveExtraction(connection, bundle as ExtractionBundle, syncedBy as string | undefined),
    ),
  },
  deleteExtraction: {
    handle: withConnection(({ serverUrl, apiKey }) => proxyExtractionDelete(serverUrl, apiKey)),
  },

  checkCookiePermission: {
    handle: async (_message, sender) => {
      const site = siteFromSender(sender);
      if (!site) return { success: true, data: { granted: false, reason: 'origin' } };
      const access = await checkCookieAccess(site.originPattern);
      return {
        success: true,
        data: access.ok
          ? { granted: true }
          : { granted: false, reason: access.reason, detail: access.detail },
      };
    },
  },

  syncCookies: {
    isValid: ({ syncedBy }) => isOptionalString(syncedBy),
    handle: withConnection(async (connection, { syncedBy }, sender) => {
      const site = siteFromSender(sender);
      if (!site) {
        return { success: false, error: 'Cookies can only be synced from an HTTP or HTTPS page.' };
      }

      return withCookieCapabilityGate(connection, async () => {
        // Firefox-only on Tabs.Tab while undefined elsewhere leaves getAll on
        // its default store, which is correct for Chrome
        const storeId = sender.tab?.cookieStoreId;
        const capture = await captureCookiesForDomain(site.domain, site.originPattern, storeId);
        if (!capture.success || !capture.cookies) {
          return { success: false, error: capture.error ?? 'Failed to capture cookies' };
        }
        return proxyCookiesPut(
          connection.serverUrl,
          connection.apiKey,
          site.domain,
          capture.cookies,
          syncedBy as string | undefined,
        );
      });
    }),
  },

  getCookies: {
    handle: withConnection((connection) =>
      withCookieCapabilityGate(connection, () =>
        proxyCookiesGet(connection.serverUrl, connection.apiKey),
      ),
    ),
  },

  deleteCookies: {
    isValid: ({ domain }) => isOptionalString(domain),
    handle: withConnection((connection, { domain }) =>
      withCookieCapabilityGate(connection, () =>
        proxyCookiesDelete(connection.serverUrl, connection.apiKey, domain as string | undefined),
      ),
    ),
  },
};
