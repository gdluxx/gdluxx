/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { mount, unmount } from 'svelte';
import OverlayApp from '#app/OverlayApp.svelte';
import GalleryApp from '#views/gallerized/GalleryApp.svelte';
import { ensureShadowHost, injectCssIntoShadow, removeShadowHost } from '#src/content/overlayHost';
import { createTeardown } from '#src/content/teardown';
import { matchesHotkey, resolveActiveElement, shouldIgnoreForTyping } from '#utils/hotkeys';
import { getSettings, warmSettings, attachSettingsListener } from '#src/shared/settings';
import { fetchConnectionStatus, requestCompatRefresh } from '#utils/messaging';
import { reset as resetAccumulator } from '#utils/scrollAccumulator';
import { buildCurrentTabSendPayload } from '#utils/sendCurrentTab';
import { MAX_FALLBACK_URLS } from '#src/shared/extractionFallback';
import tailwindCss from '#src/app.css?inline';
import galleryCss from '#views/gallerized/gallery.css?inline';
import browser from 'webextension-polyfill';

const GALLERY_HOST_ID = 'gz-gallery-host';
const GALLERY_CONTAINER_ID = 'gz-gallery-container';

function createGalleryShadowHost(): {
  host: HTMLDivElement;
  root: ShadowRoot;
  container: HTMLDivElement;
} {
  const host = document.createElement('div');
  host.id = GALLERY_HOST_ID;
  host.style.cssText =
    'position:fixed;inset:0;width:100%;height:100%;z-index:2147483645;pointer-events:none';

  const root = host.attachShadow({ mode: 'closed' });
  const container = document.createElement('div');
  container.id = GALLERY_CONTAINER_ID;
  container.style.cssText = 'position:relative;width:100%;height:100%';
  root.append(container);
  document.body.append(host);

  return { host, root, container };
}

function injectStyles(root: ShadowRoot): void {
  injectCssIntoShadow(root, tailwindCss, 'gdluxx-tailwind-daisyui');
}

