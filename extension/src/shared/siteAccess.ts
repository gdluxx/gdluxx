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
import { formatOriginPattern } from '#src/shared/originPattern';

export interface SiteAccess {
  /** The permission this page is covered by, or null if there isn't one. */
  pattern: string | null;
  coversAllPorts: boolean;
}

export function hasOriginAccess(pattern: string): Promise<boolean> {
  return browser.permissions.contains({ origins: [pattern] });
}

export function coversAllPorts(url: string, pattern: string): boolean {
  return new URL(url).port !== '' && pattern === formatOriginPattern(url, false);
}

export async function findSiteAccess(url: string): Promise<SiteAccess> {
  // The wider one goes first, since having it means the exact one matches too
  for (const pattern of [formatOriginPattern(url, false), formatOriginPattern(url)]) {
    if (pattern && (await hasOriginAccess(pattern))) {
      return { pattern, coversAllPorts: coversAllPorts(url, pattern) };
    }
  }
  return { pattern: null, coversAllPorts: false };
}
