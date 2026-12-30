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

const { db } = await vi.hoisted(async () => {
  const { default: Database } = await import('better-sqlite3');
  const { readFileSync } = await import('node:fs');
  const database = new Database(':memory:');
  database.exec(readFileSync(new URL('../src/lib/server/schema.sql', import.meta.url), 'utf8'));
  return { db: database };
});

vi.mock('$lib/server/database', () => ({ openDatabase: () => db, getSharedDatabase: () => db }));
vi.mock('$app/environment', () => ({ dev: false, building: false, browser: false }));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const createApiKey = vi.fn();
const findApiKeyByName = vi.fn();
const deleteApiKey = vi.fn();
vi.mock('$lib/server/apikey', async () => ({
  ...(await import('../src/lib/apikey/validation-schemas')),
  ...(await import('../src/lib/apikey/apiKeyValidation')),
  createApiKey: (...args: unknown[]) => createApiKey(...args),
  findApiKeyByName: (...args: unknown[]) => findApiKeyByName(...args),
  listApiKeys: vi.fn(),
}));
vi.mock('$lib/server/apikey/apiKeyManager', () => ({
  deleteApiKey: (...args: unknown[]) => deleteApiKey(...args),
}));

const { ClientError } = await import('$lib/server/clientError');
const { handleApiError } = await import('$lib/server/api-utils');
const siteRules = await import('../src/routes/api/site-configs/+server');
const siteRule = await import('../src/routes/api/site-configs/[configId]/+server');
const job = await import('../src/routes/api/command/job/[jobId]/+server');
const apiKeys = await import('../src/routes/api/settings/apikey/+server');
const apiKey = await import('../src/routes/api/settings/apikey/[keyId]/+server');

type Handler = (event: never) => Response | Promise<Response>;

async function call(
  handler: Handler,
  { body, params = {} }: { body?: unknown; params?: Record<string, string> } = {},
): Promise<{ status: number; error?: string }> {
  const request = new Request('http://localhost/', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body ?? {}),
  });
  const response = await handler({ request, params, locals: { user: { id: 'u' } } } as never);
  return { status: response.status, error: (await response.json()).error };
}

function rule(site_pattern: string) {
  return { site_pattern, display_name: 'Rule', cli_options: [], enabled: true };
}

beforeEach(() => {
  vi.clearAllMocks();
  findApiKeyByName.mockResolvedValue(null);
  db.exec('DELETE FROM site_configs');
});

describe('handleApiError', () => {
  test('only client errors get their own status and message', async () => {
    const known = handleApiError(new ClientError('Nope', 409));
    expect(known.status).toBe(409);
    expect((await known.json()).error).toBe('Nope');

    const unknown = handleApiError(new Error('/secret/path'));
    expect(unknown.status).toBe(500);
    expect((await unknown.json()).error).toBe('An unexpected error occurred.');
  });
});

describe('site rules', () => {
  test.each(['{oops', '[]', 'null'])('body %s is a 400', async (body) => {
    expect((await call(siteRules.POST as Handler, { body })).status).toBe(400);
  });

  test('bad fields and ids are a 400, missing rules are a 404', async () => {
    const bad = await call(siteRules.POST as Handler, { body: { ...rule('a.test'), enabled: 3 } });
    expect(bad).toEqual({ status: 400, error: 'enabled is invalid' });

    for (const handler of [siteRule.GET, siteRule.DELETE] as Handler[]) {
      expect((await call(handler, { params: { configId: 'abc' } })).status).toBe(400);
      expect((await call(handler, { params: { configId: '999' } })).status).toBe(404);
    }
  });

  test('a pattern that is already taken is a 409 for new and edited rules', async () => {
    expect((await call(siteRules.POST as Handler, { body: rule('a.test') })).status).toBe(200);
    expect((await call(siteRules.POST as Handler, { body: rule('b.test') })).status).toBe(200);

    const taken = { status: 409, error: 'Site pattern already exists' };
    expect(await call(siteRules.POST as Handler, { body: rule('a.test') })).toEqual(taken);

    const id = db
      .prepare("SELECT id FROM site_configs WHERE site_pattern = 'b.test'")
      .pluck()
      .get();
    expect(
      await call(siteRule.PUT as Handler, {
        body: { site_pattern: 'a.test' },
        params: { configId: String(id) },
      }),
    ).toEqual(taken);
  });
});

test('missing jobs are a 404 and bad job ids are a 400', async () => {
  for (const handler of [job.GET, job.DELETE] as Handler[]) {
    expect(await call(handler, { params: { jobId: 'gone' } })).toEqual({
      status: 404,
      error: 'Job not found',
    });
    expect((await call(handler, { params: { jobId: 'x'.repeat(65) } })).status).toBe(400);
  }
});

describe('API keys', () => {
  test.each([
    ['broken JSON', '{oops'],
    ['a missing name', {}],
    ['a name that is a number', { name: 5 }],
    ['a name with spaces', { name: 'a b' }],
    ['a date in the past', { name: 'key', expiresAt: '2020-01-01T00:00:00Z' }],
  ])('%s is a 400', async (_name, body) => {
    expect((await call(apiKeys.POST as Handler, { body })).status).toBe(400);
    expect(createApiKey).not.toHaveBeenCalled();
  });

  test('a name that is taken is a 409', async () => {
    findApiKeyByName.mockResolvedValue({ id: 'k' });
    expect((await call(apiKeys.POST as Handler, { body: { name: 'key' } })).status).toBe(409);
  });

  test('server trouble is still a plain 500', async () => {
    createApiKey.mockRejectedValue(new Error('secret'));
    expect(await call(apiKeys.POST as Handler, { body: { name: 'key' } })).toEqual({
      status: 500,
      error: 'An unexpected error occurred.',
    });
  });

  test('deleting a key that is not there is a 404', async () => {
    deleteApiKey.mockRejectedValue(new ClientError('API key not found', 404));
    expect((await call(apiKey.DELETE as Handler, { params: { keyId: 'k' } })).status).toBe(404);
  });
});
