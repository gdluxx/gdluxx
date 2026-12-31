/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { loadSettings, type Settings } from '#utils/settings';
import { listenToLocalStorage } from './storageEvents';

// Cached settings for synchronous access

let cachedSettings: Settings | null = null;

export async function warmSettings(): Promise<void> {
  try {
    cachedSettings = await loadSettings();
  } catch (error) {
    console.error('Failed to warm settings cache', error);
  }
}

export function getSettings(): Settings | null {
  return cachedSettings;
}

export function attachSettingsListener(): () => void {
  return listenToLocalStorage((changes) => {
    const settingsKeys = [
      'gdluxx_hotkey',
      'gdluxx_hotkey_enabled',
      'gdluxx_send_tab_hotkey',
      'gdluxx_send_tab_hotkey_enabled',
      'gdluxx_gallery_hotkey',
      'gdluxx_gallery_hotkey_enabled',
      'gdluxx_show_image_previews',
      'gdluxx_show_image_hover_preview',
      'gdluxx_max_batch_urls',
      'gdluxx_show_sent_marks',
    ];

    if (settingsKeys.some((key) => key in changes)) {
      void warmSettings();
    }
  });
}
