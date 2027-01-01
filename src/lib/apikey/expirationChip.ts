/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface ExpirationChip {
  label: string;
  variant: 'danger' | 'warning' | 'outline-info' | 'outline-primary';
}

export function getExpirationChip(
  expiresAt: string | null | undefined,
  now: number = Date.now(),
): ExpirationChip {
  if (!expiresAt) {
    return { label: 'Never expires', variant: 'outline-info' };
  }

  const expires = new Date(expiresAt);
  const remaining = expires.getTime() - now;
  if (remaining <= 0) {
    return { label: 'Expired', variant: 'danger' };
  }

  const days = Math.ceil(remaining / MS_PER_DAY);
  if (days <= 7) {
    return { label: `Expires in ${days} day${days === 1 ? '' : 's'}`, variant: 'warning' };
  }
  return { label: `Expires ${expires.toLocaleDateString()}`, variant: 'outline-primary' };
}
