/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { toastStore } from '#stores/toast';
import { saveSettings } from '#utils/persistence';
import type { Settings } from '#utils/settings';
import type { AppStore } from '#stores/app.svelte';

export function createSettingsViewModel(appStore: AppStore, settings: Settings) {
  async function setTheme(value: string) {
    try {
      await appStore.applyTheme(value);
    } catch (error) {
      console.error('Failed to persist theme preference', error);
    }
  }

  async function toggleDisplayMode() {
    const next = !appStore.isFullscreen;
    try {
      await appStore.applyDisplayMode(next ? 'fullscreen' : 'modal');
    } catch (error) {
      console.error('Failed to persist display mode preference', error);
    }
  }

  async function setImagePreviews(next: boolean, target?: HTMLInputElement) {
    const previous = settings.showImagePreviews;
    settings.showImagePreviews = next;
    try {
      await saveSettings({ showImagePreviews: next });
    } catch (error) {
      console.error('Failed to update image preview preference', error);
      settings.showImagePreviews = previous;
      if (target) target.checked = previous;
      toastStore.error('Could not update image preview preference.');
    }
  }

  async function setHoverPreview(
    next: 'off' | 'small' | 'medium' | 'large',
    target?: HTMLSelectElement,
  ) {
    const previous = settings.showImageHoverPreview;
    settings.showImageHoverPreview = next;
    try {
      await saveSettings({ showImageHoverPreview: next });
    } catch (error) {
      console.error('Failed to update hover preview preference', error);
      settings.showImageHoverPreview = previous;
      if (target) target.value = previous;
      toastStore.error('Could not update hover preview preference.');
    }
  }

  async function setShowSentMarks(next: boolean, target?: HTMLInputElement) {
    const previous = settings.showSentMarks;
    settings.showSentMarks = next;
    try {
      await saveSettings({ showSentMarks: next });
    } catch (error) {
      console.error('Failed to update sent-marks display preference', error);
      settings.showSentMarks = previous;
      if (target) target.checked = previous;
      toastStore.error('Could not update sent-marks display preference.');
    }
  }

  async function toggleHotkey(next: boolean, target?: HTMLInputElement) {
    const previous = settings.hotkeyEnabled;
    settings.hotkeyEnabled = next;
    try {
      await saveSettings({ hotkeyEnabled: next });
    } catch (error) {
      console.error('Failed to save hotkeyEnabled', error);
      settings.hotkeyEnabled = previous;
      if (target) target.checked = previous;
    }
  }

  async function setHotkey(newHotkey: string) {
    const previous = settings.hotkey;
    settings.hotkey = newHotkey;
    try {
      await saveSettings({ hotkey: newHotkey });
    } catch (error) {
      console.error('Failed to save hotkey', error);
      settings.hotkey = previous;
    }
  }

  async function toggleSendTabHotkey(next: boolean, target?: HTMLInputElement) {
    const previous = settings.sendTabHotkeyEnabled;
    settings.sendTabHotkeyEnabled = next;
    try {
      await saveSettings({ sendTabHotkeyEnabled: next });
    } catch (error) {
      console.error('Failed to save sendTabHotkeyEnabled', error);
      settings.sendTabHotkeyEnabled = previous;
      if (target) target.checked = previous;
    }
  }

  async function setSendTabHotkey(newHotkey: string) {
    const previous = settings.sendTabHotkey;
    settings.sendTabHotkey = newHotkey;
    try {
      await saveSettings({ sendTabHotkey: newHotkey });
    } catch (error) {
      console.error('Failed to save sendTabHotkey', error);
      settings.sendTabHotkey = previous;
    }
  }

  async function toggleGalleryHotkey(next: boolean, target?: HTMLInputElement) {
    const previous = settings.galleryHotkeyEnabled;
    settings.galleryHotkeyEnabled = next;
    try {
      await saveSettings({ galleryHotkeyEnabled: next });
    } catch (error) {
      console.error('Failed to save galleryHotkeyEnabled', error);
      settings.galleryHotkeyEnabled = previous;
      if (target) target.checked = previous;
    }
  }

  async function setGalleryHotkey(newHotkey: string) {
    const previous = settings.galleryHotkey;
    settings.galleryHotkey = newHotkey;
    try {
      await saveSettings({ galleryHotkey: newHotkey });
    } catch (error) {
      console.error('Failed to save galleryHotkey', error);
      settings.galleryHotkey = previous;
    }
  }

  return {
    setTheme,
    toggleDisplayMode,
    setImagePreviews,
    setHoverPreview,
    setShowSentMarks,
    toggleHotkey,
    setHotkey,
    toggleSendTabHotkey,
    setSendTabHotkey,
    toggleGalleryHotkey,
    setGalleryHotkey,
  } as const;
}

export type SettingsViewModel = ReturnType<typeof createSettingsViewModel>;
