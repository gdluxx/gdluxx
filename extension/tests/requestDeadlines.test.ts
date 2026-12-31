/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { proxyCommand, proxyCookiesGet, proxyJobsGet } from '#src/background/apiProxy';

const SERVER = 'https://gdluxx.example';
const timeout = new DOMException('signal timed out', 'TimeoutError');
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('every request has a deadline and sends get longer', async () => {
  const deadline = vi.spyOn(AbortSignal, 'timeout');
  fetchMock.mockImplementation(async () => new Response('{}'));

  await proxyJobsGet(SERVER, 'k', ['1']);
  await proxyCommand(SERVER, 'k', ['https://a.example/1']);

  const [normal, send] = deadline.mock.calls.map(([ms]) => ms);
  expect(send).toBeGreaterThan(normal);
  for (const [, init] of fetchMock.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
});

test('a send that times out says it may have been accepted', async () => {
  fetchMock.mockRejectedValue(timeout);
  const result = await proxyCommand(SERVER, 'k', ['https://a.example/1']);
  expect(result).toMatchObject({ success: false, unreachable: true });
  expect(result.error).toMatch(/may have been accepted/);
});

test('a timeout while reading the answer counts as a timeout too', async () => {
  const response = new Response('{}');
  vi.spyOn(response, 'json').mockRejectedValue(timeout);
  fetchMock.mockResolvedValue(response);
  const result = await proxyCommand(SERVER, 'k', ['https://a.example/1']);
  expect(result.error).toMatch(/may have been accepted/);
});

test('an answer that is not JSON still keeps its status', async () => {
  fetchMock.mockResolvedValue(new Response('<html>', { status: 404 }));
  expect(await proxyCookiesGet(SERVER, 'k')).toMatchObject({ success: false, status: 404 });
});
