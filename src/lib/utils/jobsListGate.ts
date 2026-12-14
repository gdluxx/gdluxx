/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { JobFilters } from '$lib/types/jobs';

/**
 * Decides which list responses may still change the Jobs list. viewVersion
 * changes with the filters or sort. requestId changes with every reset, so a
 * reset or load-more issued earlier can never touch the list again. Only a
 * successful load for the current view makes the list ready for selection.
 */
export interface ListGate {
  viewVersion: number;
  requestId: number;
  ready: boolean;
}

export interface ListToken {
  readonly viewVersion: number;
  readonly requestId: number;
}

export function createListGate(): ListGate {
  return { viewVersion: 0, requestId: 0, ready: false };
}

function tokenOf(gate: ListGate): ListToken {
  return { viewVersion: gate.viewVersion, requestId: gate.requestId };
}

export function isCurrent(gate: ListGate, token: ListToken): boolean {
  return gate.viewVersion === token.viewVersion && gate.requestId === token.requestId;
}

/** A filter, sort or navigation change has begun. */
export function beginViewChange(gate: ListGate): void {
  gate.viewVersion += 1;
  gate.requestId += 1;
  gate.ready = false;
}

/** The list was seeded from page data; a failed seed stays unready. */
export function seedGate(gate: ListGate, ok: boolean): void {
  beginViewChange(gate);
  gate.ready = ok;
}

/** A same-view reset keeps viewVersion, so selections made in this view survive. */
export function beginReset(gate: ListGate): ListToken {
  gate.requestId += 1;
  gate.ready = false;
  return tokenOf(gate);
}

/** Load-more appends to the current list, so it needs the list to be ready. */
export function beginLoadMore(gate: ListGate): ListToken | null {
  return gate.ready ? tokenOf(gate) : null;
}

/** Returns whether the response may be applied. A failed reset leaves the list unready. */
export function finishReset(gate: ListGate, token: ListToken, ok: boolean): boolean {
  if (!isCurrent(gate, token)) {
    return false;
  }
  gate.ready = ok;
  return true;
}

/** A token for a read that must be discarded if the list changes before it returns. */
export function readyToken(gate: ListGate): ListToken | null {
  return gate.ready ? tokenOf(gate) : null;
}

export function isReadyAndCurrent(gate: ListGate, token: ListToken): boolean {
  return gate.ready && isCurrent(gate, token);
}

export interface LiveRowChange {
  status?: boolean;
  startTime?: boolean;
  retryable?: boolean;
}

/** Whether a live change to a loaded row can change whether it still matches the filters. */
export function liveChangeAffectsMembership(filters: JobFilters, change: LiveRowChange): boolean {
  const filtersStatus = Boolean(filters.statuses?.length);
  const filtersTime = filters.from !== undefined || filters.to !== undefined;
  const filtersRetryable = Boolean(filters.retryable);
  return Boolean(
    (change.status && (filtersStatus || filtersRetryable)) ||
    (change.startTime && filtersTime) ||
    (change.retryable && filtersRetryable),
  );
}
