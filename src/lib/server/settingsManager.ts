/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { openDatabase } from '$lib/server/database';
import { serverLogger } from '$lib/server/logger';

const db = openDatabase();

export function getCurrentTimestamp(): number {
  return Date.now();
}

export function createSettingsManager<T extends object>(
  tableName: string,
  defaults: T,
  columns: ReadonlyArray<keyof T & string>,
) {
  return {
    read: async (): Promise<T> => {
      try {
        const stmt = db.prepare(`SELECT ${columns.join(', ')} FROM ${tableName} WHERE id = 1`);
        const row = stmt.get() as T | undefined;

        return row ?? { ...defaults };
      } catch (error) {
        serverLogger.error('Error reading config from database:', { tableName, error });
        return { ...defaults };
      }
    },

    write: async (data: T): Promise<void> => {
      try {
        const now = getCurrentTimestamp();
        const placeholders = columns.map(() => '?').join(', ');
        const assignments = columns.map((column) => `${column} = excluded.${column}`).join(', ');

        const values = columns.map((column) => {
          const value: unknown = data[column];
          if (typeof value === 'boolean') {
            return value ? 1 : 0;
          }
          if (value === null || value === undefined) {
            return null;
          }
          if (typeof value === 'object') {
            return JSON.stringify(value);
          }
          return value;
        });

        const stmt = db.prepare(`
          INSERT INTO ${tableName} (id, ${columns.join(', ')}, createdAt, updatedAt)
          VALUES (1, ${placeholders}, ?, ?)
          ON CONFLICT(id) DO UPDATE SET ${assignments}, updatedAt = excluded.updatedAt
        `);

        stmt.run(...values, now, now);
      } catch (error) {
        serverLogger.error('Error writing config to database:', { tableName, error });
        throw new Error(`Failed to write ${tableName} configuration.`, { cause: error });
      }
    },
  };
}
