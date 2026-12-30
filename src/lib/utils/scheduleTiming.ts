/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

export const MIN_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_DAYS = 366;

const MAX_INTERVAL_MINUTES = MAX_INTERVAL_DAYS * 24 * 60;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function intervalError(every: number, unit: 'minutes' | 'hours'): string | null {
  const totalMinutes = unit === 'minutes' ? every : every * 60;
  if (totalMinutes < MIN_INTERVAL_MINUTES) {
    return `Interval must total at least ${MIN_INTERVAL_MINUTES} minutes.`;
  }
  if (totalMinutes > MAX_INTERVAL_MINUTES) {
    return `Interval cannot be longer than ${MAX_INTERVAL_DAYS} days.`;
  }
  return null;
}
