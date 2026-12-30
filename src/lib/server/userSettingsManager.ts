/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

/* eslint-disable no-console */

import type { Database } from 'better-sqlite3';
import { openDatabase } from './database';
import type { ThemeName } from '$lib/themes/themeUtils';

export interface UserSettings {
  warnOnSiteRuleOverride: boolean;
  selectedTheme: ThemeName;
  maxBatchUrls: number;
}

export const DEFAULT_SETTINGS: UserSettings = {
  warnOnSiteRuleOverride: false,
  selectedTheme: 'indigo',
  maxBatchUrls: 200,
};

function getCurrentTimestamp(): number {
  return Date.now();
}

function withDatabase<T>(work: (db: Database) => T): T {
  const db = openDatabase();
  try {
    return work(db);
  } finally {
    db.close();
  }
}

export const userSettingsManager = {
  // Get user current settings
  getUserSettings(userId: string): UserSettings {
    try {
      const row = withDatabase((db) =>
        db
          .prepare(
            'SELECT warnOnSiteRuleOverride, selectedTheme, maxBatchUrls FROM user WHERE id = ?',
          )
          .get(userId),
      ) as
        | { warnOnSiteRuleOverride: number; selectedTheme: string; maxBatchUrls: number | null }
        | undefined;

      if (row) {
        return {
          warnOnSiteRuleOverride: Boolean(row.warnOnSiteRuleOverride),
          selectedTheme: (row.selectedTheme || 'indigo') as ThemeName,
          maxBatchUrls: Number(row.maxBatchUrls) || 200,
        };
      }
      return DEFAULT_SETTINGS;
    } catch (error) {
      console.error('Failed to read user settings:', error);
      return DEFAULT_SETTINGS;
    }
  },

  // Update user settings
  updateUserSettings(userId: string, settings: Partial<UserSettings>): void {
    try {
      const fields: string[] = [];
      const values: Array<string | number> = [];

      if (settings.warnOnSiteRuleOverride !== undefined) {
        fields.push('warnOnSiteRuleOverride = ?');
        values.push(settings.warnOnSiteRuleOverride ? 1 : 0);
      }
      if (settings.selectedTheme !== undefined) {
        fields.push('selectedTheme = ?');
        values.push(settings.selectedTheme);
      }
      if (settings.maxBatchUrls !== undefined) {
        fields.push('maxBatchUrls = ?');
        values.push(settings.maxBatchUrls);
      }
      if (fields.length === 0) {
        return;
      }

      withDatabase((db) =>
        db
          .prepare(`UPDATE user SET ${fields.join(', ')}, updatedAt = ? WHERE id = ?`)
          .run(...values, getCurrentTimestamp(), userId),
      );
    } catch (error) {
      console.error('Failed to update user settings:', error);
      throw error;
    }
  },
};
