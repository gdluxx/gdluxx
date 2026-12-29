/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { getValue, setValues } from './storage';

export interface Settings {
  hotkey: string;
  hotkeyEnabled: boolean;
  sendTabHotkey: string;
  sendTabHotkeyEnabled: boolean;
  galleryHotkey: string;
  galleryHotkeyEnabled: boolean;
  showImagePreviews: boolean;
  showImageHoverPreview: 'off' | 'small' | 'medium' | 'large';
  maxBatchUrls: number;
  showSentMarks: boolean;
}

const DEFAULTS: Settings = {
  hotkey: 'Alt+L',
  hotkeyEnabled: true,
  sendTabHotkey: '',
  sendTabHotkeyEnabled: false,
  galleryHotkey: '',
  galleryHotkeyEnabled: false,
  showImagePreviews: false,
  showImageHoverPreview: 'off',
  maxBatchUrls: 200,
  showSentMarks: true,
};

const KEY_PREFIX = 'gdluxx_';
const KEYS: Record<keyof Settings, string> = {
  hotkey: `${KEY_PREFIX}hotkey`,
  hotkeyEnabled: `${KEY_PREFIX}hotkey_enabled`,
  sendTabHotkey: `${KEY_PREFIX}send_tab_hotkey`,
  sendTabHotkeyEnabled: `${KEY_PREFIX}send_tab_hotkey_enabled`,
  galleryHotkey: `${KEY_PREFIX}gallery_hotkey`,
  galleryHotkeyEnabled: `${KEY_PREFIX}gallery_hotkey_enabled`,
  showImagePreviews: `${KEY_PREFIX}show_image_previews`,
  showImageHoverPreview: `${KEY_PREFIX}show_image_hover_preview`,
  maxBatchUrls: `${KEY_PREFIX}max_batch_urls`,
  showSentMarks: `${KEY_PREFIX}show_sent_marks`,
};

export const SHOW_SENT_MARKS_KEY = KEYS.showSentMarks;

export async function loadSettings(): Promise<Settings> {
  const [
    hotkey,
    hotkeyEnabled,
    sendTabHotkey,
    sendTabHotkeyEnabled,
    galleryHotkey,
    galleryHotkeyEnabled,
    showImagePreviews,
    showImageHoverPreview,
    maxBatchUrls,
    showSentMarks,
  ] = await Promise.all([
    getValue(KEYS.hotkey, DEFAULTS.hotkey),
    getValue(KEYS.hotkeyEnabled, DEFAULTS.hotkeyEnabled),
    getValue(KEYS.sendTabHotkey, DEFAULTS.sendTabHotkey),
    getValue(KEYS.sendTabHotkeyEnabled, DEFAULTS.sendTabHotkeyEnabled),
    getValue(KEYS.galleryHotkey, DEFAULTS.galleryHotkey),
    getValue(KEYS.galleryHotkeyEnabled, DEFAULTS.galleryHotkeyEnabled),
    getValue(KEYS.showImagePreviews, DEFAULTS.showImagePreviews),
    getValue(KEYS.showImageHoverPreview, DEFAULTS.showImageHoverPreview),
    getValue(KEYS.maxBatchUrls, DEFAULTS.maxBatchUrls),
    getValue(KEYS.showSentMarks, DEFAULTS.showSentMarks),
  ]);

  return {
    hotkey,
    hotkeyEnabled,
    sendTabHotkey,
    sendTabHotkeyEnabled,
    galleryHotkey,
    galleryHotkeyEnabled,
    showImagePreviews,
    showImageHoverPreview,
    maxBatchUrls,
    showSentMarks,
  };
}

export async function saveSettings(settings: Partial<Settings>): Promise<void> {
  const items = Object.fromEntries(
    (Object.keys(KEYS) as Array<keyof Settings>)
      .filter((key) => settings[key] !== undefined)
      .map((key) => [KEYS[key], settings[key]]),
  );
  if (Object.keys(items).length > 0) await setValues(items);
}