export default defineContentScript({
  matches: [],
  runAt: 'document_idle',
  registration: 'runtime',
  main: async (ctx) => {
    const teardown = createTeardown();
    ctx.onInvalidated(() => teardown.run());

    let overlayInstance: ReturnType<typeof mount> | null = null;
    let overlayRoot: ShadowRoot | null = null;
    let galleryInstance: ReturnType<typeof mount> | null = null;
    let galleryRoot: ShadowRoot | null = null;
    let galleryToggle: (() => void) | null = null;
    let galleryReinit: ((url: string) => void) | null = null;

    const mountGallery = (): void => {
      if (galleryInstance) return;
      const { host, root, container } = createGalleryShadowHost();
      galleryRoot = root;
      teardown.add(() => {
        galleryRoot = null;
        galleryToggle = null;
        galleryReinit = null;
        host.remove();
        resetAccumulator();
      });
      injectCssIntoShadow(root, galleryCss, 'gz-gallery-styles');
      galleryInstance = mount(GalleryApp, {
        target: container,
        props: {
          shadowRoot: root,
          onRegisterToggle: (toggle: () => void) => {
            galleryToggle = toggle;
          },
          onRegisterReinit: (reinit: (url: string) => void) => {
            galleryReinit = reinit;
          },
        },
      });
      teardown.add(() => {
        if (galleryInstance) void unmount(galleryInstance);
        galleryInstance = null;
      });
    };

    const closeOverlay = (): void => {
      if (!overlayInstance) return;
      const instance = overlayInstance;
      overlayInstance = null;
      overlayRoot = null;
      removeShadowHost();
      void unmount(instance);
    };
    teardown.add(closeOverlay);

    const openOverlay = async (): Promise<void> => {
      if (overlayInstance) return;
      const { container, root } = ensureShadowHost();
      overlayRoot = root;
      injectStyles(root);
      overlayInstance = mount(OverlayApp, {
        target: container,
        props: {
          onclose: closeOverlay,
          shadowContainer: container,
        },
      });

      void requestCompatRefresh('overlay-open').catch(() => {});
    };

    const toggleOverlay = (): void => {
      if (overlayInstance) closeOverlay();
      else void openOverlay();
    };

    const sendCurrentTabToGdluxx = async (): Promise<void> => {
      const settings = getSettings();
      if (!settings) return;

      if (!(await fetchConnectionStatus()).configured) {
        await browser.runtime.sendMessage({
          action: 'showNotification',
          title: 'gdluxx Extension',
          message:
            "gdluxx isn't connected yet. Click the extension icon to set up your connection.",
        });
        return;
      }

      const tabUrl = window.location.href;
      const tabTitle = document.title;

      const payload = await buildCurrentTabSendPayload(
        tabUrl,
        Math.min(settings.maxBatchUrls || 200, MAX_FALLBACK_URLS),
      );

      try {
        const response = (await browser.runtime.sendMessage({
          action: 'sendUrl',
          tabUrl: tabUrl,
          tabTitle: tabTitle,
          ...(payload.fallbackUrls.length ? { fallbackUrls: payload.fallbackUrls } : {}),
          ...(payload.fallbackSuppressedCount
            ? { fallbackSuppressedCount: payload.fallbackSuppressedCount }
            : {}),
          ...(payload.customDirectory ? { customDirectory: payload.customDirectory } : {}),
          ...(payload.siteDirectory ? { siteDirectory: payload.siteDirectory } : {}),
        })) as { success: boolean; message: string };

        if (response && response.success) {
          await browser.runtime.sendMessage({
            action: 'showNotification',
            title: 'gdluxx Extension',
            message: response.message || 'URL sent successfully to gdluxx!',
          });
        } else {
          await browser.runtime.sendMessage({
            action: 'showNotification',
            title: 'gdluxx Extension',
            message: response?.message || 'Failed to send URL to gdluxx',
          });
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        await browser.runtime.sendMessage({
          action: 'showNotification',
          title: 'gdluxx Extension',
          message: `Network error: ${errorMessage}`,
        });
      }
    };

    const isTyping = (): boolean => {
      const roots = [overlayRoot, galleryRoot].filter((root) => root !== null);
      return shouldIgnoreForTyping(resolveActiveElement(document.activeElement, roots));
    };

    // Opening the overlay focuses its filter field, so without this the same hotkey couldn't close it
    const closesOverlayWhileTyping = (event: KeyboardEvent): boolean =>
      overlayRoot?.host === document.activeElement &&
      !event.defaultPrevented &&
      (event.ctrlKey || event.altKey || event.metaKey);

    // overlay hotkey takes priority
    const handleHotkey = (event: KeyboardEvent): void => {
      if (!event.isTrusted || ctx.isInvalid) return;
      const settings = getSettings();
      if (!settings) return; // Settings not loaded yet

      // Check overlay hotkey first
      if (settings.hotkeyEnabled && settings.hotkey) {
        if (matchesHotkey(event, settings.hotkey)) {
          if (isTyping() && !closesOverlayWhileTyping(event)) return;
          event.preventDefault();
          toggleOverlay();
          return; // Important: prevent checking other hotkeys
        }
      }

      // Check send-tab hotkey second
      if (settings.sendTabHotkeyEnabled && settings.sendTabHotkey) {
        if (matchesHotkey(event, settings.sendTabHotkey)) {
          if (isTyping()) return;
          event.preventDefault();
          void sendCurrentTabToGdluxx(); // Intentionally ignore returned promise
          return;
        }
      }

      // Check gallery hotkey third
      if (settings.galleryHotkeyEnabled && settings.galleryHotkey) {
        if (matchesHotkey(event, settings.galleryHotkey)) {
          if (isTyping()) return;
          event.preventDefault();
          galleryToggle?.();
          return;
        }
      }
    };

    const handleMessage = (message: unknown): void => {
      if (typeof message !== 'object' || !message) return;
      if ('action' in message && message.action === 'toggleOverlay') {
        toggleOverlay();
      }
    };
    browser.runtime.onMessage.addListener(handleMessage);
    teardown.add(() => browser.runtime.onMessage.removeListener(handleMessage));

    await warmSettings();
    if (ctx.isInvalid) return;

    teardown.add(attachSettingsListener());
    document.addEventListener('keydown', handleHotkey);
    teardown.add(() => document.removeEventListener('keydown', handleHotkey));

    mountGallery();

    ctx.addEventListener(window, 'wxt:locationchange', (ev) => {
      galleryReinit?.(ev.newUrl.href);
    });
  },
});
