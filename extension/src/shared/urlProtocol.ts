/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

export const HTTP_ONLY_MESSAGE = 'Only HTTP/HTTPS URLs can be sent to gdluxx.';

const HTTP_PROTOCOLS = ['http:', 'https:'];
const PREVIEW_PROTOCOLS = [...HTTP_PROTOCOLS, 'data:', 'blob:'];

function hasProtocol(url: string, allowed: string[]): boolean {
  try {
    return allowed.includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function isHttpUrl(url: string): boolean {
  return hasProtocol(url, HTTP_PROTOCOLS);
}

export function isPreviewUrl(url: string): boolean {
  return hasProtocol(url, PREVIEW_PROTOCOLS);
}
