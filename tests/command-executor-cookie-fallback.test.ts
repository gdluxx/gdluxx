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
import type { JobQueueHandlers } from '$lib/server/jobs/jobQueue';
import type { QueuedExecution } from '$lib/server/jobs/queuedExecution';

vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const createQueuedJobMock = vi.fn();
const setJobProcessMock = vi.fn();
const addOutputMock = vi.fn();
const completeJobMock = vi.fn();
vi.mock('$lib/server/jobs/jobManager', () => ({
  jobManager: {
    createQueuedJob: (...args: unknown[]) => createQueuedJobMock(...args),
    getJob: async () => ({ status: 'running' }),
    markQueuedJobRunning: () => true,
    setJobProcess: (...args: unknown[]) => setJobProcessMock(...args),
    addOutput: (...args: unknown[]) => addOutputMock(...args),
    completeJob: (...args: unknown[]) => completeJobMock(...args),
    failJob: vi.fn(),
    getJobSource: async () => undefined,
  },
}));

let queueHandlers: JobQueueHandlers | undefined;
vi.mock('$lib/server/jobs/jobQueue', () => ({
  jobQueue: {
    registerHandlers: (handlers: JobQueueHandlers) => {
      queueHandlers = handlers;
    },
  },
}));

const spawnMock = vi.fn();
vi.mock('@homebridge/node-pty-prebuilt-multiarch', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

const getCookieFileForUrlMock = vi.fn();
const releaseCookiesMock = vi.fn();
vi.mock('$lib/server/cookieFileManager', () => ({
  createJobCookieFile: async (_jobId: string, url: string) => {
    const path = await getCookieFileForUrlMock(url);
    return path ? { path, release: releaseCookiesMock } : null;
  },
}));

// Isolate the real executor from any machine-local persisted config.
vi.mock('$lib/server/jobs/configGuard', () => ({
  assertConfigFileSafeForExecution: vi.fn().mockResolvedValue(undefined),
  resetConfigGuardCache: vi.fn(),
}));

const { executeGalleryDlCommand, executeGalleryDlBatchCommand } =
  await import('$lib/server/jobs/commandExecutor');

interface ExitEvent {
  exitCode: number;
  signal?: number;
}
type ExitHandler = (event: ExitEvent) => void | Promise<void>;

let exitHandlers: ExitHandler[] = [];
let jobCounter = 0;

function noop(_data: string): void {
  // fake ipty's onData handler
}

function fakePty() {
  return {
    pid: 1234,
    onData: noop,
    onExit: (cb: ExitHandler) => {
      exitHandlers.push(cb);
    },
  };
}

const UNSUPPORTED_URL_EXIT = 64;

async function startImmediately(_url: string, payload: QueuedExecution): Promise<string> {
  const id = `job-${++jobCounter}`;
  await queueHandlers?.start(id, payload, Date.now());
  return id;
}

function batchProcessArgs(callIndex: number): string[] {
  return spawnMock.mock.calls[callIndex][1] as string[];
}

describe('cookie resolution for the direct-link fallback batch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    exitHandlers = [];
    jobCounter = 0;
    createQueuedJobMock.mockImplementation(startImmediately);
    setJobProcessMock.mockResolvedValue(true);
    addOutputMock.mockResolvedValue(undefined);
    completeJobMock.mockResolvedValue(undefined);
    getCookieFileForUrlMock.mockReset();
    spawnMock.mockImplementation(() => fakePty());
  });

  test('regression: page URL cookie match wins even though CDN url[0] has no match', async () => {
    const pageUrl = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn-assets.other-provider.net/img.jpg';
    const pageCookieFile = '/data/cookies/example.com.txt';

    getCookieFileForUrlMock.mockImplementation(async (url: string) =>
      url === pageUrl ? pageCookieFile : null,
    );

    await executeGalleryDlCommand(
      pageUrl,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: [],
      },
    );
    expect(exitHandlers).toHaveLength(1);
    getCookieFileForUrlMock.mockClear();
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(batchProcessArgs(1)).toEqual(expect.arrayContaining(['--cookies', pageCookieFile]));
    expect(getCookieFileForUrlMock).toHaveBeenCalledTimes(1);
    expect(getCookieFileForUrlMock).toHaveBeenCalledWith(pageUrl);
  });

  test('secondary CDN-host fallback: page URL has no match, CDN URL does', async () => {
    const pageUrl = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn-assets.other-provider.net/img.jpg';
    const cdnCookieFile = '/data/cookies/cdn-assets.other-provider.net.txt';

    getCookieFileForUrlMock.mockImplementation(async (url: string) =>
      url === cdnUrl ? cdnCookieFile : null,
    );

    await executeGalleryDlCommand(
      pageUrl,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: [],
      },
    );
    getCookieFileForUrlMock.mockClear();
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(batchProcessArgs(1)).toEqual(expect.arrayContaining(['--cookies', cdnCookieFile]));
    expect(getCookieFileForUrlMock).toHaveBeenNthCalledWith(1, pageUrl);
    expect(getCookieFileForUrlMock).toHaveBeenNthCalledWith(2, cdnUrl);
  });

  test('neither page URL nor CDN URL has a cookie match: no --cookies flag added', async () => {
    const pageUrl = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn-assets.other-provider.net/img.jpg';

    getCookieFileForUrlMock.mockResolvedValue(null);

    await executeGalleryDlCommand(
      pageUrl,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: [],
      },
    );
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(batchProcessArgs(1)).not.toContain('--cookies');
  });

  test('--cookies override in fallbackCliArgs short-circuits cookie lookup', async () => {
    const pageUrl = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn-assets.other-provider.net/img.jpg';
    const overrideArgs = ['--cookies', 'somefile.txt'];

    await executeGalleryDlCommand(
      pageUrl,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: overrideArgs,
      },
    );
    getCookieFileForUrlMock.mockClear();
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(getCookieFileForUrlMock).not.toHaveBeenCalled();
    expect(batchProcessArgs(1).slice(0, overrideArgs.length)).toEqual(overrideArgs);
  });

  test('backward compatibility: caller with no third argument resolves cookies from urls[0] only', async () => {
    const urlA = 'https://cdn1.example.net/a.jpg';
    const urlB = 'https://cdn1.example.net/b.jpg';
    const cookieFile = '/data/cookies/cdn1.example.net.txt';
    getCookieFileForUrlMock.mockResolvedValue(cookieFile);

    const result = await executeGalleryDlBatchCommand([urlA, urlB], [], { kind: 'web' });

    expect(result.success).toBe(true);
    expect(getCookieFileForUrlMock).toHaveBeenCalledTimes(1);
    expect(getCookieFileForUrlMock).toHaveBeenCalledWith(urlA);
    expect(batchProcessArgs(0)).toEqual(expect.arrayContaining(['--cookies', cookieFile]));
  });

  test('dedup: cookieUrl equal to urls[0] triggers only one lookup', async () => {
    const url = 'https://example.com/a.jpg';
    const cookieFile = '/data/cookies/example.com.txt';
    getCookieFileForUrlMock.mockResolvedValue(cookieFile);

    await executeGalleryDlBatchCommand([url], [], { kind: 'web' }, { cookieUrl: url });

    expect(getCookieFileForUrlMock).toHaveBeenCalledTimes(1);
    expect(getCookieFileForUrlMock).toHaveBeenCalledWith(url);
  });
});
