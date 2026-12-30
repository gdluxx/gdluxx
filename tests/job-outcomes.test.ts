/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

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

const { jobManager } = await import('$lib/server/jobs/jobManager');
const { jobQueue } = await import('$lib/server/jobs/jobQueue');
const { readJobById, readJobOutputs } = await import('$lib/server/jobs/jobsManager');
const { buildQueuedExecution } = await import('$lib/server/jobs/queuedExecution');

async function runningJob(): Promise<string> {
  const url = 'https://example.test/a';
  const id = await jobManager.createQueuedJob(
    url,
    buildQueuedExecution({ kind: 'single', url, cliArgs: [] }, 'restricted'),
    { kind: 'web' },
  );
  db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(id);
  jobManager.markQueuedJobRunning(id, Date.now());
  return id;
}

function breakCompletionWrites(): void {
  db.exec(`CREATE TRIGGER broken BEFORE UPDATE OF status ON jobs
           BEGIN SELECT RAISE(ABORT, 'disk is full'); END`);
}

function fixCompletionWrites(): void {
  db.exec('DROP TRIGGER IF EXISTS broken');
}

function fakeController() {
  const sent: string[] = [];
  const close = vi.fn();
  const controller = {
    enqueue: (chunk: Uint8Array) => void sent.push(new TextDecoder().decode(chunk)),
    close,
  } as unknown as ReadableStreamDefaultController<Uint8Array>;
  return { controller, sent, close };
}

beforeEach(async () => {
  await jobManager.whenReady();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fixCompletionWrites();
  const rows = db.prepare('SELECT id FROM jobs').all() as Array<{ id: string }>;
  await jobManager.deleteJobs(rows.map((row) => row.id));
});

describe('completing a job', () => {
  test('a nonzero exit is an error that can be retried', async () => {
    const id = await runningJob();
    await jobManager.addOutput(id, 'stdout', '✔ /downloads/a.jpg\r\n');
    await jobManager.completeJob(id, 137);

    expect(readJobById(id)).toMatchObject({
      status: 'error',
      exitCode: 137,
      downloadCount: 1,
      retryable: true,
    });
  });

  test('nothing is announced or freed while the row cannot be saved, then it catches up', async () => {
    vi.useFakeTimers();
    const id = await runningJob();
    const { controller, sent, close } = fakeController();
    await jobManager.addSubscriber(id, controller);
    const capacityChanged = vi.spyOn(jobQueue, 'capacityChanged');

    breakCompletionWrites();
    await jobManager.completeJob(id, 0);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(close).not.toHaveBeenCalled();
    expect(capacityChanged).not.toHaveBeenCalled();
    expect((await jobManager.getJob(id))?.status).toBe('running');
    expect(readJobById(id)?.status).toBe('running');

    fixCompletionWrites();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(readJobById(id)).toMatchObject({ status: 'no_action', exitCode: 0 });
    expect(sent.at(-1)).toContain('event: close');
    expect(close).toHaveBeenCalledTimes(1);
    expect(capacityChanged).toHaveBeenCalledTimes(1);
  });

  test('a single failed write is retried right away', async () => {
    const id = await runningJob();
    const realPrepare = db.prepare.bind(db);
    let failures = 0;
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (failures === 0 && sql.includes('exitCode = ?')) {
        failures++;
        throw new Error('database is locked');
      }
      return realPrepare(sql);
    }) as typeof db.prepare);

    await jobManager.completeJob(id, 0);

    expect(failures).toBe(1);
    expect(readJobById(id)?.status).toBe('no_action');
  });

  test('a later failure report cannot replace an unsaved completion', async () => {
    vi.useFakeTimers();
    const id = await runningJob();
    breakCompletionWrites();
    await jobManager.completeJob(id, 0);
    await jobManager.failJob(id, 'too late');
    fixCompletionWrites();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(readJobById(id)?.status).toBe('no_action');
    expect(readJobOutputs(id)).toEqual([]);
  });

  test('a job deleted while unsaved stays deleted', async () => {
    vi.useFakeTimers();
    const id = await runningJob();
    breakCompletionWrites();
    await jobManager.completeJob(id, 0);
    fixCompletionWrites();
    expect(await jobManager.deleteJob(id)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await jobManager.getJob(id)).toBeUndefined();
  });
});

describe('job output', () => {
  test('replays the newest lines in order, including ones with the same timestamp', async () => {
    const id = await runningJob();
    const insert = db.prepare(
      "INSERT INTO job_outputs (jobId, type, data, timestamp) VALUES (?, 'stdout', ?, ?)",
    );
    db.transaction(() => {
      for (let line = 1; line <= 10_001; line++) {
        insert.run(id, String(line), Math.floor(line / 10));
      }
    })();

    const lines = readJobOutputs(id).map((output) => Number(output.data));
    expect(lines).toEqual(Array.from({ length: 10_000 }, (_, index) => index + 2));
  });

  test('counts lines split across chunks once', async () => {
    const id = await runningJob();
    for (const chunk of ['\x1b[1;3', '2m✔', ' /a.jpg\x1b[0m\r', '\n#', ' /b.jpg\r\n']) {
      await jobManager.addOutput(id, 'stdout', chunk);
    }

    expect(await jobManager.getJob(id)).toMatchObject({ downloadCount: 1, skipCount: 1 });
  });

  test('counts a finished line drawn over its progress line', async () => {
    const id = await runningJob();
    await jobManager.addOutput(id, 'stdout', '  /a.jpg');
    await jobManager.addOutput(id, 'stdout', '\r 1.2MB 3MB/s ');
    await jobManager.addOutput(id, 'stdout', '\r\x1b[1;32m✔ /a.jpg\x1b[0m\r\n');

    expect((await jobManager.getJob(id))?.downloadCount).toBe(1);
  });

  test('counts a last line that never got a line break', async () => {
    const id = await runningJob();
    await jobManager.addOutput(id, 'stdout', '✔ /a.jpg');
    await jobManager.completeJob(id, 0);

    expect(readJobById(id)).toMatchObject({ status: 'success', downloadCount: 1 });
  });

  test('saves counts only when they change', async () => {
    const id = await runningJob();
    const prepare = vi.spyOn(db, 'prepare');
    const countWrites = () =>
      prepare.mock.calls.filter(([sql]) => sql.includes('downloadCount = ?')).length;

    await jobManager.addOutput(id, 'stdout', 'just chatting\n');
    expect(countWrites()).toBe(0);
    await jobManager.addOutput(id, 'stdout', '✔ /a.jpg\n');
    expect(countWrites()).toBe(1);
  });
});
