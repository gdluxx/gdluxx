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
import type { JobSource } from '$lib/types/jobs';

const loggerWarnMock = vi.fn();
vi.mock('$lib/server/logger', () => ({
  serverLogger: {
    info: vi.fn(),
    warn: (...args: unknown[]) => loggerWarnMock(...args),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const createQueuedJobMock = vi.fn();
const setJobProcessMock = vi.fn();
const addOutputMock = vi.fn();
const completeJobMock = vi.fn();
const getJobMock = vi.fn();
const getJobSourceMock = vi.fn();
const deleteJobMock = vi.fn();
vi.mock('$lib/server/jobs/jobManager', () => ({
  jobManager: {
    createQueuedJob: (...args: unknown[]) => createQueuedJobMock(...args),
    getJob: (...args: unknown[]) => getJobMock(...args),
    markQueuedJobRunning: () => true,
    setJobProcess: (...args: unknown[]) => setJobProcessMock(...args),
    addOutput: (...args: unknown[]) => addOutputMock(...args),
    completeJob: (...args: unknown[]) => completeJobMock(...args),
    failJob: vi.fn(),
    deleteJob: (...args: unknown[]) => deleteJobMock(...args),
    getJobSource: (...args: unknown[]) => getJobSourceMock(...args),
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

const { executeGalleryDlBatchCommand, executeGalleryDlCommand } =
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

function startWithFallback() {
  return executeGalleryDlCommand(
    'https://example.com/gallery/123',
    [],
    { kind: 'web' },
    { fallbackUrls: ['https://cdn.example.com/img.jpg'], fallbackCliArgs: [] },
  );
}

describe('commandExecutor arming condition (fallback batch trigger)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    exitHandlers = [];
    jobCounter = 0;
    createQueuedJobMock.mockImplementation(startImmediately);
    setJobProcessMock.mockResolvedValue(true);
    addOutputMock.mockResolvedValue(undefined);
    completeJobMock.mockResolvedValue(undefined);
    getJobMock.mockResolvedValue({ status: 'running' });
    getJobSourceMock.mockResolvedValue(undefined);
    getCookieFileForUrlMock.mockResolvedValue(null);
    spawnMock.mockImplementation(() => fakePty());
  });

  test('unsupported exit + non-empty fallbackUrls arms the batch: spawn is called a second time with the fallback URL', async () => {
    const url = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn.example.com/img.jpg';

    await executeGalleryDlCommand(
      url,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: [],
      },
    );
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(spawnMock).toHaveBeenCalledTimes(2);
    const secondCallArgs = spawnMock.mock.calls[1][1] as string[];
    expect(secondCallArgs).toContain(cdnUrl);
  });

  test('a supported (successful) exit does not arm the batch, even with fallbackUrls present', async () => {
    const url = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn.example.com/img.jpg';

    await executeGalleryDlCommand(
      url,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: [],
      },
    );
    await exitHandlers[0]({ exitCode: 0 });

    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  test('a non-64 failure exit does not arm the batch, even with fallbackUrls present', async () => {
    const url = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn.example.com/img.jpg';

    await executeGalleryDlCommand(
      url,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: [],
      },
    );
    await exitHandlers[0]({ exitCode: 1 });

    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  test('unsupported exit with no options at all (e.g. /api/command/start) does not arm the batch and does not warn', async () => {
    const url = 'https://example.com/gallery/123';

    await executeGalleryDlCommand(url, [], { kind: 'web' });
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(loggerWarnMock).not.toHaveBeenCalled();
  });

  test('unsupported exit with an empty fallbackUrls array does not arm the batch, but logs the fallbackDiagnostic warning', async () => {
    const url = 'https://example.com/gallery/123';

    await executeGalleryDlCommand(
      url,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [],
        fallbackCliArgs: [],
        fallbackDiagnostic:
          'extension sent an empty fallbackUrls array (no direct-link candidates found)',
      },
    );
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(loggerWarnMock).toHaveBeenCalledWith(
      expect.stringContaining('no fallback batch to run'),
    );
  });

  test('unsupported exit with an empty fallbackUrls array and no fallbackDiagnostic stays silent (no warn)', async () => {
    const url = 'https://example.com/gallery/123';

    await executeGalleryDlCommand(
      url,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [],
        fallbackCliArgs: [],
      },
    );
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(loggerWarnMock).not.toHaveBeenCalled();
  });

  test('successful arming: addOutput notifies both jobs, and completeJob still fires for the original job', async () => {
    const url = 'https://example.com/gallery/123';
    const cdnUrl = 'https://cdn.example.com/img.jpg';

    await executeGalleryDlCommand(
      url,
      [],
      { kind: 'web' },
      {
        fallbackUrls: [cdnUrl],
        fallbackCliArgs: [],
      },
    );
    const originalJobId = await createQueuedJobMock.mock.results[0]?.value;
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });
    const batchJobId = await createQueuedJobMock.mock.results[1]?.value;

    expect(addOutputMock).toHaveBeenCalledWith(
      batchJobId,
      'info',
      expect.stringContaining(originalJobId),
    );
    expect(addOutputMock).toHaveBeenCalledWith(
      originalJobId,
      'info',
      expect.stringContaining(batchJobId),
    );
    expect(completeJobMock).toHaveBeenCalledWith(originalJobId, UNSUPPORTED_URL_EXIT, {
      retryable: false,
    });
  });

  test('the original job stays retryable when the fallback batch fails to queue', async () => {
    createQueuedJobMock
      .mockImplementationOnce(startImmediately)
      .mockRejectedValueOnce(new Error('database is locked'));

    await executeGalleryDlCommand(
      'https://example.com/gallery/123',
      [],
      { kind: 'web' },
      {
        fallbackUrls: ['https://cdn.example.com/img.jpg'],
        fallbackCliArgs: [],
      },
    );
    const originalJobId = await createQueuedJobMock.mock.results[0]?.value;
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(completeJobMock).toHaveBeenCalledWith(originalJobId, UNSUPPORTED_URL_EXIT, {
      retryable: true,
    });
  });

  test('the fallback batch inherits the source of the job it takes over from', async () => {
    const source: JobSource = { kind: 'api_key', keyId: 'key-1', keyName: 'Laptop' };
    getJobSourceMock.mockResolvedValue(source);

    await executeGalleryDlCommand('https://example.com/gallery/123', [], source, {
      fallbackUrls: ['https://cdn.example.com/img.jpg'],
      fallbackCliArgs: [],
    });
    const originalJobId = await createQueuedJobMock.mock.results[0]?.value;
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(getJobSourceMock).toHaveBeenCalledWith(originalJobId);
    expect(createQueuedJobMock.mock.calls[1]?.[2]).toEqual(source);
  });

  test('a non-64 failure exit leaves the job retryable', async () => {
    await executeGalleryDlCommand(
      'https://example.com/gallery/123',
      [],
      { kind: 'web' },
      {
        fallbackUrls: ['https://cdn.example.com/img.jpg'],
        fallbackCliArgs: [],
      },
    );
    const originalJobId = await createQueuedJobMock.mock.results[0]?.value;
    await exitHandlers[0]({ exitCode: 1 });

    expect(completeJobMock).toHaveBeenCalledWith(originalJobId, 1, { retryable: true });
  });

  test('a fallback batch that has to wait is logged as queued, not started', async () => {
    createQueuedJobMock
      .mockImplementationOnce(startImmediately)
      .mockImplementationOnce(async () => 'batch-waiting');
    getJobMock.mockImplementation(async (id: string) => ({
      status: id === 'batch-waiting' ? 'waiting' : 'running',
    }));

    await executeGalleryDlCommand(
      'https://example.com/gallery/123',
      [],
      { kind: 'web' },
      {
        fallbackUrls: ['https://cdn.example.com/img.jpg'],
        fallbackCliArgs: [],
      },
    );
    const originalJobId = await createQueuedJobMock.mock.results[0]?.value;
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(addOutputMock).toHaveBeenCalledWith(
      'batch-waiting',
      'info',
      expect.stringContaining('Queued as a direct-link fallback'),
    );
    expect(addOutputMock).toHaveBeenCalledWith(
      originalJobId,
      'info',
      expect.stringContaining('queued direct-link fallback job batch-waiting'),
    );
  });

  test('a killed download is reported as a failure, not as exit code 0', async () => {
    await executeGalleryDlCommand('https://example.com/gallery/123', [], { kind: 'web' });
    await exitHandlers[0]({ exitCode: 0, signal: 9 });

    expect(completeJobMock).toHaveBeenCalledWith('job-1', 137, { retryable: true });
  });

  test('a killed batch is reported as a failure, not as exit code 0', async () => {
    await executeGalleryDlBatchCommand(['https://example.com/a.jpg'], [], { kind: 'web' });
    await exitHandlers[0]({ exitCode: 0, signal: 9 });

    expect(completeJobMock).toHaveBeenCalledWith('job-1', 137);
  });

  test('a signal never arms the batch, whatever the exit code says', async () => {
    await startWithFallback();
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT, signal: 15 });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(completeJobMock).toHaveBeenCalledWith('job-1', 143, { retryable: true });
  });

  test('a job deleted before the handoff queues no fallback', async () => {
    await startWithFallback();
    getJobMock.mockResolvedValue(undefined);
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(createQueuedJobMock).toHaveBeenCalledTimes(1);
  });

  test('a job deleted during the handoff takes its fallback with it', async () => {
    await startWithFallback();
    let deleted = false;
    getJobMock.mockImplementation(async (id: string) =>
      deleted && id === 'job-1' ? undefined : { status: 'running' },
    );
    createQueuedJobMock.mockImplementation(async () => {
      deleted = true;
      return 'job-2';
    });
    await exitHandlers[0]({ exitCode: UNSUPPORTED_URL_EXIT });

    expect(deleteJobMock).toHaveBeenCalledWith('job-2');
    expect(addOutputMock).not.toHaveBeenCalledWith('job-2', expect.anything(), expect.anything());
  });
});
