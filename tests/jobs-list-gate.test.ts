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
import {
  beginLoadMore,
  beginReset,
  beginViewChange,
  createListGate,
  finishReset,
  isCurrent,
  isReadyAndCurrent,
  liveChangeAffectsMembership,
  readyToken,
  seedGate,
} from '$lib/utils/jobsListGate';

describe('seeding', () => {
  test('a successful seed is ready', () => {
    const gate = createListGate();
    seedGate(gate, true);
    expect(gate.ready).toBe(true);
  });

  test('an empty successful seed is still ready', () => {
    const gate = createListGate();
    seedGate(gate, true);
    expect(beginLoadMore(gate)).not.toBeNull();
  });

  test('a failed seed is unready and refuses load-more', () => {
    const gate = createListGate();
    seedGate(gate, false);
    expect(gate.ready).toBe(false);
    expect(beginLoadMore(gate)).toBeNull();
    expect(readyToken(gate)).toBeNull();
  });

  test('seeding invalidates outstanding resets and load-mores', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const loadMore = beginLoadMore(gate)!;
    const reset = beginReset(gate);
    seedGate(gate, true);
    expect(isCurrent(gate, loadMore)).toBe(false);
    expect(finishReset(gate, reset, true)).toBe(false);
  });
});

describe('same-view reloads', () => {
  test('keep the view version, go unready, and become ready on success', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const view = gate.viewVersion;
    const token = beginReset(gate);
    expect(gate.ready).toBe(false);
    expect(gate.viewVersion).toBe(view);
    expect(finishReset(gate, token, true)).toBe(true);
    expect(gate.ready).toBe(true);
  });

  test('a failed reload stays unready', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const token = beginReset(gate);
    expect(finishReset(gate, token, false)).toBe(true);
    expect(gate.ready).toBe(false);
    expect(beginLoadMore(gate)).toBeNull();
  });

  test('only the newest reset applies', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const first = beginReset(gate);
    const second = beginReset(gate);
    expect(finishReset(gate, first, true)).toBe(false);
    expect(gate.ready).toBe(false);
    expect(finishReset(gate, second, true)).toBe(true);
  });

  test('a reset invalidates an outstanding load-more', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const loadMore = beginLoadMore(gate)!;
    beginReset(gate);
    expect(isCurrent(gate, loadMore)).toBe(false);
  });
});

describe('switching views', () => {
  test('view A responses cannot touch view B, even when A finishes last', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const aLoadMore = beginLoadMore(gate)!;
    beginViewChange(gate);
    const aReset = beginReset(gate);

    seedGate(gate, true);
    const bReady = gate.ready;

    expect(finishReset(gate, aReset, false)).toBe(false);
    expect(isCurrent(gate, aLoadMore)).toBe(false);
    expect(gate.ready).toBe(bReady);
  });

  test('switching away and back does not revive the old view tokens', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const old = readyToken(gate)!;
    beginViewChange(gate);
    seedGate(gate, true);
    beginViewChange(gate);
    seedGate(gate, true);
    expect(isReadyAndCurrent(gate, old)).toBe(false);
  });

  test('a view change marks the list unready immediately', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const token = readyToken(gate)!;
    beginViewChange(gate);
    expect(gate.ready).toBe(false);
    expect(isReadyAndCurrent(gate, token)).toBe(false);
  });
});

describe('live updates', () => {
  test('a response issued before an invalidating update cannot restore readiness', () => {
    const gate = createListGate();
    seedGate(gate, true);
    const before = beginReset(gate);
    beginReset(gate);
    expect(finishReset(gate, before, true)).toBe(false);
    expect(gate.ready).toBe(false);
  });

  test.each([
    [{ statuses: ['running' as const] }, { status: true }, true],
    [{ retryable: true }, { status: true }, true],
    [{ retryable: true }, { retryable: true }, true],
    [{ from: 1 }, { startTime: true }, true],
    [{ to: 1 }, { startTime: true }, true],
    [{}, { status: true, startTime: true, retryable: true }, false],
    [{ q: 'pixiv' }, { status: true }, false],
    [{ statuses: ['running' as const] }, { startTime: true }, false],
    [{ from: 1 }, { status: true }, false],
  ])('filters %o with change %o affect membership: %s', (filters, change, expected) => {
    expect(liveChangeAffectsMembership(filters, change)).toBe(expected);
  });
});
