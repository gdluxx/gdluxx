/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

// Login uses these numbers too. Seconds, since that's what Better Auth wants.
export const PASSWORD_ATTEMPT_LIMIT = { window: 60, max: 5 };

const attemptsByUser = new Map<string, number[]>();

export function allowPasswordAttempt(userId: string, now: number = Date.now()): boolean {
  const cutoff = now - PASSWORD_ATTEMPT_LIMIT.window * 1000;
  const recent = (attemptsByUser.get(userId) ?? []).filter((time) => time > cutoff);
  const allowed = recent.length < PASSWORD_ATTEMPT_LIMIT.max;
  attemptsByUser.set(userId, allowed ? [...recent, now] : recent);
  return allowed;
}

export function clearPasswordAttempts(userId: string): void {
  attemptsByUser.delete(userId);
}
