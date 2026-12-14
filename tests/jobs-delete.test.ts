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
import type { IPty } from '@homebridge/node-pty-prebuilt-multiarch';
import type { SelectedJob } from '$lib/utils/jobSelection';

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
const jobsRoute = await import('../src/routes/api/jobs/+server');
const { GET: selectionRoute } = await import('../src/routes/api/jobs/ids/+server');
const { DELETE: deleteOneRoute } = await import('../src/routes/api/command/job/[jobId]/+server');

let createdAt = 0;

function insertJob(id: string, options: { url?: string; status?: string } = {}): void {
  createdAt += 1;
  db.prepare(
    `INSERT INTO jobs (id, url, status, startTime, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    options.url ?? `https://example.test/${id}`,
    options.status ?? 'success',
    createdAt,
    createdAt,
    createdAt,
  );
}

function setStatus(id: string, status: string): void {
  db.prepare('UPDATE jobs SET status = ? WHERE id = ?').run(status, id);
}

function rowExists(id: string): boolean {
  return db.prepare('SELECT 1 FROM jobs WHERE id = ?').get(id) !== undefined;
}

function remainingIds(): string[] {
  return (db.prepare('SELECT id FROM jobs ORDER BY id').all() as Array<{ id: string }>).map(
    (row) => row.id,
  );
}

function failDeletesOf(id: string): void {
  db.exec(`CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON jobs WHEN OLD.id = '${id}'
           BEGIN SELECT RAISE(ABORT, 'simulated delete failure'); END;`);
}

const locals = { user: { id: 'test-user' } };

