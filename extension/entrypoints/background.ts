/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { proxyCommand } from '#src/background/apiProxy';
import {
  recordPendingBatch,
  handleJobsAlarm,
  handleNotificationClick,
  ensureAlarmIfPending,
  ALARM_NAME as JOBS_ALARM_NAME,
} from '#src/background/jobTracker';
import { messageHandlers } from '#src/background/messageHandlers';
import { createMessageListener } from '#src/background/messageRouter';
import { toggleOverlayInTab } from '#src/background/overlayToggle';
import { requestOrigins, syncOverlayRegistration } from '#src/background/permissions';
import {
  connectionChanged,
  refreshCompatOnLaunch,
  ensureFreshCompat,
  ensureCompatAlarm,
  repingAfterConnectionChange,
  COMPAT_ALARM_NAME,
} from '#src/background/serverCompatSync';
import { isConfigured, readConnection } from '#src/shared/connection';
import { formatOriginPattern } from '#src/shared/originPattern';

async function createContextMenus(): Promise<void> {
  await browser.contextMenus.removeAll();
  browser.contextMenus.create({
    id: 'open-overlay-panel',
    title: 'Open gdluxx',
    contexts: ['page'],
  });
  browser.contextMenus.create({
    id: 'send-image-to-gdluxx',
    title: 'gdluxx: send image',
    contexts: ['image'],
  });
  browser.contextMenus.create({
    id: 'send-link-to-gdluxx',
    title: 'gdluxx: send URL',
    contexts: ['link'],
  });
}

export default defineBackground((): void => {
  browser.runtime.onInstalled.addListener(async () => {
    if (!import.meta.env.FIREFOX) await createContextMenus();
    await syncOverlayRegistration();
    await ensureAlarmIfPending();
    await ensureCompatAlarm();
    await refreshCompatOnLaunch();
  });

  browser.runtime.onStartup.addListener(async () => {
    await ensureAlarmIfPending();
    await ensureCompatAlarm();
    await refreshCompatOnLaunch();
  });

  browser.permissions.onAdded.addListener(async (perms) => {
    if (!perms.origins?.length) return;
    await syncOverlayRegistration();
  });

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !connectionChanged(changes)) return;
    void repingAfterConnectionChange();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === JOBS_ALARM_NAME) void handleJobsAlarm();
    if (alarm.name === COMPAT_ALARM_NAME) void ensureFreshCompat();
  });

  browser.notifications.onClicked.addListener((id) => {
    void handleNotificationClick(id);
  });

  // Firefox drops the menus every time this page unloads, Chrome keeps them
  if (import.meta.env.FIREFOX) void createContextMenus();

  browser.runtime.onMessage.addListener(createMessageListener(messageHandlers));

  async function sendUrlToGdluxx(url: string, urlType: 'image' | 'link'): Promise<void> {
    try {
      const connection = await readConnection();

      if (!isConfigured(connection)) {
        browser.notifications.create({
          type: 'basic',
          iconUrl: 'icon/48.png',
          title: 'gdluxx Extension',
          message: 'Configure gdluxx URL and API Key in extension settings.',
        });
        return;
      }

      const cleanedUrl = url.replace(/\/+$/, '');

      const sendResult = await proxyCommand(connection.serverUrl, connection.apiKey, [cleanedUrl]);

      if (sendResult.success) {
        try {
          await recordPendingBatch(
            sendResult.data?.results ?? [],
            url,
            undefined,
            [cleanedUrl],
            true,
          );
        } catch (error) {
          console.error('gdluxx: failed to record pending batch', error);
        }
        browser.notifications.create({
          type: 'basic',
          iconUrl: 'icon/48.png',
          title: 'gdluxx Extension',
          message:
            sendResult.message ??
            `${urlType === 'image' ? 'Image URL' : 'URL'} sent successfully to gdluxx!`,
        });
      } else {
        browser.notifications.create({
          type: 'basic',
          iconUrl: 'icon/48.png',
          title: 'gdluxx Extension',
          message:
            sendResult.error ??
            `Failed to send ${urlType === 'image' ? 'image URL' : 'URL'} to gdluxx.`,
        });
      }
    } catch (error) {
      const errorMessage: string =
        error instanceof Error ? error.message : 'Unknown error occurred';
      browser.notifications.create({
        type: 'basic',
        iconUrl: 'icon/48.png',
        title: 'gdluxx Extension',
        message: `Network error: ${errorMessage}`,
      });
    }
  }

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId === 'open-overlay-panel') {
      if (!tab?.id || !tab.url) {
        return;
      }

      const originPattern = formatOriginPattern(tab.url);
      if (!originPattern) {
        browser.notifications.create({
          type: 'basic',
          iconUrl: 'icon/48.png',
          title: 'gdluxx Extension',
          message: 'Unable to determine origin for this page.',
        });
        return;
      }

      const granted = await requestOrigins([originPattern]);
      if (!granted) {
        browser.notifications.create({
          type: 'basic',
          iconUrl: 'icon/48.png',
          title: 'gdluxx Extension',
          message: 'Permission denied. Overlay remains disabled for this site.',
        });
        return;
      }

      await syncOverlayRegistration();
      await toggleOverlayInTab(tab.id);
      return;
    }

    if (info.menuItemId === 'send-image-to-gdluxx' && info.srcUrl) {
      await sendUrlToGdluxx(info.srcUrl, 'image');
      return;
    }

    if (info.menuItemId === 'send-link-to-gdluxx' && info.linkUrl) {
      if (!tab?.url) {
        browser.notifications.create({
          type: 'basic',
          iconUrl: 'icon/48.png',
          title: 'gdluxx Extension',
          message: 'Unable to resolve the link because the page URL is unavailable.',
        });
        return;
      }

      try {
        const urlObject = new URL(info.linkUrl, tab.url);

        if (urlObject.protocol !== 'http:' && urlObject.protocol !== 'https:') {
          browser.notifications.create({
            type: 'basic',
            iconUrl: 'icon/48.png',
            title: 'gdluxx Extension',
            message: 'Only HTTP/HTTPS URLs can be sent to gdluxx.',
          });
          return;
        }

        await sendUrlToGdluxx(urlObject.href, 'link');
      } catch {
        browser.notifications.create({
          type: 'basic',
          iconUrl: 'icon/48.png',
          title: 'gdluxx Extension',
          message: 'Invalid URL format.',
        });
      }
    }
  });
});
