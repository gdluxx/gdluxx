/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

export async function toggleOverlayInTab(tabId: number): Promise<void> {
  try {
    await browser.tabs.sendMessage(tabId, { action: 'toggleOverlay' });
  } catch {
    await browser.scripting.executeScript({
      target: { tabId },
      files: ['content-scripts/overlay.js'],
    });
    await browser.tabs.sendMessage(tabId, { action: 'toggleOverlay' });
  }
}