function deleteRequest(body: unknown) {
  return {
    request: new Request('http://localhost/api/jobs', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    locals,
  } as unknown as Parameters<typeof jobsRoute.DELETE>[0];
}

function getRequest<T>(path: string): T {
  return { url: new URL(`http://localhost${path}`), locals } as T;
}

function selectionRequest(query: string) {
  return getRequest<Parameters<typeof selectionRoute>[0]>(`/api/jobs/ids${query}`);
}

function deleteOneRequest(jobId: string) {
  return {
    params: { jobId },
    request: new Request(`http://localhost/api/command/job/${jobId}`, { method: 'DELETE' }),
    locals,
  } as unknown as Parameters<typeof deleteOneRoute>[0];
}

async function select(query: string): Promise<SelectedJob[]> {
  const response = await selectionRoute(selectionRequest(query));
  const body = await response.json();
  expect(response.status).toBe(200);
  return body.data.jobs;
}

async function bulkDelete(ids: string[]): Promise<{ status: number; body: Record<string, any> }> {
  const response = await jobsRoute.DELETE(deleteRequest({ ids }));
  return { status: response.status, body: await response.json() };
}

interface RunningFixture {
  id: string;
  kill: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  rowExistedAtKill: boolean[];
}

async function runningJob(url: string): Promise<RunningFixture> {
  const id = await jobManager.createQueuedJob(
    url,
    { version: 1, policy: 'restricted', kind: 'single', url, cliArgs: [] },
    { kind: 'web' },
  );
  const startTime = Date.now();
  db.prepare("UPDATE jobs SET status = 'running', startTime = ? WHERE id = ?").run(startTime, id);
  expect(jobManager.markQueuedJobRunning(id, startTime)).toBe(true);

  const rowExistedAtKill: boolean[] = [];
  const kill = vi.fn(() => {
    rowExistedAtKill.push(rowExists(id));
  });
  expect(await jobManager.setJobProcess(id, { kill, pid: 1 } as unknown as IPty)).toBe(true);
  const close = vi.fn();
  await jobManager.addSubscriber(id, {
    enqueue: vi.fn(),
    close,
  } as unknown as ReadableStreamDefaultController<Uint8Array>);
  return { id, kill, close, rowExistedAtKill };
}

beforeEach(async () => {
  await jobManager.whenReady();
});

afterEach(async () => {
  vi.restoreAllMocks();
  db.exec('DROP TRIGGER IF EXISTS fail_delete;');
  await jobManager.deleteJobs(remainingIds());
});

describe('GET /api/jobs/ids', () => {
  test('captures the matching set as the server reads it', async () => {
    insertJob('a', { url: 'https://pixiv.test/a', status: 'error' });
    insertJob('b', { url: 'https://pixiv.test/b', status: 'error' });
    insertJob('c', { url: 'https://pixiv.test/c', status: 'success' });

    const first = await select('?q=pixiv&status=error');
    expect(first.map((job) => job.id).sort()).toEqual(['a', 'b']);

    // Same count, different members.
    setStatus('b', 'success');
    setStatus('c', 'error');
    const captured = await select('?q=pixiv&status=error');
    expect(captured.map((job) => job.id).sort()).toEqual(['a', 'c']);
    expect(captured.find((job) => job.id === 'c')).toMatchObject({
      url: 'https://pixiv.test/c',
      status: 'error',
    });

    // Membership changes again after capture, including a new waiting job
    // that later becomes a match.
    insertJob('w', { url: 'https://pixiv.test/w', status: 'waiting' });
    setStatus('w', 'error');
    setStatus('a', 'success');

    const { status, body } = await bulkDelete(captured.map((job) => job.id));

    expect(status).toBe(200);
    expect(body.data).toEqual({ deletedCount: 2 });
    expect(remainingIds()).toEqual(['b', 'w']);
  });

  test('an empty query selects from every job', async () => {
    insertJob('a');
    insertJob('b');

    expect((await select('')).map((job) => job.id).sort()).toEqual(['a', 'b']);
  });

  test('sets no-store', async () => {
    const response = await selectionRoute(selectionRequest(''));
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  test('above the cap responds 400 with the total and no jobs', async () => {
    const insert = db.prepare(
      `INSERT INTO jobs (id, url, status, startTime, createdAt, updatedAt)
       VALUES (?, 'https://bulk.test', 'success', ?, ?, ?)`,
    );
    db.transaction(() => {
      for (let i = 0; i < 5001; i += 1) {
        insert.run(`bulk-${i}`, i, i, i);
      }
    })();

    const response = await selectionRoute(selectionRequest(''));
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.data).toBeUndefined();
    expect(body.error).toBe(
      '5,001 jobs match. Narrow the filters to 5,000 or fewer to select them.',
    );
  });

  test.each([
    ['an invalid status', '?status=nope'],
    ['a mixed status list', '?status=error,nope'],
    ['an unknown parameter', '?bogus=1'],
    ['a list-only parameter', '?limit=10'],
    ['a repeated parameter', '?q=a&q=b'],
    ['an empty date', '?from='],
    ['a whitespace date', '?to=%20%20'],
    ['a non-digit date', '?from=12abc'],
  ])('rejects %s', async (_label, query) => {
    const response = await selectionRoute(selectionRequest(query));
    expect(response.status).toBe(400);
  });

  test('accepts a digit string date', async () => {
    insertJob('a');
    expect((await select('?from=0')).map((job) => job.id)).toEqual(['a']);
  });

  test('a database failure returns an error', async () => {
    insertJob('a');
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.includes('SELECT id, url, status, startTime')) {
        throw new Error('disk I/O error');
      }
      return prepare(sql);
    }) as typeof db.prepare);

    const response = await selectionRoute(selectionRequest(''));

    expect(response.status).toBe(500);
    expect((await response.json()).success).toBe(false);
  });
});

describe('GET /api/jobs', () => {
  function listRequest(query = '') {
    return getRequest<Parameters<typeof jobsRoute.GET>[0]>(`/api/jobs${query}`);
  }

  test('a successful empty result is still a success', async () => {
    const response = await jobsRoute.GET(listRequest());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ jobs: [], total: 0 });
  });

  test.each([
    ['page', /LIMIT \? OFFSET \?/],
    ['count', /^SELECT COUNT\(\*\) as count FROM jobs/],
    ['facets', /GROUP BY status/],
  ])('a %s read failure returns an error', async (_label, pattern) => {
    insertJob('a');
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (pattern.test(sql.trim())) {
        throw new Error('disk I/O error');
      }
      return prepare(sql);
    }) as typeof db.prepare);

    const response = await jobsRoute.GET(listRequest());

    expect(response.status).toBe(500);
    expect((await response.json()).success).toBe(false);
  });

  test.each(['?from=', '?to=%20', '?from=null'])('rejects the date in %s', async (query) => {
    const response = await jobsRoute.GET(listRequest(query));
    expect(response.status).toBe(400);
  });

  test('accepts a digit string date', async () => {
    insertJob('a');
    const response = await jobsRoute.GET(listRequest('?from=0&to=99999999999'));
    expect(response.status).toBe(200);
  });
});

