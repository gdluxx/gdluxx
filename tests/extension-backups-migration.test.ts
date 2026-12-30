/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { migrateExtensionBackups } from '../src/lib/server/extensionBackupsMigration';

const SCHEMA_SQL = readFileSync(new URL('../src/lib/server/schema.sql', import.meta.url), 'utf8');
const TABLES = ['extension_profile_backups', 'extension_sub_backups'];

let db: Database.Database;

function createOldTables(): void {
  for (const table of TABLES) {
    db.exec(`
      CREATE TABLE ${table} (
        api_key_id TEXT PRIMARY KEY,
        bundle_json TEXT NOT NULL,
        profile_count INTEGER NOT NULL DEFAULT 0,
        synced_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO ${table} VALUES
        ('key-1', '{"version":1,"profiles":{"a":{}}}', 1, 'tester', 10, 20),
        ('gone', '{"version":1,"profiles":{}}', 0, NULL, 30, 40);
    `);
  }
}

function keptRow() {
  return {
    api_key_id: 'key-1',
    bundle_json: '{"version":1,"profiles":{"a":{}}}',
    profile_count: 1,
    synced_by: 'tester',
    created_at: 10,
    updated_at: 20,
  };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  db = new Database(':memory:');
  db.exec("CREATE TABLE apiKey (id TEXT PRIMARY KEY); INSERT INTO apiKey VALUES ('key-1');");
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

describe('extension backups migration', () => {
  test.each(TABLES)('%s drops leftovers, keeps real backups and follows its key', (table) => {
    createOldTables();

    migrateExtensionBackups(db);

    expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([keptRow()]);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    db.exec("DELETE FROM apiKey WHERE id = 'key-1'");
    expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  });

  test('ends up with the same tables as a fresh install', () => {
    createOldTables();
    migrateExtensionBackups(db);

    const fresh = new Database(':memory:');
    fresh.exec(SCHEMA_SQL);
    for (const table of TABLES) {
      for (const pragma of [`table_info(${table})`, `foreign_key_list(${table})`]) {
        expect(db.pragma(pragma)).toEqual(fresh.pragma(pragma));
      }
    }
    fresh.close();
  });

  test('does nothing the second time', () => {
    createOldTables();
    migrateExtensionBackups(db);
    const before = db.prepare('SELECT name, rootpage FROM sqlite_master').all();

    migrateExtensionBackups(db);

    expect(db.prepare('SELECT name, rootpage FROM sqlite_master').all()).toEqual(before);
  });

  test('puts everything back if one table fails', () => {
    createOldTables();
    db.exec(
      'DROP TABLE extension_sub_backups; CREATE TABLE extension_sub_backups (api_key_id TEXT)',
    );

    expect(() => migrateExtensionBackups(db)).toThrow();

    expect(db.prepare('SELECT * FROM extension_profile_backups').all()).toHaveLength(2);
    expect(db.pragma('foreign_key_list(extension_profile_backups)')).toEqual([]);
  });
});
