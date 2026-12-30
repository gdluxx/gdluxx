/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import { CLIENT_LOG_LIMITS } from '../src/lib/logging';

vi.mock('$app/environment', () => ({ dev: false, building: false, browser: false }));

const logger = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock('$lib/server/logger', () => ({ serverLogger: logger }));

const { POST } = await import('../src/routes/api/logging/client/+server');

const ENTRY = { timestamp: '2026-12-29T00:00:00.000Z', level: 'ERROR', message: 'oops', args: [] };

function send(body: string): Promise<Response> {
  const request = new Request('http://localhost/api/logging/client', { method: 'POST', body });
  const event = { request, locals: { user: { id: 'user-1' } } };
  return Promise.resolve(POST(event as unknown as Parameters<typeof POST>[0]));
}

beforeEach(() => vi.clearAllMocks());

describe('POST /api/logging/client', () => {
  test('logs entries at their own level', async () => {
    const response = await send(JSON.stringify({ logs: [ENTRY, { ...ENTRY, level: 'debug' }] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, processed: 2 });
    expect(logger.error).toHaveBeenCalledWith(
      '[CLIENT] oops',
      expect.objectContaining({ clientTimestamp: ENTRY.timestamp }),
    );
    expect(logger.debug).toHaveBeenCalledOnce();
  });

  test.each([
    ['broken JSON', '{'],
    ['no logs', '{}'],
    ['a null entry', JSON.stringify({ logs: [null] })],
    ['a numeric level', JSON.stringify({ logs: [{ ...ENTRY, level: 5 }] })],
    ['an unknown level', JSON.stringify({ logs: [{ ...ENTRY, level: 'fatal' }] })],
    [
      'a huge message',
      JSON.stringify({
        logs: [{ ...ENTRY, message: 'x'.repeat(CLIENT_LOG_LIMITS.MESSAGE_LENGTH + 1) }],
      }),
    ],
    [
      'too many entries',
      JSON.stringify({ logs: Array(CLIENT_LOG_LIMITS.ENTRIES + 1).fill(ENTRY) }),
    ],
  ])('rejects %s without logging any entry', async (_name, body) => {
    const response = await send(body);
    expect(response.status).toBe(400);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('too many bad entries gives one short error', async () => {
    const response = await send(JSON.stringify({ logs: Array(5000).fill(1) }));
    expect((await response.json()).error.length).toBeLessThan(200);
  });
});
