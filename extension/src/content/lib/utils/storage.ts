/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

const storage = typeof browser !== 'undefined' ? browser.storage.local : null;

export async function getValue<T>(key: string, fallback: T): Promise<T> {
  if (!storage) {
    // Return fallback if browser API is not available (for dev modal purposes)
    return fallback;
  }

  try {
    const result = await storage.get(key);
    return (result?.[key] ?? fallback) as T;
  } catch (error) {
    console.error('Failed to read from storage', error);
    return fallback;
  }
}

export async function setValue<T>(key: string, value: T): Promise<void> {
  if (!storage) {
    // No-op if browser API is not available (for dev modal purposes)
    return;
  }

  try {
    await storage.set({ [key]: value });
  } catch (error) {
    console.error('Failed to write to storage', error);
    throw error;
  }
}

export async function readValues(keys: string[]): Promise<Record<string, unknown>> {
  if (!storage) {
    // Behaves like empty storage if the browser API is not available - dev modal
    return {};
  }

  return await storage.get(keys);
}

export type StoredRead<T> =
  | { state: 'absent' }
  | { state: 'valid'; value: T }
  | { state: 'malformed' }
  | { state: 'failed'; error: unknown };

/** `parse` returns null for a shape it doesn't recognize. */
export async function readStored<T>(
  key: string,
  parse: (value: unknown) => T | null,
): Promise<StoredRead<T>> {
  try {
    const stored = (await readValues([key]))[key];
    if (stored === undefined || stored === null) return { state: 'absent' };
    const value = parse(stored);
    return value === null ? { state: 'malformed' } : { state: 'valid', value };
  } catch (error) {
    return { state: 'failed', error };
  }
}

/** Throws unless the key is absent or valid, so a bad read can't be saved back as empty data. */
export async function readForUpdate<T>(
  key: string,
  parse: (value: unknown) => T | null,
  fallback: T,
): Promise<T> {
  const read = await readStored(key, parse);
  if (read.state === 'valid') return read.value;
  if (read.state === 'absent') return fallback;
  throw new Error(
    `Stored data for "${key}" is ${read.state === 'failed' ? 'unavailable' : 'damaged'}`,
    {
      cause: read.state === 'failed' ? read.error : undefined,
    },
  );
}

export async function setValues(items: Record<string, unknown>): Promise<void> {
  if (!storage) {
    // No-op - dev modal
    return;
  }

  try {
    await storage.set(items);
  } catch (error) {
    console.error('Failed to write to storage', error);
    throw error;
  }
}

export async function removeValue(key: string): Promise<void> {
  if (!storage) {
    // No-op - dev modal
    return;
  }

  try {
    await storage.remove(key);
  } catch (error) {
    console.error('Failed to remove storage key', error);
    throw error;
  }
}
