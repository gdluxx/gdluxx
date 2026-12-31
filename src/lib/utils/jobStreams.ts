/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { isActiveJobStatus, type JobStatus } from '$lib/types/jobs';

interface StreamCandidate {
  id: string;
  status: JobStatus;
  isVisible: boolean;
}

export function pickStreamedJobs(jobs: readonly StreamCandidate[], limit: number): string[] {
  return jobs
    .filter((job) => job.isVisible && isActiveJobStatus(job.status))
    .slice(-limit)
    .map((job) => job.id);
}

function statusRank(status: JobStatus): number {
  if (status === 'waiting') {
    return 0;
  }
  return status === 'running' ? 1 : 2;
}

/** Jobs only move forward, so a step back means the response is old news. */
export function isOutdatedStatus(current: JobStatus, incoming: JobStatus): boolean {
  return statusRank(incoming) < statusRank(current);
}

/** Running jobs always make the cut, waiting ones take turns when there's too many. */
export function pickPollBatch(
  running: readonly string[],
  waiting: readonly string[],
  limit: number,
  offset: number,
): { ids: string[]; nextOffset: number } {
  const first = running.slice(0, limit);
  const room = limit - first.length;
  if (waiting.length <= room) {
    return { ids: [...first, ...waiting], nextOffset: 0 };
  }
  const start = offset % waiting.length;
  const turn = [...waiting.slice(start), ...waiting.slice(0, start)].slice(0, room);
  return { ids: [...first, ...turn], nextOffset: start + room };
}
