/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'gdluxx-settings-'));
const file = join(dir, 'test.db');
const db = new Database(file);
db.exec(readFileSync(new URL('../src/lib/server/schema.sql', import.meta.url), 'utf8'));

const opened: Database.Database[] = [];
vi.mock('$lib/server/database', () => ({
  openDatabase: () => {
    const handle = new Database(file);
    opened.push(handle);
    return handle;
  },
}));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('$lib/server/constants', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, PATHS: { DATA_DIR: dir, BIN_FILE: join(dir, 'gallery-dl.bin') } };
});

const { readVersionInfo, writeVersionInfo } =
  await import('../src/lib/server/version/versionManager');
const { userSettingsManager } = await import('../src/lib/server/userSettingsManager');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  opened.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('version settings', () => {
  test('saving what was read moves updatedAt along and keeps createdAt', async () => {
    vi.setSystemTime(1_000);
    await writeVersionInfo({ current: '1.0.0', latestAvailable: null, lastChecked: null });

    vi.setSystemTime(2_000);
    const info = await readVersionInfo();
    expect(info).toEqual({ current: '1.0.0', latestAvailable: null, lastChecked: null });
    await writeVersionInfo({ ...info, current: '1.1.0' });

    expect(db.prepare('SELECT * FROM version').get()).toEqual({
      id: 1,
      current: '1.1.0',
      latestAvailable: null,
      lastChecked: null,
      createdAt: 1_000,
      updatedAt: 2_000,
    });
  });
});

describe('user settings', () => {
  test('saves everything in one go with a millisecond timestamp', () => {
    db.prepare("INSERT INTO user (id, email, createdAt, updatedAt) VALUES ('u', 'u', 1, 1)").run();
    vi.setSystemTime(1_700_000_000_123);

    userSettingsManager.updateUserSettings('u', { warnOnSiteRuleOverride: true, maxBatchUrls: 7 });

    expect(userSettingsManager.getUserSettings('u')).toEqual({
      warnOnSiteRuleOverride: true,
      selectedTheme: 'indigo',
      maxBatchUrls: 7,
    });
    expect(db.prepare('SELECT updatedAt FROM user').pluck().get()).toBe(1_700_000_000_123);
    expect(opened).toHaveLength(2);
    expect(opened.every((handle) => !handle.open)).toBe(true);
  });

  test('closes the database even when the query blows up', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.exec('ALTER TABLE user RENAME TO user_gone');
    try {
      expect(userSettingsManager.getUserSettings('u').maxBatchUrls).toBe(200);
      expect(() => userSettingsManager.updateUserSettings('u', { maxBatchUrls: 9 })).toThrow();
    } finally {
      db.exec('ALTER TABLE user_gone RENAME TO user');
    }
    expect(opened).toHaveLength(2);
    expect(opened.every((handle) => !handle.open)).toBe(true);
  });
});
