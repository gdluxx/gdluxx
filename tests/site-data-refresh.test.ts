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
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { siteConfigManager } = await import('$lib/server/siteConfigManager');
const { siteDataFetcher } = await import('$lib/server/siteDataFetcher');

function siteRow(name: string): string {
  return `<tr><td>${name}</td><td>https://${name}.test/</td><td>Galleries</td><td>Supported</td></tr>`;
}

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

function respondWith(body: string, status = 200): void {
  fetchMock.mockResolvedValueOnce(new Response(body, { status }));
}

async function siteNames(): Promise<string[]> {
  return (await siteConfigManager.getSupportedSites()).map((site) => site.name);
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  fetchMock.mockReset();
  db.exec(
    'DROP TRIGGER IF EXISTS fail_insert; DELETE FROM supported_sites; DELETE FROM site_data_meta;',
  );
});

describe('supported sites refresh', () => {
  test('swaps the old list for the new one and clears the last error', async () => {
    respondWith('nope', 503);
    await expect(siteDataFetcher.fetchAndParseSites()).rejects.toThrow('HTTP 503');
    respondWith(siteRow('one') + siteRow('two'));
    await siteDataFetcher.fetchAndParseSites();
    respondWith(siteRow('three'));
    await siteDataFetcher.fetchAndParseSites();

    expect(await siteNames()).toEqual(['three']);
    const meta = await siteConfigManager.getSiteDataMeta();
    expect(meta.sites_count).toBe(1);
    expect(meta.fetch_error).toBeNull();
    expect(meta.last_successful_fetch).toBeGreaterThan(0);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  test('a failed first refresh still gets written down', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(siteDataFetcher.fetchAndParseSites()).rejects.toThrow('offline');

    expect(await siteConfigManager.getSiteDataMeta()).toMatchObject({
      last_successful_fetch: 0,
      sites_count: 0,
      fetch_error: 'offline',
    });
  });

  test.each([
    ['a page with no sites in it', () => respondWith('<table></table>'), /No supported sites/],
    ['a server error', () => respondWith('', 500), /HTTP 500/],
    [
      'a database error halfway through',
      () => {
        db.exec(`CREATE TRIGGER fail_insert BEFORE INSERT ON supported_sites
                 WHEN NEW.name = 'bad' BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
        respondWith(siteRow('new') + siteRow('bad'));
      },
      /Failed to replace/,
    ],
  ])('%s keeps the old sites', async (_name, breakIt, message) => {
    respondWith(siteRow('one') + siteRow('two'));
    await siteDataFetcher.fetchAndParseSites();
    const before = await siteConfigManager.getSiteDataMeta();

    breakIt();
    await expect(siteDataFetcher.fetchAndParseSites()).rejects.toThrow(message);

    expect(await siteNames()).toEqual(['one', 'two']);
    const after = await siteConfigManager.getSiteDataMeta();
    expect(after.fetch_error).toMatch(message);
    expect(after.sites_count).toBe(2);
    expect(after.last_successful_fetch).toBe(before.last_successful_fetch);
    expect(after.created_at).toBe(before.created_at);
  });
});
