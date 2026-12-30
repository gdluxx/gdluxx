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
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.AUTH_SECRET = 'phase0-test-secret-not-for-prod-0123456789';

const { db } = await vi.hoisted(async () => {
  const { default: Database } = await import('better-sqlite3');
  const database = new Database(':memory:');
  database.close = () => database;
  return { db: database };
});
let tmpDir = '';

vi.mock('$lib/server/database', () => ({
  DATABASE_PATH: ':memory:',
  openDatabase: () => db,
  getSharedDatabase: () => db,
}));
vi.mock('$app/environment', () => ({ dev: false, building: false, browser: false }));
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

const { auth } = await import('$lib/server/auth/better-auth');
const { validateApiKey } = await import('$lib/server/auth/apiAuth');
const { createApiKey, deleteApiKey } = await import('$lib/server/apikey/apiKeyManager');
const { saveProfileBackup } = await import('$lib/server/extensionProfileBackupManager');
const { saveSubBackup } = await import('$lib/server/extensionSubBackupManager');
const { saveExtractionBackup } = await import('$lib/server/extensionExtractionBackupManager');
const { saveCookieDomain } = await import('$lib/server/cookieBackupManager');
const { createJobCookieFile } = await import('$lib/server/cookieFileManager');
const { API_KEY_VALIDATION, validateExpirationDate } = await import('$lib/apikey/apiKeyValidation');

const DAY_MS = 24 * 60 * 60 * 1000;
const BACKUP_TABLES = [
  'extension_profile_backups',
  'extension_sub_backups',
  'extension_extraction_backups',
  'extension_cookie_backups',
];
let userId = '';

function cookieFiles(): string[] {
  const dir = join(tmpDir, 'cookies');
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.txt')) : [];
}

function backupCounts(keyId: string): number[] {
  return BACKUP_TABLES.map(
    (table) =>
      (
        db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE api_key_id = ?`).get(keyId) as {
          count: number;
        }
      ).count,
  );
}

async function createKeyWithBackups(name: string) {
  const created = await createApiKey(name, userId);
  const bundle = { version: 1 as const, profiles: {} };
  saveProfileBackup(created.id, bundle);
  saveSubBackup(created.id, bundle);
  saveExtractionBackup(created.id, bundle);

  const host = `${name}.example.com`;
  saveCookieDomain(
    created.id,
    host,
    [{ name: 's', value: name, domain: host, path: '/', secure: true, httpOnly: false }],
    null,
  );
  const jobFile = await createJobCookieFile(crypto.randomUUID(), `https://${host}/a`);
  await jobFile?.release();

  expect(backupCounts(created.id)).toEqual([1, 1, 1, 1]);
  expect(cookieFiles().some((file) => file.startsWith(host))).toBe(true);
  return created;
}

function expire(keyId: string): void {
  db.prepare('UPDATE apiKey SET expiresAt = ? WHERE id = ?').run(
    new Date(Date.now() - 1000).toISOString(),
    keyId,
  );
}

beforeEach(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), 'gdluxx-key-lifecycle-'));
  const result = await auth.api.signUpEmail({
    body: { email: 'admin@example.test', password: 'correct horse battery staple', name: 'Admin' },
  });
  userId = result.user.id;
});

afterEach(() => {
  vi.useRealTimers();
  db.exec('DELETE FROM user');
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('a deleted key takes its backups and cookie files with it', () => {
  test('when deleted in settings, without touching other keys', async () => {
    const kept = await createKeyWithBackups('kept');
    const gone = await createKeyWithBackups('gone');

    await deleteApiKey(gone.id, userId);

    expect(backupCounts(gone.id)).toEqual([0, 0, 0, 0]);
    expect(backupCounts(kept.id)).toEqual([1, 1, 1, 1]);
    expect(cookieFiles()).toEqual([expect.stringMatching(/^kept\.example\.com\./)]);
  });

  test('when it expires and somebody tries to use it', async () => {
    const created = await createKeyWithBackups('expired');
    expire(created.id);

    expect((await validateApiKey(created.key)).success).toBe(false);

    expect(backupCounts(created.id)).toEqual([0, 0, 0, 0]);
    expect(cookieFiles()).toEqual([]);
  });

  test('when making a new key clears out the expired ones', async () => {
    const created = await createKeyWithBackups('expired');
    expire(created.id);
    // The plugin waits a bit between cleanups.
    vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ['Date'] });

    await createApiKey('fresh', userId);

    expect(backupCounts(created.id)).toEqual([0, 0, 0, 0]);
    expect(cookieFiles()).toEqual([]);
  });
});

describe('expiry limits', () => {
  test.each([
    ['1 day', DAY_MS, null],
    ['365 days', 365 * DAY_MS, null],
    ['just under 1 day', DAY_MS - 1, API_KEY_VALIDATION.EXPIRES_AT.RANGE_MESSAGE],
    ['just over 365 days', 365 * DAY_MS + 1, API_KEY_VALIDATION.EXPIRES_AT.RANGE_MESSAGE],
    ['the past', -1, API_KEY_VALIDATION.EXPIRES_AT.PAST_MESSAGE],
  ])('%s', (_label, offset, expected) => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    expect(validateExpirationDate(new Date(Date.now() + offset).toISOString())).toBe(expected);
  });

  test.each([
    ['1 day', DAY_MS],
    ['365 days', 365 * DAY_MS],
  ])('%s still works a moment after it was checked', async (_label, offset) => {
    const expiresAt = new Date(Date.now() + offset);
    vi.useFakeTimers({ now: Date.now() + 250, toFake: ['Date'] });

    const created = await createApiKey('edge', userId, expiresAt);

    expect(Math.abs(created.expiresAt! - expiresAt.getTime())).toBeLessThan(1000);
  });
});
