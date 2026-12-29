/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  contentSender,
  extensionSender,
  getMockBrowser,
  resetMockBrowser,
  type MockSender,
} from './support/mockBrowser';
import { messageHandlers } from '#src/background/messageHandlers';
import { createMessageListener } from '#src/background/messageRouter';

const SERVER = 'https://gdluxx.example';
const PAGE = 'https://gallery.example/album';
const fetchMock = vi.fn();
const listener = createMessageListener(messageHandlers);

type Response = { success: boolean; error?: string; message?: string; data?: unknown };

function send(message: unknown, sender: MockSender): Promise<Response> {
  return new Promise((resolve, reject) => {
    const handled = listener(message, sender, (response) => resolve(response as Response));
    if (!handled) reject(new Error('message was not handled'));
  });
}

function saveCredentials(serverUrl = SERVER, apiKey = 'saved-key'): Promise<void> {
  return getMockBrowser().storage.local.set({
    gdluxx_server_url: serverUrl,
    gdluxx_api_key: apiKey,
  });
}

function respondWith(data: unknown): void {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data })));
}

function lastRequest(): { url: string; auth: string; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.lastCall as [string, RequestInit];
  return {
    url,
    auth: (init.headers as Record<string, string>).Authorization,
    body: JSON.parse((init.body as string | undefined) ?? '{}'),
  };
}

