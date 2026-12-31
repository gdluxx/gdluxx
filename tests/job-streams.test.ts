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
import type { RequestHandler } from '@sveltejs/kit';
import { isOutdatedStatus, pickPollBatch, pickStreamedJobs } from '../src/lib/utils/jobStreams';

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
const { GET } = await import('../src/routes/api/command/stream/[jobId]/+server');

async function queuedJob(): Promise<string> {
  const url = 'https://example.test/a';
  return jobManager.createQueuedJob(
    url,
    { version: 1, policy: 'restricted', kind: 'single', url, cliArgs: [] },
    { kind: 'web' },
  );
}

async function openStream(jobId: string, abort = new AbortController()) {
  const response = await GET({
    params: { jobId },
    request: new Request('http://localhost/', { signal: abort.signal }),
    locals: { user: { id: 'test-user' } },
  } as unknown as Parameters<RequestHandler>[0]);
  return { reader: response.body!.getReader(), abort };
}

async function readEvent(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const { value, done } = await reader.read();
  if (done) {
    return null;
  }
  const [event, data] = new TextDecoder().decode(value).trim().split('\n');
  return { event: event.replace('event: ', ''), data: JSON.parse(data.replace('data: ', '')) };
}

async function subscriberCount(id: string): Promise<number | undefined> {
  return (await jobManager.getJob(id))?.subscribers.size;
}

beforeEach(async () => {
  await jobManager.whenReady();
});

afterEach(async () => {
  vi.restoreAllMocks();
  const rows = db.prepare('SELECT id FROM jobs').all() as Array<{ id: string }>;
  await jobManager.deleteJobs(rows.map((row) => row.id));
});

describe('the job output stream', () => {
  test('starts with everything so far, then sends new output', async () => {
    const id = await queuedJob();
    await jobManager.addOutput(id, 'info', 'first');
    const { reader } = await openStream(id);

    const snapshot = await readEvent(reader);
    expect(snapshot).toMatchObject({
      event: 'snapshot',
      data: { id, status: 'waiting', output: [{ type: 'info', data: 'first' }] },
    });
    expect(snapshot?.data).not.toHaveProperty('subscribers');

    await jobManager.addOutput(id, 'stdout', 'second');
    expect(await readEvent(reader)).toEqual({ event: 'stdout', data: 'second' });
    await reader.cancel();
  });

  test('closing the browser side drops the subscriber, even with an abort on top', async () => {
    const id = await queuedJob();
    const { reader, abort } = await openStream(id);
    await readEvent(reader);
    expect(await subscriberCount(id)).toBe(1);

    await reader.cancel();
    abort.abort();
    await vi.waitFor(async () => expect(await subscriberCount(id)).toBe(0));
  });

  test('an abort closes the stream', async () => {
    const id = await queuedJob();
    const { reader, abort } = await openStream(id);
    await readEvent(reader);

    abort.abort();
    expect(await readEvent(reader)).toBeNull();
    await vi.waitFor(async () => expect(await subscriberCount(id)).toBe(0));
  });

  test('canceling before the subscription is ready leaves nothing behind', async () => {
    const id = await queuedJob();
    const addSubscriber = jobManager.addSubscriber.bind(jobManager);
    let settled: Promise<void> | undefined;
    let letGo: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (letGo = resolve));
    vi.spyOn(jobManager, 'addSubscriber').mockImplementation((...args) => {
      settled = held.then(() => addSubscriber(...args));
      return settled;
    });

    const { reader } = await openStream(id);
    await reader.cancel();
    letGo();
    await settled;

    expect(await subscriberCount(id)).toBe(0);
  });

  test('a finished job sends its output and closes', async () => {
    const id = await queuedJob();
    await jobManager.addOutput(id, 'info', 'done');
    await jobManager.completeJob(id, 0);
    const { reader } = await openStream(id);

    expect((await readEvent(reader))?.data.output).toHaveLength(1);
    expect(await readEvent(reader)).toMatchObject({
      event: 'close',
      data: { code: 0, status: 'no_action' },
    });
    expect(await readEvent(reader)).toBeNull();
  });

  test('a job deleted right before subscribing closes the stream', async () => {
    const close = vi.fn();
    await jobManager.addSubscriber('missing', {
      enqueue: vi.fn(),
      close,
    } as unknown as ReadableStreamDefaultController<Uint8Array>);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('choosing live and polled jobs', () => {
  const job = (id: string, status: 'waiting' | 'running' | 'success', isVisible = true) => ({
    id,
    status,
    isVisible,
  });

  test('only visible jobs still going get a connection, up to the limit', () => {
    const jobs = [
      job('hidden', 'running', false),
      job('done', 'success'),
      job('a', 'running'),
      job('b', 'waiting'),
      job('c', 'running'),
    ];
    expect(pickStreamedJobs(jobs, 2)).toEqual(['b', 'c']);
  });

  test('waiting jobs take turns when there are too many', () => {
    const waiting = ['a', 'b', 'c'];
    const first = pickPollBatch(['r'], waiting, 3, 0);
    expect(first).toEqual({ ids: ['r', 'a', 'b'], nextOffset: 2 });
    expect(pickPollBatch(['r'], waiting, 3, first.nextOffset).ids).toEqual(['r', 'c', 'a']);
    expect(pickPollBatch(['r'], ['a'], 3, 5)).toEqual({ ids: ['r', 'a'], nextOffset: 0 });
  });

  test('a status can skip ahead but never go back', () => {
    expect(isOutdatedStatus('waiting', 'success')).toBe(false);
    expect(isOutdatedStatus('running', 'running')).toBe(false);
    expect(isOutdatedStatus('running', 'waiting')).toBe(true);
    expect(isOutdatedStatus('error', 'running')).toBe(true);
  });
});
