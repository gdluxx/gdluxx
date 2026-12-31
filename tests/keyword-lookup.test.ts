/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { dir } = vi.hoisted(() => ({ dir: { path: '' } }));
dir.path = mkdtempSync(join(tmpdir(), 'gdluxx-lookup-'));
const binFile = join(dir.path, 'gallery-dl.bin');
writeFileSync(binFile, '#!/bin/sh\n[ "$1" = quick ] && echo hello && exit 0\nexec sleep 60\n');
chmodSync(binFile, 0o755);

vi.mock('$lib/server/constants', () => ({
  PATHS: {
    get BIN_FILE() {
      return `${dir.path}/gallery-dl.bin`;
    },
  },
}));

const { LookupLimitError, LookupTimeoutError, runKeywordLookup, stopKeywordLookups } =
  await import('$lib/server/keywordLookup');

const caller = () => ({ signal: new AbortController().signal });

afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => {
  rmSync(dir.path, { recursive: true, force: true });
});

describe('keyword lookups', () => {
  test('returns what gallery-dl printed', async () => {
    expect(await runKeywordLookup(['quick'], caller())).toEqual({ stdout: 'hello\n', stderr: '' });
  });

  test('a fourth lookup is refused until the others are gone', async () => {
    const lookups = [1, 2, 3].map(() => runKeywordLookup(['slow'], caller()));
    const results = Promise.allSettled(lookups);
    await expect(runKeywordLookup(['quick'], caller())).rejects.toBeInstanceOf(LookupLimitError);

    stopKeywordLookups();
    expect((await results).every((result) => result.status === 'rejected')).toBe(true);
    await expect(runKeywordLookup(['quick'], caller())).resolves.toBeDefined();
  });

  test('stops when the browser hangs up', async () => {
    const abort = new AbortController();
    const aborted = runKeywordLookup(['slow'], { signal: abort.signal });
    abort.abort();
    await expect(aborted).rejects.toThrow();

    const socket = new EventEmitter() as Socket;
    const dropped = runKeywordLookup(['slow'], { ...caller(), socket });
    socket.emit('close');
    await expect(dropped).rejects.toThrow();
    expect(socket.listenerCount('close')).toBe(0);
  });

  test('a slow lookup times out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const lookup = runKeywordLookup(['slow'], caller());
    const result = expect(lookup).rejects.toBeInstanceOf(LookupTimeoutError);
    vi.advanceTimersByTime(30_000);
    await result;
  });
});
