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
import type Database from 'better-sqlite3';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoredCookie } from '$lib/server/cookieBackupManager';

const { db } = await vi.hoisted(async () => {
  const { default: Sqlite } = await import('better-sqlite3');
  return { db: new Sqlite(':memory:') as Database.Database };
});
let tmpDir = '';

vi.mock('$lib/server/database', () => ({ openDatabase: () => db }));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('$lib/server/constants', () => ({
  PATHS: {
    get COOKIES_DIR() {
      return join(tmpDir, 'cookies');
    },
  },
}));
vi.mock('$lib/server/auth/apiAuth', () => ({
  validateApiKey: async (key: string) => ({ success: true, keyInfo: { id: key, name: key } }),
}));

db.exec(`CREATE TABLE extension_cookie_backups (
  api_key_id TEXT PRIMARY KEY, bundle_json TEXT NOT NULL, domain_count INTEGER,
  cookie_count INTEGER, synced_by TEXT, created_at INTEGER, updated_at INTEGER)`);

const { deleteCookieBackup, findCookieDomainForHost, saveCookieDomain } =
  await import('$lib/server/cookieBackupManager');
const { createJobCookieFile, removeLeftoverCookieFiles, sweepCookieFiles } =
  await import('$lib/server/cookieFileManager');
const route = await import('../src/routes/api/extension/cookies/+server');

const URL_A = 'https://example.com/gallery';
let now = 1_800_000_000_000;

function cookie(value: string, extra: Partial<StoredCookie> = {}): StoredCookie {
  return {
    name: 'session',
    value,
    domain: '.example.com',
    path: '/',
    secure: true,
    httpOnly: false,
    ...extra,
  };
}

function sync(key: string, cookies: StoredCookie[], domain = 'example.com'): void {
  now += 1000;
  expect(saveCookieDomain(key, domain, cookies)).not.toBeNull();
}

async function checkout(jobId: string, url = URL_A) {
  const file = await createJobCookieFile(jobId, url);
  if (!file) {
    throw new Error('expected a cookie file');
  }
  return file;
}

// gallery-dl swaps in a new file, so the 0600 mode gets lost.
function refresh(path: string, value: string): void {
  rmSync(path);
  writeFileSync(
    path,
    `# Netscape HTTP Cookie File\n\n.example.com\tTRUE\t/\tTRUE\t0\tsession\t${value}\n`,
  );
  chmodSync(path, 0o644);
}

const dir = () => join(tmpDir, 'cookies');
const mode = (path: string) => statSync(path).mode & 0o777;
const read = (path: string) => readFileSync(path, 'utf8');
const sources = () => readdirSync(dir()).filter((name) => name !== 'jobs');
const jobFiles = () => readdirSync(join(dir(), 'jobs'));

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'gdluxx-cookies-'));
  db.exec('DELETE FROM extension_cookie_backups');
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('picking the cookie file', () => {
  test('switches files when the newest backup goes empty', async () => {
    sync('a', [cookie('from-a')]);
    sync('b', [cookie('from-b')]);
    const first = await checkout('job-1');
    expect(read(first.path)).toContain('from-b');
    await first.release();

    sync('b', []);
    expect(read((await checkout('job-2')).path)).toContain('from-a');
  });

  test('sibling hosts get their own narrowed files', async () => {
    sync(
      'a',
      [cookie('shared'), cookie('www-only', { domain: 'www.example.com' })],
      'www.example.com',
    );
    const www = await checkout('job-1', 'https://www.example.com/');
    const cdn = await checkout('job-2', 'https://cdn.example.com/');
    expect(read(www.path)).toContain('www-only');
    expect(read(cdn.path)).toContain('shared');
    expect(read(cdn.path)).not.toContain('www-only');
    expect(sources()).toHaveLength(2);
  });

  test('refreshed cookies stick around, even once the synced ones expire', async () => {
    sync('a', [cookie('synced', { expirationDate: now / 1000 + 60 })]);
    const first = await checkout('job-1');
    refresh(first.path, 'refreshed');
    await first.release();

    now += 120_000;
    expect(read((await checkout('job-2')).path)).toContain('refreshed');
  });

  test('syncing again starts over from the synced cookies', async () => {
    sync('a', [cookie('synced')]);
    const first = await checkout('job-1');
    refresh(first.path, 'refreshed');
    await first.release();

    sync('a', [cookie('synced')]);
    expect(read((await checkout('job-2')).path)).toContain('synced');
  });

  test('expired cookies with nothing refreshed means no file', async () => {
    sync('a', [cookie('old', { expirationDate: 1 })]);
    expect(await createJobCookieFile('job-1', URL_A)).toBeNull();
  });

  test('built in object names are not treated as synced domains', () => {
    sync('a', [cookie('x')]);
    expect(findCookieDomainForHost('constructor')).toBeNull();
    expect(deleteCookieBackup('a', 'constructor')).toBe(false);
  });
});