describe('DELETE /api/jobs', () => {
  test('missing IDs lower the count', async () => {
    insertJob('a');
    insertJob('b');

    const { body } = await bulkDelete(['a', 'gone', 'b', 'a']);

    expect(body.data).toEqual({ deletedCount: 2 });
    expect(remainingIds()).toEqual([]);
  });

  test('an ID whose row is already gone does not stop its process', async () => {
    const job = await runningJob('https://example.test/orphan');
    db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);

    const { body } = await bulkDelete([job.id]);

    expect(body.data).toEqual({ deletedCount: 0 });
    expect(job.kill).not.toHaveBeenCalled();
    expect(job.close).not.toHaveBeenCalled();
  });

  test('stops a running job only after the deletion commits', async () => {
    const job = await runningJob('https://example.test/running');
    insertJob('other');

    const { body } = await bulkDelete([job.id]);

    expect(body.data).toEqual({ deletedCount: 1 });
    expect(job.kill).toHaveBeenCalledTimes(1);
    expect(job.rowExistedAtKill).toEqual([false]);
    expect(job.close).toHaveBeenCalled();
    expect(await jobManager.getJob(job.id)).toBeUndefined();
    expect(remainingIds()).toEqual(['other']);
  });

  test('a job deleted while starting cannot attach its process', async () => {
    const id = await jobManager.createQueuedJob(
      'https://example.test/starting',
      {
        version: 1,
        policy: 'restricted',
        kind: 'single',
        url: 'https://example.test/starting',
        cliArgs: [],
      },
      { kind: 'web' },
    );

    await bulkDelete([id]);

    expect(await jobManager.setJobProcess(id, { kill: vi.fn() } as unknown as IPty)).toBe(false);
  });

  test('a failure in a later chunk rolls back every chunk and stops nothing', async () => {
    const job = await runningJob('https://example.test/running');
    const fillers = Array.from({ length: 600 }, (_, i) => `filler-${String(i).padStart(3, '0')}`);
    for (const id of fillers) {
      insertJob(id);
    }
    failDeletesOf('filler-599');
    const before = remainingIds();
    const inMemory = await jobManager.getJob(job.id);

    const { status, body } = await bulkDelete([job.id, ...fillers]);

    expect(status).toBe(500);
    expect(body.success).toBe(false);
    expect(remainingIds()).toEqual(before);
    expect(await jobManager.getJob(job.id)).toBe(inMemory);
    expect(job.kill).not.toHaveBeenCalled();
    expect(job.close).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/command/job/[jobId]', () => {
  test('deletes the job and stops its process after the commit', async () => {
    const job = await runningJob('https://example.test/single');

    const response = await deleteOneRoute(deleteOneRequest(job.id));

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ message: 'Job deleted successfully' });
    expect(job.rowExistedAtKill).toEqual([false]);
  });

  test('a missing job keeps the existing missing-job response', async () => {
    const response = await deleteOneRoute(deleteOneRequest('missing'));

    expect(response.status).toBe(500);
    expect((await response.json()).success).toBe(false);
  });

  test('rejects an over-long ID', async () => {
    const response = await deleteOneRoute(deleteOneRequest('x'.repeat(65)));
    expect(response.status).toBe(400);
  });

  test('a database failure returns an error and leaves the job running', async () => {
    const job = await runningJob('https://example.test/single');
    failDeletesOf(job.id);
    const inMemory = await jobManager.getJob(job.id);

    const response = await deleteOneRoute(deleteOneRequest(job.id));

    expect(response.status).toBe(500);
    expect((await response.json()).success).toBe(false);
    expect(rowExists(job.id)).toBe(true);
    expect(await jobManager.getJob(job.id)).toBe(inMemory);
    expect(job.kill).not.toHaveBeenCalled();
    expect(job.close).not.toHaveBeenCalled();
  });
});
