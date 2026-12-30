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
import { API_LIMITS } from '$lib/server/constants';

vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const launchUrlsMock = vi.fn();
vi.mock('$lib/server/jobs/commandLauncher', () => ({
  launchUrls: (...args: unknown[]) => launchUrlsMock(...args),
  BinaryUnavailableError: class extends Error {},
}));
vi.mock('$lib/server/siteConfigManager', () => ({
  siteConfigManager: { getCliOptionsForUrl: vi.fn() },
}));

const { POST } = await import('../src/routes/api/command/start/+server');

const URL_A = 'https://example.test/a';

async function start(body: unknown): Promise<Response> {
  return POST({
    request: new Request('http://localhost/', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    locals: { user: { id: 'test-user' } },
  } as unknown as Parameters<typeof POST>[0]);
}

beforeEach(() => {
  launchUrlsMock.mockReset();
  launchUrlsMock.mockResolvedValue([{ url: URL_A, success: true, jobId: 'job-1' }]);
});

describe('POST /api/command/start', () => {
  test('passes trimmed URLs and typed options to the launcher, skipping blank lines', async () => {
    const response = await start({
      urls: [` ${URL_A} `, ''],
      args: [
        ['simulate', true],
        ['username', 'someone'],
      ],
      excludedOptions: ['no-skip'],
    });

    expect(response.status).toBe(200);
    expect(launchUrlsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        urls: [URL_A],
        args: [
          ['simulate', true],
          ['username', 'someone'],
        ],
        excludedOptions: ['no-skip'],
      }),
    );
  });

  test('accepts a batch right at the limit', async () => {
    const response = await start({ urls: Array(API_LIMITS.MAX_BATCH_URLS).fill(URL_A) });
    expect(response.status).toBe(200);
  });

  test.each([
    ['broken JSON', '{'],
    ['no body', 'null'],
    ['no URLs', { urls: [] }],
    ['only blank URLs', { urls: [' '] }],
    ['a URL that is not a string', { urls: [URL_A, null] }],
    ['a URL that is not http', { urls: [URL_A, 'ftp://example.test'] }],
    ['too many URLs', { urls: Array(API_LIMITS.MAX_BATCH_URLS + 1).fill(URL_A) }],
    ['a null option', { urls: [URL_A], args: [null] }],
    ['a string option', { urls: [URL_A], args: ['simulate'] }],
    ['an object option value', { urls: [URL_A], args: [['username', {}]] }],
    ['an unknown option', { urls: [URL_A], args: [['not-a-real-option', 'x']] }],
    ['an empty option value', { urls: [URL_A], args: [['username', '']] }],
  ])('refuses %s without starting anything', async (_name, body) => {
    const response = await start(body);

    expect(response.status).toBe(400);
    expect(launchUrlsMock).not.toHaveBeenCalled();
  });
});