describe('job copies', () => {
  test('jobs on one host never share a file and the last one done wins', async () => {
    sync('a', [cookie('synced')]);
    const [one, two] = await Promise.all([checkout('job-1'), checkout('job-2')]);
    expect(one.path).not.toBe(two.path);
    refresh(one.path, 'one');
    expect(read(two.path)).toContain('synced');
    refresh(two.path, 'two');
    await one.release();
    await two.release();
    expect(read((await checkout('job-3')).path)).toContain('two');
    expect(jobFiles()).toEqual(['job-3.txt']);
  });

  test.each([
    ['replaced', () => sync('a', [cookie('new')])],
    ['deleted', () => void deleteCookieBackup('a')],
  ])('a backup %s mid-run leaves the job alone and drops its cookies', async (_name, change) => {
    sync('a', [cookie('synced')]);
    const job = await checkout('job-1');
    change();
    await sweepCookieFiles();
    expect(existsSync(job.path)).toBe(true);
    expect(sources()).toEqual([]);

    refresh(job.path, 'refreshed');
    await job.release();
    expect(sources()).toEqual([]);
    expect(jobFiles()).toEqual([]);
  });

  test.each(['', 'garbage\n'])('ignores a busted file from gallery-dl (%j)', async (contents) => {
    sync('a', [cookie('synced')]);
    const job = await checkout('job-1');
    writeFileSync(job.path, contents);
    await job.release();
    expect(read((await checkout('job-2')).path)).toContain('synced');
  });

  test('files and folders stay private, including ones that already existed', async () => {
    mkdirSync(join(dir(), 'jobs'), { recursive: true });
    chmodSync(dir(), 0o755);
    chmodSync(join(dir(), 'jobs'), 0o755);
    sync('a', [cookie('synced')]);
    const job = await checkout('job-1');
    expect([mode(dir()), mode(join(dir(), 'jobs')), mode(job.path)]).toEqual([0o700, 0o700, 0o600]);

    refresh(job.path, 'refreshed');
    writeFileSync(`${job.path}.tmp`, 'partial');
    await Promise.all([job.release(), job.release()]);
    expect(mode(join(dir(), sources()[0]))).toBe(0o600);
    expect(jobFiles()).toEqual([]);
  });
});

describe('cleanup', () => {
  test('the sweep only removes files without a backup', async () => {
    sync('a', [cookie('a')]);
    sync('b', [cookie('b')], 'other.net');
    await checkout('job-1');
    await checkout('job-2', 'https://other.net/');
    deleteCookieBackup('a');
    await sweepCookieFiles();
    expect(sources()).toEqual([expect.stringMatching(/^other\.net\./)]);
  });

  test('the sweep keeps everything when the backups cannot be read', async () => {
    sync('a', [cookie('a')]);
    await checkout('job-1');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.exec('ALTER TABLE extension_cookie_backups RENAME TO gone');
    try {
      await sweepCookieFiles();
    } finally {
      db.exec('ALTER TABLE gone RENAME TO extension_cookie_backups');
    }
    expect(sources()).toHaveLength(1);
  });

  test('startup clears job copies and old files but not your own', async () => {
    sync('a', [cookie('a')]);
    const id = '0b3e5f0a-6a43-4c39-9d0e-2f6d8d1f3b11';
    await checkout(id);
    const [kept] = sources();
    for (const name of [
      'example.com.txt',
      'cdn.example.com.txt.tmp',
      'example.com.txt.12.34.tmp',
      `${kept}.${id}.tmp`,
      'cookies.txt',
      'my-site.org.txt',
    ]) {
      writeFileSync(join(dir(), name), 'x');
    }
    writeFileSync(join(dir(), 'jobs', `${id}.txt.tmp`), 'x');

    await removeLeftoverCookieFiles();
    expect(sources().sort()).toEqual(['cookies.txt', kept, 'my-site.org.txt'].sort());
    expect(jobFiles()).toEqual([]);
  });

  test.each([
    ['new cookies', [cookie('new')]],
    ['no cookies', []],
  ])('a sync with %s removes the old file', async (_name, cookies) => {
    sync('a', [cookie('old')]);
    await checkout('job-1');
    now += 1000;
    const request = new Request('http://localhost/api/extension/cookies', {
      method: 'PUT',
      headers: { authorization: 'Bearer a', 'content-type': 'application/json' },
      body: JSON.stringify({ domain: 'example.com', cookies }),
    });
    const response = await route.PUT({ request } as Parameters<typeof route.PUT>[0]);
    expect(response.status).toBe(200);
    expect(sources()).toEqual([]);
  });
});
