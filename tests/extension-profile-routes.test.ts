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
  database.exec('CREATE TABLE apiKey (id TEXT PRIMARY KEY)');
  database.exec(readFileSync(new URL('../src/lib/server/schema.sql', import.meta.url), 'utf8'));
  return { db: database };
});

vi.mock('$lib/server/database', () => ({
  DATABASE_PATH: ':memory:',
  openDatabase: () => db,
  getSharedDatabase: () => db,
}));
vi.mock('$app/environment', () => ({ dev: true, building: false, browser: false }));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('$lib/server/apikey', () => ({
  listApiKeys: async () => db.prepare("SELECT id FROM apiKey WHERE id <> 'not-mine'").all(),
}));

const BASE = '../src/routes/api/settings/extension-profiles/[apiKeyId]';
const managers = {
  selectors: await import('$lib/server/extensionProfileBackupManager'),
  subs: await import('$lib/server/extensionSubBackupManager'),
  extraction: await import('$lib/server/extensionExtractionBackupManager'),
};
const { MAX_PROFILES_PER_HOST, MAX_TOTAL_PROFILES } =
  await import('$lib/server/validation/extensionProfiles');

const rule = { id: 'r1', pattern: 'a', replacement: 'b', flags: 'g', enabled: true };

const kinds = [
  {
    name: 'selectors',
    collection: await import(`${BASE}/selectors/+server.ts`),
    item: await import(`${BASE}/selectors/[profileId]/+server.ts`),
    save: managers.selectors.saveProfileBackup,
    read: managers.selectors.getProfileBackup,
    fields: { startSelector: '#a', endSelector: '#b' },
  },
  {
    name: 'subs',
    collection: await import(`${BASE}/subs/+server.ts`),
    item: await import(`${BASE}/subs/[profileId]/+server.ts`),
    save: managers.subs.saveSubBackup,
    read: managers.subs.getSubBackup,
    fields: { applyToPreview: false, rules: [rule] },
  },
  {
    name: 'extraction',
    collection: await import(`${BASE}/extraction/+server.ts`),
    item: await import(`${BASE}/extraction/[profileId]/+server.ts`),
    save: managers.extraction.saveExtractionBackup,
    read: managers.extraction.getExtractionBackup,
    fields: {
      extraction: { mode: 'range', startSelector: '#a', endSelector: '#b' },
      rules: [],
      applyToPreview: false,
      autoApply: true,
    },
  },
];

function event(params: Record<string, string>, body?: unknown) {
  return {
    params,
    locals: { user: { id: 'user-1', email: 'admin@example.test' } },
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }),
  } as never;
}

function fill(count: number, hostFor: (index: number) => string) {
  const profiles = Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`p${i}`, { id: `p${i}`, host: hostFor(i) }]),
  );
  return { version: 1, profiles } as never;
}

beforeEach(() => {
  db.exec("DELETE FROM apiKey; INSERT INTO apiKey VALUES ('key-1'), ('not-mine')");
});

describe.each(kinds)('$name routes', ({ collection, item, save, read, fields }) => {
  const create = { scope: 'host', host: 'example.com', ...fields };

  test('create, edit and delete a profile', async () => {
    const created = await collection.POST(event({ apiKeyId: 'key-1' }, create));
    expect(created.status).toBe(200);
    const { id } = (await created.json()).data.profile;

    const duplicate = await collection.POST(event({ apiKeyId: 'key-1' }, create));
    expect(duplicate.status).toBe(409);

    const params = { apiKeyId: 'key-1', profileId: id };
    expect((await item.PUT(event(params, { ...fields, name: 'new' }))).status).toBe(200);
    expect(read('key-1')?.bundle.profiles[id].name).toBe('new');

    expect((await (await item.DELETE(event(params))).json()).data).toEqual({ deleted: true });
    expect(read('key-1')?.profileCount).toBe(0);
  });

  test.each(['missing', 'not-mine'])(
    'a %s key gets a 404 and nothing changes',
    async (apiKeyId) => {
      save(
        'not-mine',
        fill(1, () => 'example.com'),
      );
      const params = { apiKeyId, profileId: 'p0' };

      expect((await collection.POST(event({ apiKeyId }, create))).status).toBe(404);
      expect((await item.PUT(event(params, fields))).status).toBe(404);
      expect((await item.DELETE(event(params))).status).toBe(404);

      expect(read('missing')).toBeNull();
      expect(Object.keys(read('not-mine')!.bundle.profiles)).toEqual(['p0']);
    },
  );

  test('a full host or a full backup is turned away', async () => {
    save(
      'key-1',
      fill(MAX_PROFILES_PER_HOST, () => 'example.com'),
    );
    const fullHost = await collection.POST(event({ apiKeyId: 'key-1' }, create));
    expect(fullHost.status).toBe(400);
    expect((await fullHost.json()).error).toContain('example.com');

    save(
      'key-1',
      fill(MAX_TOTAL_PROFILES, (i) => `h${i}.test`),
    );
    expect((await collection.POST(event({ apiKeyId: 'key-1' }, create))).status).toBe(400);
    expect(read('key-1')?.profileCount).toBe(MAX_TOTAL_PROFILES);
  });

  test.each(['__proto__', 'constructor'])('%s is not a profile', async (profileId) => {
    save(
      'key-1',
      fill(1, () => 'example.com'),
    );
    const params = { apiKeyId: 'key-1', profileId };

    expect((await item.PUT(event(params, fields))).status).toBe(404);
    expect((await (await item.DELETE(event(params))).json()).data).toEqual({ deleted: false });
  });
});