beforeEach(async () => {
  await resetMockBrowser();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('sender rules', () => {
  test('ignores unknown actions and malformed messages', () => {
    const respond = vi.fn();
    for (const message of [null, 'ping', {}, { action: 'nope' }, { action: 'toString' }]) {
      expect(listener(message, contentSender(PAGE), respond)).toBeUndefined();
    }
    expect(respond).not.toHaveBeenCalled();
  });

  test('rejects another extension', async () => {
    const res = await send({ action: 'getConnectionStatus' }, { ...contentSender(PAGE), id: 'x' });
    expect(res.success).toBe(false);
  });

  test.each([
    { action: 'ping', serverUrl: 'https://evil.example', apiKey: 'k' },
    { action: 'openOverlay', tabId: 1 },
    { action: 'syncOverlayRegistration' },
  ])('$action is refused from a content script', async (message) => {
    const res = await send(message, contentSender(PAGE));
    expect(res.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('an options page opened in a tab may test unsaved credentials', async () => {
    respondWith({ message: 'ok' });
    const res = await send(
      { action: 'ping', serverUrl: SERVER, apiKey: 'typed-key' },
      extensionSender('/options.html', { tab: { id: 4 } }),
    );
    expect(res.success).toBe(true);
    expect(lastRequest().auth).toBe('Bearer typed-key');
  });
});

describe('responses', () => {
  test('a rejected handler still responds', async () => {
    getMockBrowser().notifications.create.mockRejectedValue(new Error('blocked'));
    const res = await send(
      { action: 'showNotification', title: 't', message: 'm' },
      contentSender(PAGE),
    );
    expect(res).toMatchObject({ success: false, error: 'blocked', message: 'blocked' });
  });

  test.each([
    { action: 'showNotification', title: 1, message: 'm' },
    { action: 'sendUrl' },
    { action: 'sendCommand', urls: 'https://a.example' },
    { action: 'sendCommand', urls: [1] },
    { action: 'saveExtraction', bundle: null },
    { action: 'deleteCookies', domain: 5 },
  ])('invalid payload is refused: %j', async (message) => {
    await saveCredentials();
    const res = await send(message, contentSender(PAGE));
    expect(res).toMatchObject({ success: false, error: 'Invalid request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('credentials', () => {
  test('requests use the stored pair and ignore one supplied in the message', async () => {
    await saveCredentials();
    respondWith({ overallSuccess: true, results: [] });
    await send(
      {
        action: 'sendCommand',
        urls: [PAGE],
        serverUrl: 'https://evil.example',
        apiKey: 'evil',
      },
      contentSender(PAGE),
    );
    expect(lastRequest().url).toBe(`${SERVER}/api/extension/external`);
    expect(lastRequest().auth).toBe('Bearer saved-key');
  });

  test('status reveals only whether a connection exists', async () => {
    const status = () => send({ action: 'getConnectionStatus' }, contentSender(PAGE));
    expect(await status()).toEqual({ success: true, data: { configured: false } });
    await saveCredentials();
    expect(await status()).toEqual({ success: true, data: { configured: true } });
  });

  test('an unconfigured request fails without reaching the network', async () => {
    const res = await send({ action: 'sendUrl', tabUrl: PAGE }, contentSender(PAGE));
    expect(res.success).toBe(false);
    expect(res.message).toMatch(/not configured/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('the batch limit is stored only when the tested pair is the saved pair', async () => {
    await saveCredentials();
    respondWith({ maxBatchUrls: 50 });
    const ping = (apiKey: string) =>
      send({ action: 'ping', serverUrl: SERVER, apiKey }, extensionSender('/options.html'));

    await ping('other-key');
    expect(getMockBrowser().storage.local.dump().gdluxx_max_batch_urls).toBeUndefined();
    await ping('saved-key');
    expect(getMockBrowser().storage.local.dump().gdluxx_max_batch_urls).toBe(50);
  });
});

describe('cookie sync', () => {
  const cookie = (name: string, extra = {}) => ({
    name,
    value: 'v',
    domain: 'gallery.example',
    path: '/',
    secure: true,
    httpOnly: true,
    ...extra,
  });

  beforeEach(async () => {
    await saveCredentials();
    getMockBrowser().permissions.contains.mockResolvedValue(true);
    respondWith({ hasBackup: true, domains: [], domainCount: 0, cookieCount: 0 });
  });

  test('scope comes from the sending tab, not the message', async () => {
    getMockBrowser().cookies.getAll.mockResolvedValue([cookie('sid')]);
    const res = await send(
      { action: 'syncCookies', domain: 'bank.example', originPattern: 'https://bank.example/*' },
      contentSender(PAGE),
    );
    expect(res.success).toBe(true);
    expect(lastRequest().body.domain).toBe('gallery.example');
    expect(getMockBrowser().cookies.getAll.mock.calls).toEqual([
      [{ url: 'https://gallery.example/' }],
      [{ domain: 'gallery.example' }],
    ]);
  });

  test.each(['file:///tmp/a.html', 'ftp://files.example/a', 'about:blank'])(
    'refuses %s',
    async (url) => {
      const res = await send({ action: 'syncCookies' }, contentSender(url));
      expect(res.success).toBe(false);
      expect(getMockBrowser().cookies.getAll).not.toHaveBeenCalled();
    },
  );

  test('refuses a sender without a tab', async () => {
    const res = await send({ action: 'syncCookies' }, extensionSender('/popup.html'));
    expect(res.success).toBe(false);
  });

  test('sends 200 cookies but reports 201 without sending any', async () => {
    const cookies = Array.from({ length: 201 }, (_, i) => cookie(`c${i}`));
    getMockBrowser().cookies.getAll.mockResolvedValue(cookies);
    const res = await send({ action: 'syncCookies' }, contentSender(PAGE));
    expect(res.error).toMatch(/201 cookies.*at most 200/);
    expect(fetchMock).not.toHaveBeenCalled();

    getMockBrowser().cookies.getAll.mockResolvedValue(cookies.slice(1));
    expect((await send({ action: 'syncCookies' }, contentSender(PAGE))).success).toBe(true);
  });

  test('drops unusable expiry values but keeps the cookies', async () => {
    getMockBrowser().cookies.getAll.mockResolvedValue([
      cookie('good', { expirationDate: 1900000000.5 }),
      cookie('negative', { expirationDate: -1 }),
      cookie('infinite', { expirationDate: Infinity }),
    ]);
    await send({ action: 'syncCookies' }, contentSender(PAGE));
    const sent = lastRequest().body.cookies as Array<{ name: string; expirationDate?: number }>;
    expect(sent.map(({ name, expirationDate }) => [name, expirationDate])).toEqual([
      ['good', 1900000000.5],
      ['negative', undefined],
      ['infinite', undefined],
    ]);
  });
});
