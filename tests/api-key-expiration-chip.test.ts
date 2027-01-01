/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { describe, expect, test } from 'vitest';
import { getExpirationChip } from '$lib/apikey';

const NOW = Date.UTC(2026, 0, 15, 12);
const HOUR = 60 * 60 * 1000;
const chipAt = (offset: number) => getExpirationChip(new Date(NOW + offset).toISOString(), NOW);

describe('getExpirationChip', () => {
  test('a key that just expired says so', () => {
    expect(chipAt(0).label).toBe('Expired');
    expect(chipAt(-HOUR).label).toBe('Expired');
    expect(chipAt(-48 * HOUR)).toEqual({ label: 'Expired', variant: 'danger' });
  });

  test('counts down the last week', () => {
    expect(chipAt(HOUR).label).toBe('Expires in 1 day');
    expect(chipAt(25 * HOUR).label).toBe('Expires in 2 days');
    expect(chipAt(8 * 24 * HOUR).variant).toBe('outline-primary');
  });

  test('no date means it never expires', () => {
    expect(getExpirationChip(null, NOW).label).toBe('Never expires');
  });
});
