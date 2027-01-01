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

const updateUserSettings = vi.fn();
vi.mock('$lib/server/userSettingsManager', () => ({
  userSettingsManager: { updateUserSettings, getUserSettings: vi.fn() },
}));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { POST } = await import('../src/routes/api/settings/user/+server');

function post(body: string): Promise<Response> {
  const request = new Request('http://localhost/api/settings/user', { method: 'POST', body });
  return POST({ request, locals: { user: { id: 'u1' } } } as never) as Promise<Response>;
}

describe('POST /api/settings/user', () => {
  beforeEach(() => updateUserSettings.mockClear());

  test.each(['{nope', '', '{"maxBatchUrls":0}', '{"unknown":1}'])('%j gets a 400', async (body) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    expect((await response.json()).success).toBe(false);
    expect(updateUserSettings).not.toHaveBeenCalled();
  });

  test('saves valid settings', async () => {
    expect((await post('{"maxBatchUrls":50}')).status).toBe(200);
    expect(updateUserSettings).toHaveBeenCalledWith('u1', { maxBatchUrls: 50 });
  });
});
