/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { execFile, type ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';
import { PATHS } from '$lib/server/constants';
import { galleryDlEnv } from '$lib/server/galleryDlProcess';

const MAX_LOOKUPS = 3;
const LOOKUP_TIMEOUT_MS = 30_000;
const FORCE_KILL_MS = 2_000;
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;

export class LookupLimitError extends Error {
  constructor() {
    super('Too many lookups are running. Wait for one to finish and try again.');
    this.name = 'LookupLimitError';
  }
}

export class LookupTimeoutError extends Error {
  constructor() {
    super('Command timed out. Try again.');
    this.name = 'LookupTimeoutError';
  }
}

export interface LookupCaller {
  signal: AbortSignal;
  /** The abort signal stays quiet once the body's been read, so watch the socket too. */
  socket?: Socket;
}

const running = new Set<ChildProcess>();

function stop(child: ChildProcess): void {
  child.kill('SIGTERM');
  setTimeout(() => {
    if (running.has(child)) {
      child.kill('SIGKILL');
    }
  }, FORCE_KILL_MS).unref();
}

export function runKeywordLookup(
  args: string[],
  { signal, socket }: LookupCaller,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (running.size >= MAX_LOOKUPS) {
      reject(new LookupLimitError());
      return;
    }

    let timedOut = false;
    // The URL comes from the user, so never run this through a shell.
    const child = execFile(
      PATHS.BIN_FILE,
      args,
      { maxBuffer: MAX_OUTPUT_BYTES, env: galleryDlEnv() },
      (error, stdout, stderr) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', hangUp);
        socket?.removeListener('close', hangUp);
        running.delete(child);
        if (timedOut) {
          reject(new LookupTimeoutError());
        } else if (error) {
          reject(Object.assign(error, { stderr }));
        } else {
          resolve({ stdout, stderr });
        }
      },
    );
    running.add(child);

    const hangUp = () => stop(child);
    const timer = setTimeout(() => {
      timedOut = true;
      stop(child);
    }, LOOKUP_TIMEOUT_MS);

    signal.addEventListener('abort', hangUp, { once: true });
    socket?.once('close', hangUp);
    if (signal.aborted || socket?.destroyed) {
      hangUp();
    }
  });
}

export function stopKeywordLookups(): void {
  for (const child of running) {
    stop(child);
  }
}
