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
import { proxyCommand, type BatchUrlResult } from '#src/background/apiProxy';
import { API_KEY_KEY, SERVER_URL_KEY } from '#src/shared/connection';
import { sendUrls } from '#utils/gdluxxApi';
import { connectBackground } from './support/background';
import { getMockBrowser, resetMockBrowser } from './support/mockBrowser';

const A = 'https://example.com/a';
const B = 'https://example.com/b';
const fetchMock = vi.fn();

function respondWith(data?: { overallSuccess: boolean; results?: BatchUrlResult[] }) {
  fetchMock.mockImplementation(async () => Response.json({ success: true, data }));
}

const ok = (url: string): BatchUrlResult => ({ url, success: true, jobId: `job-${url}` });
const bad = (url: string, error: string): BatchUrlResult => ({ url, success: false, error });
const send = (urls: string[]) => proxyCommand('https://gdluxx.example', 'key', urls);

beforeEach(async () => {
  await resetMockBrowser();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe('proxyCommand', () => {
  test('nothing accepted is a failure with the first error', async () => {
    respondWith({ overallSuccess: false, results: [bad(A, 'no slots'), bad(B, 'other')] });
    expect(await send([A, B])).toMatchObject({ success: false, error: 'no slots' });
  });

  test('an empty results list is a failure too', async () => {
    respondWith({ overallSuccess: true, results: [] });
    expect((await send([A])).success).toBe(false);
  });

  test('some accepted gives both counts', async () => {
    respondWith({ overallSuccess: false, results: [ok(A), bad(B, 'nope')] });
    const result = await send([A, B]);
    expect(result).toMatchObject({ success: true, data: { overallSuccess: false } });
    expect(result.message).toBe('Sent 1 of 2 URLs to gdluxx, 1 failed');
  });

  test('everything accepted', async () => {
    respondWith({ overallSuccess: true, results: [ok(A), ok(B)] });
    expect((await send([A, B])).message).toBe('Successfully sent 2 URLs to gdluxx');
  });

  test('a direct link batch counts every URL in it', async () => {
    respondWith({ overallSuccess: false, results: [ok('directlink batch'), bad(B, 'nope')] });
    const result = await send(['https://example.com/1.jpg', 'https://example.com/2.jpg', B]);
    expect(result.message).toBe('Sent 2 of 3 URLs to gdluxx, 1 failed');
  });

  test.each([undefined, { overallSuccess: true }])(
    'an older server without results still counts as sent: %j',
    async (data) => {
      respondWith(data);
      const result = await send([A, B]);
      expect(result.message).toBe('Successfully sent 2 URLs to gdluxx');
      expect(result.data?.results.every((entry) => entry.success)).toBe(true);
    },
  );

  test.each(['data:image/png;base64,AAAA', 'blob:https://example.com/1', 'javascript:alert(1)'])(
    'never sends %s',
    async (url) => {
      expect((await send([url])).success).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('sendUrls', () => {
  beforeEach(async () => {
    await getMockBrowser().storage.local.set({
      [SERVER_URL_KEY]: 'https://gdluxx.example',
      [API_KEY_KEY]: 'key',
    });
    connectBackground();
  });

  test('an older server without results is not reported as rejected', async () => {
    respondWith();
    const result = await sendUrls([A, B]);
    expect(result).toMatchObject({ success: true, data: { overallSuccess: true } });
  });

  test('preview-only images are left out of the request but still reported', async () => {
    respondWith({ overallSuccess: true, results: [ok(A)] });
    const inline = 'data:image/png;base64,AAAA';
    const result = await sendUrls([inline, A]);

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).urls).toEqual([A]);
    expect(result.message).toMatch(/1 skipped/);
    expect(result.data?.results.map(({ url, success }) => [url, success])).toEqual([
      [A, true],
      [inline, false],
    ]);
  });
});
