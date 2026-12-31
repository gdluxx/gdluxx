/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { IPty } from '@homebridge/node-pty-prebuilt-multiarch';

const { db } = await vi.hoisted(async () => {
  const { default: Database } = await import('better-sqlite3');
  const { readFileSync } = await import('node:fs');
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(readFileSync(new URL('../src/lib/server/schema.sql', import.meta.url), 'utf8'));
  return { db: database };
});

vi.mock('$lib/server/database', () => ({
  openDatabase: () => db,
  getSharedDatabase: () => db,
}));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
const { createJobQueue } = await import('$lib/server/jobs/jobQueue');
const { readJobById, readJobOutputs } = await import('$lib/server/jobs/jobsManager');
const { resolveExitCode } = await import('$lib/server/jobs/galleryDlExit');
const { resolveShutdownTimeout } = await import('$lib/server/shutdown');

let { jobManager } = await import('$lib/server/jobs/jobManager');

async function runningJob(): Promise<string> {
  const url = 'https://example.test/a';
  const id = await jobManager.createQueuedJob(
    url,
    { version: 1, policy: 'restricted', kind: 'single', url, cliArgs: [] },
    { kind: 'web' },
  );
  db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(id);
  jobManager.markQueuedJobRunning(id, Date.now());
  return id;
}

async function attachShell(id: string, script: string): Promise<IPty> {
  const pty = spawn('sh', ['-c', `${script}; echo ready; while :; do sleep 0.05; done`], {});
  const ready = new Promise<void>((resolve) => {
    pty.onData((data) => data.includes('ready') && resolve());
  });
  pty.onExit(({ exitCode, signal }) => {
    void jobManager.completeJob(id, resolveExitCode(exitCode, signal));
  });
  await ready;
  await jobManager.setJobProcess(id, pty);
  return pty;
}

beforeEach(async () => {
  db.exec('DELETE FROM jobs');
  vi.resetModules();
  ({ jobManager } = await import('$lib/server/jobs/jobManager'));
  await jobManager.whenReady();
});

describe('shutting down', () => {
  test('running jobs stop, streams close and the jobs can be retried', async () => {
    const id = await runningJob();
    await attachShell(id, ':');
    const close = vi.fn();
    const controller = {
      enqueue: vi.fn(),
      close,
    } as unknown as ReadableStreamDefaultController<Uint8Array>;
    await jobManager.addSubscriber(id, controller);

    await jobManager.shutdown(Date.now() + 5000);

    expect(close).toHaveBeenCalled();
    expect(readJobById(id)).toMatchObject({ status: 'error', exitCode: 143, retryable: true });
    expect(readJobOutputs(id).at(-1)?.data).toBe('Job was interrupted by server shutdown');
  });

  test('a job that ignores the first signal gets killed before the deadline', async () => {
    const id = await runningJob();
    await attachShell(id, "trap '' TERM");
    const deadline = Date.now() + 1000;

    await jobManager.shutdown(deadline);

    expect(Date.now()).toBeLessThan(deadline + 200);
    expect(readJobById(id)).toMatchObject({ status: 'error', exitCode: 137, retryable: true });
  });

  test('a job that never exits is still saved as failed', async () => {
    const id = await runningJob();
    const kill = vi.fn();
    await jobManager.setJobProcess(id, { kill } as unknown as IPty);

    await jobManager.shutdown(Date.now() + 200);

    expect(kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
    expect(readJobById(id)).toMatchObject({ status: 'error', retryable: true });
  });

  test('a job caught while starting is stopped as soon as it has a process', async () => {
    const id = await runningJob();
    const kill = vi.fn(() => void jobManager.completeJob(id, 143));
    const done = jobManager.shutdown(Date.now() + 5000);
    await jobManager.setJobProcess(id, { kill } as unknown as IPty);
    await done;

    expect(kill).toHaveBeenCalledWith('SIGTERM');
    expect(readJobById(id)?.status).toBe('error');
  });

  test('a stopped queue leaves waiting jobs alone', async () => {
    const queue = createJobQueue(
      { maxConcurrent: 5, maxConcurrentPerHost: null, sameHostDelayMs: 0 },
      'restricted',
    );
    const start = vi.fn(async () => undefined);
    queue.registerHandlers({ start, fail: vi.fn(async () => undefined) });
    queue.stop();
    queue.markReady();
    const url = 'https://example.test/a';
    const id = await jobManager.createQueuedJob(
      url,
      { version: 1, policy: 'restricted', kind: 'single', url, cliArgs: [] },
      { kind: 'web' },
    );
    queue.capacityChanged();

    expect(start).not.toHaveBeenCalled();
    expect(readJobById(id)?.status).toBe('waiting');
  });

  test('the timeout defaults to 8 seconds and ignores junk', () => {
    expect(resolveShutdownTimeout({})).toEqual({ timeoutMs: 8000, warnings: [] });
    const env = (value: string) => ({ GDLUXX_SHUTDOWN_TIMEOUT_SECONDS: value });
    expect(resolveShutdownTimeout(env('30')).timeoutMs).toBe(30_000);
    const bad = resolveShutdownTimeout(env('soon'));
    expect(bad.timeoutMs).toBe(8000);
    expect(bad.warnings).toHaveLength(1);
  });
});
