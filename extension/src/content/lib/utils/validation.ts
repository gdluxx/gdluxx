/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

export function validateSelector(selector: string): string {
  if (!selector.trim()) return '';

  if (typeof document === 'undefined') {
    return '';
  }

  try {
    document.querySelector(selector);
    return '';
  } catch {
    return 'Invalid CSS selector';
  }
}

// For safe directory names - should work on all (can't test windows or mac though)
// Disallow \ / : * ? " < > | and control characters
// Allow a-z A-Z 0-9 _ - . and spaces
export const DIRECTORY_NAME_PATTERN = /^[a-zA-Z0-9_\-. ]+$/;

// Complement of the character class in DIRECTORY_NAME_PATTERN - keep in sync.
const DIRECTORY_NAME_DISALLOWED = /[^a-zA-Z0-9_\-. ]/g;

// Stuff like ".." would climb out of the download folder
const DOTS_ONLY = /^[. ]+$/;

const MAX_DIRECTORY_NAME_LENGTH = 255;

export function isValidDirectoryName(name: string): boolean {
  const trimmed = name.trim();
  return !trimmed || (DIRECTORY_NAME_PATTERN.test(trimmed) && !DOTS_ONLY.test(trimmed));
}

// Mirrors the server's `siteDirectory` schema in
// src/lib/server/validation/command-validation.ts.
// These should be kept in sync
export const SITE_DIRECTORY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9]$|^[a-zA-Z0-9]$/;

const MAX_SITE_DIRECTORY_LENGTH = 253;

export function isValidSiteDirectory(hostname: string): boolean {
  const trimmed = hostname.trim();
  if (!trimmed) return false;
  if (trimmed.length > MAX_SITE_DIRECTORY_LENGTH) return false;
  return SITE_DIRECTORY_PATTERN.test(trimmed);
}

// Coerces arbitrary page text into something isValidDirectoryName accepts.
// Returns '' when nothing usable survives, treats that as a failure
export function sanitizeDirectoryName(raw: string): string {
  // Collapse before stripping so tabs/newlines become word separators rather
  // than being deleted outright, then again to tidy gaps the strip left behind
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  const stripped = collapsed.replace(DIRECTORY_NAME_DISALLOWED, '').replace(/\s+/g, ' ').trim();
  const clamped = stripped.slice(0, MAX_DIRECTORY_NAME_LENGTH).trim();
  if (!clamped || DOTS_ONLY.test(clamped)) return '';
  return clamped;
}
