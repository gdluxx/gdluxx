/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { ActiveExtractionConfig } from '#src/content/types';

export interface ConfigChange {
  sourceId: string;
  host: string;
  revision: number;
  config: ActiveExtractionConfig;
}

type ConfigChangeListener = (change: ConfigChange) => void;

const listeners = new Set<ConfigChangeListener>();
let nextId = 0;
let revision = 0;

export function createSyncId(): string {
  nextId += 1;
  return `sync_${Date.now()}_${nextId}`;
}

/** Shared by every store on the page, so edits can be ordered across them. */
export function nextRevision(): number {
  revision += 1;
  return revision;
}

export function publishExtractionConfigChange(change: ConfigChange): void {
  for (const cb of listeners) cb(change);
}

export function subscribeExtractionConfigChange(cb: ConfigChangeListener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
