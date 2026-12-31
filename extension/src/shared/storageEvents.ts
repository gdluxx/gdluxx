/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import browser from 'webextension-polyfill';

type StorageListener = Parameters<typeof browser.storage.onChanged.addListener>[0];

export function listenToLocalStorage(
  listener: (changes: Parameters<StorageListener>[0]) => void,
): () => void {
  const handleChange: StorageListener = (changes, area) => {
    if (area === 'local') listener(changes);
  };
  browser.storage.onChanged.addListener(handleChange);

  return () => {
    try {
      browser.storage.onChanged.removeListener(handleChange);
    } catch {
      // Throws after an extension reload, which would leave the rest of the unmount undone
    }
  };
}
