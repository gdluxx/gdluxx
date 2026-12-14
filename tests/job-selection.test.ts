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
import type { JobListItem, JobStatus } from '$lib/types/jobs';
import {
  addToSelection,
  allLoadedSelected,
  countAbsent,
  removeFromSelection,
  toSelectedJob,
  toggleLoadedRows,
  toggleSelected,
  type JobSelectionMap,
  type SelectedJob,
} from '$lib/utils/jobSelection';

function record(id: string, status: JobStatus = 'success'): SelectedJob {
  return { id, url: `https://example.test/${id}`, status, startTime: 1 };
}

function selectionOf(...records: SelectedJob[]): JobSelectionMap {
  return new Map(records.map((item) => [item.id, item]));
}

function added(result: ReturnType<typeof addToSelection>): JobSelectionMap {
  if (!result.ok) {
    throw new Error('expected the addition to succeed');
  }
  return result.selection;
}

describe('loaded-rows toggle', () => {
  test('selecting loaded rows keeps unloaded selections', () => {
    const offPage = record('off-page');
    const next = added(toggleLoadedRows(selectionOf(offPage), [record('a'), record('b')]));
    expect([...next.keys()].sort()).toEqual(['a', 'b', 'off-page']);
  });

  test('deselecting loaded rows keeps unloaded selections', () => {
    const loaded = [record('a'), record('b')];
    const next = added(toggleLoadedRows(selectionOf(record('off-page'), ...loaded), loaded));
    expect([...next.keys()]).toEqual(['off-page']);
  });

  test('is checked only when every loaded row is selected', () => {
    const loaded = [record('a'), record('b')];
    expect(allLoadedSelected(selectionOf(record('a')), loaded)).toBe(false);
    expect(allLoadedSelected(selectionOf(...loaded), loaded)).toBe(true);
    expect(allLoadedSelected(selectionOf(record('a')), [])).toBe(false);
  });

  test('a partial loaded selection is completed, not cleared', () => {
    const loaded = [record('a'), record('b')];
    const next = added(toggleLoadedRows(selectionOf(record('a')), loaded));
    expect(next.size).toBe(2);
  });
});

describe('the cap', () => {
  test('an over-cap addition changes nothing', () => {
    const start = selectionOf(record('a'), record('b'));
    const result = addToSelection(start, [record('c'), record('d')], 3);
    expect(result).toEqual({ ok: false, reason: 'cap' });
    expect([...start.keys()]).toEqual(['a', 'b']);
  });

  test('already-selected rows do not count against the cap', () => {
    const start = selectionOf(record('a'), record('b'));
    expect(addToSelection(start, [record('a'), record('c')], 3).ok).toBe(true);
  });

  test('a single toggle past the cap is refused', () => {
    expect(toggleSelected(selectionOf(record('a')), record('b'), 1).ok).toBe(false);
  });
});

describe('captured records', () => {
  test('keep the status and ID they were selected with when live rows change', () => {
    const row: JobListItem = {
      id: 'live',
      url: 'https://example.test/live',
      status: 'waiting',
      startTime: 1,
      downloadCount: 0,
      skipCount: 0,
      retryable: false,
    };
    const selection = added(addToSelection(new Map(), [toSelectedJob(row)]));
    row.status = 'running';
    row.startTime = 2;

    const again = added(addToSelection(selection, [toSelectedJob(row)]));

    expect(again.get('live')).toEqual({
      id: 'live',
      url: 'https://example.test/live',
      status: 'waiting',
      startTime: 1,
    });
  });

  test('toSelectedJob copies only the identifying fields', () => {
    expect(
      Object.keys(toSelectedJob({ ...record('x'), retryable: true } as SelectedJob)).sort(),
    ).toEqual(['id', 'startTime', 'status', 'url']);
  });
});

describe('removal and absence', () => {
  test('removing known-deleted IDs leaves the rest', () => {
    const next = removeFromSelection(selectionOf(record('a'), record('b')), ['a', 'missing']);
    expect([...next.keys()]).toEqual(['b']);
  });

  test('removing nothing returns the same selection', () => {
    const start = selectionOf(record('a'));
    expect(removeFromSelection(start, ['missing'])).toBe(start);
  });

  test('counts selections absent from the loaded rows', () => {
    expect(countAbsent(selectionOf(record('a'), record('b')), [record('a')])).toBe(1);
  });
});
