/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { API_KEY_EXPIRY_DAYS, API_KEY_VALIDATION } from './validation-schemas';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function validateApiKeyName(name: string): string | null {
  const trimmed = (name || '').trim();
  if (!trimmed) {
    return API_KEY_VALIDATION.NAME.REQUIRED_MESSAGE;
  }
  if (trimmed.length > API_KEY_VALIDATION.NAME.MAX_LENGTH) {
    return API_KEY_VALIDATION.NAME.LENGTH_MESSAGE;
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(trimmed)) {
    return API_KEY_VALIDATION.NAME.CHARSET_MESSAGE;
  }
  return null;
}

export function validateExpirationDate(expiresAt?: string): string | null {
  if (!expiresAt) {
    return null;
  }
  const ms = Date.parse(expiresAt);
  if (Number.isNaN(ms)) {
    return API_KEY_VALIDATION.EXPIRES_AT.INVALID_MESSAGE;
  }
  const remaining = ms - Date.now();
  if (remaining <= 0) {
    return API_KEY_VALIDATION.EXPIRES_AT.PAST_MESSAGE;
  }
  if (
    remaining < API_KEY_EXPIRY_DAYS.MIN * MS_PER_DAY ||
    remaining > API_KEY_EXPIRY_DAYS.MAX * MS_PER_DAY
  ) {
    return API_KEY_VALIDATION.EXPIRES_AT.RANGE_MESSAGE;
  }
  return null;
}

export function validateApiKeyInput(name: string, expiresAt?: string): string | null {
  return validateApiKeyName(name) || validateExpirationDate(expiresAt);
}

export { API_KEY_EXPIRY_DAYS, API_KEY_VALIDATION } from './validation-schemas';
