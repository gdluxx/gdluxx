/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type BetterSqlite3 from 'better-sqlite3';

const BACKUP_TABLES = ['extension_profile_backups', 'extension_sub_backups'] as const;
type BackupTable = (typeof BACKUP_TABLES)[number];

const COLUMNS = 'api_key_id, bundle_json, profile_count, synced_by, created_at, updated_at';

interface ForeignKeyRow {
  table: string;
  from: string;
  on_delete: string;
}

function deletesWithKey(db: BetterSqlite3.Database, table: BackupTable): boolean {
  return (db.pragma(`foreign_key_list(${table})`) as ForeignKeyRow[]).some(
    (row) => row.table === 'apiKey' && row.from === 'api_key_id' && row.on_delete === 'CASCADE',
  );
}

// Has to match these tables in schema.sql
function rebuildBackupTable(db: BetterSqlite3.Database, table: BackupTable): number {
  const orphans = db
    .prepare(
      `DELETE FROM ${table} WHERE api_key_id IS NULL OR api_key_id NOT IN (SELECT id FROM apiKey)`,
    )
    .run().changes;

  db.exec(`
    DROP TABLE IF EXISTS ${table}_new;
    CREATE TABLE ${table}_new (
      api_key_id TEXT PRIMARY KEY REFERENCES apiKey(id) ON DELETE CASCADE,
      bundle_json TEXT NOT NULL,
      profile_count INTEGER NOT NULL DEFAULT 0,
      synced_by TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO ${table}_new (${COLUMNS}) SELECT ${COLUMNS} FROM ${table};
    DROP TABLE ${table};
    ALTER TABLE ${table}_new RENAME TO ${table};
  `);
  return orphans;
}

/** Runs after migrateApiKeyTable, since both tables point at apiKey. */
export function migrateExtensionBackups(db: BetterSqlite3.Database): void {
  const outdated = BACKUP_TABLES.filter((table) => !deletesWithKey(db, table));
  if (outdated.length === 0) {
    return;
  }

  const orphans = db.transaction(() =>
    outdated.reduce((total, table) => total + rebuildBackupTable(db, table), 0),
  )();

  // eslint-disable-next-line no-console
  console.log(`Linked extension backups to their API keys, removed ${orphans} leftover backup(s).`);
}
