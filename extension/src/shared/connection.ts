/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { readValues, setValues } from '#utils/storage';

export const SERVER_URL_KEY = 'gdluxx_server_url';
export const API_KEY_KEY = 'gdluxx_api_key';

export interface Connection {
  serverUrl: string;
  apiKey: string;
}

export type ConnectionField = 'serverUrl' | 'apiKey';

export type ConnectionInputResult =
  { ok: true; connection: Connection } | { ok: false; field: ConnectionField; error: string };

export async function readConnection(): Promise<Connection> {
  const stored = await readValues([SERVER_URL_KEY, API_KEY_KEY]);
  const serverUrl = stored[SERVER_URL_KEY];
  const apiKey = stored[API_KEY_KEY];
  return {
    serverUrl: typeof serverUrl === 'string' ? serverUrl.trim() : '',
    apiKey: typeof apiKey === 'string' ? apiKey.trim() : '',
  };
}

export async function saveConnection({ serverUrl, apiKey }: Connection): Promise<void> {
  await setValues({ [SERVER_URL_KEY]: serverUrl.trim(), [API_KEY_KEY]: apiKey.trim() });
}

export function isConfigured({ serverUrl, apiKey }: Connection): boolean {
  return serverUrl !== '' && apiKey !== '';
}

export function validateServerUrl(url: string): { valid: boolean; error?: string } {
  if (!url || url.trim() === '') {
    return { valid: false, error: 'Server URL is required' };
  }

  try {
    const parsed = new URL(url.trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { valid: false, error: 'Only HTTP and HTTPS URLs are supported' };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: 'Invalid URL format' };
  }
}

/** A blank `keyInput` means "keep using the saved key". */
export async function resolveConnectionInput(
  urlInput: string,
  keyInput: string,
): Promise<ConnectionInputResult> {
  const validation = validateServerUrl(urlInput);
  if (!validation.valid) {
    return { ok: false, field: 'serverUrl', error: validation.error ?? 'Invalid server URL' };
  }

  const apiKey = keyInput.trim() || (await readConnection()).apiKey;
  if (!apiKey) {
    return { ok: false, field: 'apiKey', error: 'API key is required' };
  }

  return { ok: true, connection: { serverUrl: urlInput.trim(), apiKey } };
}
