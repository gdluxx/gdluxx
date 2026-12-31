/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { SHUTDOWN_TIMEOUT_SECONDS } from '$lib/server/constants';
import { serverLogger as logger } from '$lib/server/logger';
import { readInteger } from '$lib/server/jobs/jobQueueConfig';

export function resolveShutdownTimeout(env: Record<string, string | undefined>): {
  timeoutMs: number;
  warnings: string[];
} {
  const warnings: string[] = [];
  const seconds =
    readInteger(env, 'GDLUXX_SHUTDOWN_TIMEOUT_SECONDS', SHUTDOWN_TIMEOUT_SECONDS, warnings) ??
    SHUTDOWN_TIMEOUT_SECONDS.DEFAULT;
  return { timeoutMs: seconds * 1000, warnings };
}

export function onShutdownSignal(
  timeoutMs: number,
  cleanUp: (deadline: number) => Promise<void>,
): void {
  let started = false;

  async function shutDown(signal: NodeJS.Signals): Promise<void> {
    if (started) {
      return;
    }
    started = true;
    const deadline = Date.now() + timeoutMs;
    // The dev server counts on Ctrl+C just killing it, and our listener turns that off.
    const nobodyElseStops = process.listenerCount(signal) === 0;
    logger.info(`Got ${signal}, shutting down`);

    try {
      await cleanUp(deadline);
    } catch (error) {
      logger.error('Shutdown cleanup failed:', error);
    }
    if (nobodyElseStops) {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), Math.max(0, deadline - Date.now())).unref();
  }

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => void shutDown(signal));
  }
}
