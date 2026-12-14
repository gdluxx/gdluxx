/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { JobStatus } from '$lib/types/jobs';

/** Shared by the Jobs list, GET /api/jobs/ids and the bulk delete schema. */
export const MAX_SELECTED_JOBS = 5000;

/** A job as it was when the user selected it. */
export interface SelectedJob {
  id: string;
  url: string;
  status: JobStatus;
  startTime: number;
}

export type JobSelectionMap = ReadonlyMap<string, SelectedJob>;

export type AddSelectionResult =
  | { ok: true; selection: JobSelectionMap; added: number }
  | { ok: false; reason: 'cap' };

export function toSelectedJob(job: SelectedJob): SelectedJob {
  return { id: job.id, url: job.url, status: job.status, startTime: job.startTime };
}

/**
 * All or nothing: when the new records would push the selection past the cap
 * nothing is added. Records already selected keep the status they were
 * captured with.
 */
export function addToSelection(
  selection: JobSelectionMap,
  records: readonly SelectedJob[],
  cap: number = MAX_SELECTED_JOBS,
): AddSelectionResult {
  const fresh = new Map<string, SelectedJob>();
  for (const record of records) {
    if (!selection.has(record.id) && !fresh.has(record.id)) {
      fresh.set(record.id, toSelectedJob(record));
    }
  }
  if (selection.size + fresh.size > cap) {
    return { ok: false, reason: 'cap' };
  }
  if (fresh.size === 0) {
    return { ok: true, selection, added: 0 };
  }
  return { ok: true, selection: new Map([...selection, ...fresh]), added: fresh.size };
}

export function removeFromSelection(
  selection: JobSelectionMap,
  ids: Iterable<string>,
): JobSelectionMap {
  let next: Map<string, SelectedJob> | undefined;
  for (const id of ids) {
    if ((next ?? selection).has(id)) {
      next ??= new Map(selection);
      next.delete(id);
    }
  }
  return next ?? selection;
}

export function allLoadedSelected(
  selection: JobSelectionMap,
  loaded: ReadonlyArray<{ id: string }>,
): boolean {
  return loaded.length > 0 && loaded.every((job) => selection.has(job.id));
}

/** Adds or removes only the loaded rows; selections outside them are kept. */
export function toggleLoadedRows(
  selection: JobSelectionMap,
  loaded: readonly SelectedJob[],
  cap: number = MAX_SELECTED_JOBS,
): AddSelectionResult {
  if (allLoadedSelected(selection, loaded)) {
    return {
      ok: true,
      selection: removeFromSelection(
        selection,
        loaded.map((job) => job.id),
      ),
      added: 0,
    };
  }
  return addToSelection(selection, loaded, cap);
}

export function toggleSelected(
  selection: JobSelectionMap,
  record: SelectedJob,
  cap: number = MAX_SELECTED_JOBS,
): AddSelectionResult {
  if (selection.has(record.id)) {
    return { ok: true, selection: removeFromSelection(selection, [record.id]), added: 0 };
  }
  return addToSelection(selection, [record], cap);
}

export function countAbsent(
  selection: JobSelectionMap,
  loaded: ReadonlyArray<{ id: string }>,
): number {
  const loadedIds = new Set(loaded.map((job) => job.id));
  let absent = 0;
  for (const id of selection.keys()) {
    if (!loadedIds.has(id)) {
      absent += 1;
    }
  }
  return absent;
}
