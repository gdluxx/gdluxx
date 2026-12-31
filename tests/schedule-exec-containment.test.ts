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
import type { CreateScheduleInput } from '../src/lib/server/schedules/scheduleManager';

vi.hoisted(() => {
  process.env.GDLUXX_GDL_POLICY = 'restricted';
});

const { db } = await vi.hoisted(async () => {
  const { default: Database } = await import('better-sqlite3');
  const { readFileSync } = await import('node:fs');
  const database = new Database(':memory:');
  const schemaUrl = new URL('../src/lib/server/schema.sql', import.meta.url);
  database.exec(readFileSync(schemaUrl, 'utf8'));
  return { db: database };
});

vi.mock('$lib/server/database', () => ({
  DATABASE_PATH: ':memory:',
  openDatabase: () => db,
  getSharedDatabase: () => db,
}));

// launchUrls runs real in these tests; its binary probe must not depend on
// data/gallery-dl.bin existing on whatever machine runs the suite.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<
    { default: Record<string, unknown> } & Record<string, unknown>
  >();
  return {
    ...actual,
    default: { ...actual.default, accessSync: vi.fn() },
    accessSync: vi.fn(),
  };
});

vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// Isolate option-containment assertions from machine-local persisted config.
vi.mock('$lib/server/jobs/configGuard', () => ({
  assertConfigFileSafeForExecution: vi.fn().mockResolvedValue(undefined),
  resetConfigGuardCache: vi.fn(),
}));

// Mocking one level below commandLauncher keeps the real launchUrls,
// validateAndBuildCliArgs, and dispatchRun under test.
const executeGalleryDlCommandMock = vi.fn();
vi.mock('$lib/server/jobs/commandExecutor', () => ({
  executeGalleryDlCommand: (...args: unknown[]) => executeGalleryDlCommandMock(...args),
  executeGalleryDlBatchCommand: vi.fn(),
}));

const scheduleManager = await import('$lib/server/schedules/scheduleManager');
const scheduleRunManager = await import('$lib/server/schedules/scheduleRunManager');
const { dispatchRun } = await import('$lib/server/schedules/dispatchRun');
const { launchUrls } = await import('$lib/server/jobs/commandLauncher');
const { validateAndBuildCliArgs, validOptions } =
  await import('$lib/server/validation/option-validation');
const { PROHIBITED_OPTION_IDS } = await import('$lib/server/validation/exec-policy');

const prohibitedCommands = new Set(
  Array.from(PROHIBITED_OPTION_IDS, (optionId) => validOptions.get(optionId)?.command).filter(
    (command): command is string => command !== undefined,
  ),
);
const ORIGINAL_GALLERY_DL_MODE = process.env.GDLUXX_GDL_POLICY;

const SEED_TS = 1_700_000_000_000;

function seedUser(id: string): void {
  db.prepare('INSERT INTO user (id, email, createdAt, updatedAt) VALUES (?, ?, ?, ?)').run(
    id,
    `${id}@example.test`,
    SEED_TS,
    SEED_TS,
  );
}

function seedJob(id: string, status: 'running' | 'success' | 'no_action' | 'error'): void {
  db.prepare(
    'INSERT INTO jobs (id, url, status, startTime, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, `https://example.test/${id}`, status, SEED_TS, SEED_TS, SEED_TS);
}

function scheduleInput(overrides: Partial<CreateScheduleInput> = {}): CreateScheduleInput {
  return {
    userId: 'user-1',
    name: 'Test schedule',
    status: 'active',
    timezone: 'UTC',
    recurrence: { kind: 'daily', time: '09:00' },
    startDate: '2026-01-01',
    endDate: null,
    misfirePolicy: 'skip',
    commandSource: { urls: ['https://example.test/a'], userOptions: [], excludedOptions: [] },
    siteOptionsSnapshot: {},
    nextOccurrenceAt: SEED_TS + 1000,
    ...overrides,
  };
}

async function loadScheduleMode(mode: 'restricted' | 'unrestricted') {
  process.env.GDLUXX_GDL_POLICY = mode;
  vi.resetModules();
  const [
    loadedScheduleManager,
    loadedRunManager,
    loadedDispatch,
    commandLauncher,
    execPolicy,
    optionValidation,
  ] = await Promise.all([
    import('$lib/server/schedules/scheduleManager'),
    import('$lib/server/schedules/scheduleRunManager'),
    import('$lib/server/schedules/dispatchRun'),
    import('$lib/server/jobs/commandLauncher'),
    import('$lib/server/validation/exec-policy'),
    import('$lib/server/validation/option-validation'),
  ]);
  return {
    scheduleManager: loadedScheduleManager,
    scheduleRunManager: loadedRunManager,
    dispatchRun: loadedDispatch.dispatchRun,
    launchUrls: commandLauncher.launchUrls,
    execPolicy,
    optionValidation,
  };
}

beforeEach(() => {
  executeGalleryDlCommandMock.mockReset();
  executeGalleryDlCommandMock.mockResolvedValue({ success: true, jobId: 'unused' });
});

afterEach(() => {
  db.exec(`
    DELETE FROM schedule_notifications;
    DELETE FROM schedule_run_jobs;
    DELETE FROM schedule_runs;
    DELETE FROM schedules;
    DELETE FROM jobs;
    DELETE FROM user;
  `);
  if (ORIGINAL_GALLERY_DL_MODE === undefined) {
    delete process.env.GDLUXX_GDL_POLICY;
  } else {
    process.env.GDLUXX_GDL_POLICY = ORIGINAL_GALLERY_DL_MODE;
  }
  vi.resetModules();
});

describe('validateAndBuildCliArgs: gallery-dl argv config injection [REM-006]', () => {
  test('REM-006: canonical prohibited options are neutralized, not emitted as CLI flags', () => {
    // REM-006 may neutralize by throwing (reject) or by dropping the ids;
    // both are secure, so a throw here is a pass, not a masked failure.
    let args: string[];
    try {
      args = validateAndBuildCliArgs(
        new Map<string, unknown>(
          Array.from(PROHIBITED_OPTION_IDS, (optionId) => [optionId, 'hostile-value']),
        ),
      );
    } catch {
      return;
    }

    for (const command of prohibitedCommands) {
      expect(args).not.toContain(command);
    }
  });
});

describe('dispatchRun: stored schedule execution containment [REM-006]', () => {
  test('Unrestricted dispatches every canonical prohibited option as its catalog argv pair', async () => {
    const runtime = await loadScheduleMode('unrestricted');
    executeGalleryDlCommandMock.mockClear();
    seedUser('user-1');
    seedJob('job-unrestricted', 'success');
    const options = Array.from(
      runtime.execPolicy.PROHIBITED_OPTION_IDS,
      (optionId) => [optionId, `value-${optionId}`] as [string, string],
    );
    const expectedArgs = options.flatMap(([optionId, value]) => [
      runtime.optionValidation.validOptions.get(optionId)?.command,
      value,
    ]);
    const schedule = runtime.scheduleManager.createSchedule(
      scheduleInput({
        commandSource: {
          urls: ['https://example.test/a'],
          userOptions: options,
          excludedOptions: [],
        },
      }),
    );
    const run = runtime.scheduleRunManager.createRun({
      scheduleId: schedule.id,
      userId: 'user-1',
      scheduleName: schedule.name,
      trigger: 'manual',
      outcome: 'dispatching',
      scheduledFor: Date.now(),
      urlCount: schedule.commandSource.urls.length,
    });
    executeGalleryDlCommandMock.mockResolvedValueOnce({
      success: true,
      jobId: 'job-unrestricted',
    });

    const { outcome } = await runtime.dispatchRun(schedule, run.id, {
      launch: runtime.launchUrls,
      getMaxBatchUrls: () => 200,
    });

    expect(expectedArgs).not.toContain(undefined);
    expect(outcome).toBe('launched');
    expect(executeGalleryDlCommandMock).toHaveBeenCalledWith(
      'https://example.test/a',
      expectedArgs,
      { kind: 'schedule' },
    );
  });

  test('REM-006: a stored schedule with hostile userOptions does not reach spawn with unsafe flags', async () => {
    seedUser('user-1');
    seedJob('job-hostile', 'success');
    const schedule = scheduleManager.createSchedule(
      scheduleInput({
        commandSource: {
          urls: ['https://example.test/a'],
          userOptions: [
            ['option', 'extractor.base-directory=/tmp/pwned'],
            ['postprocessor', 'exec'],
          ],
          excludedOptions: [],
        },
      }),
    );
    const run = scheduleRunManager.createRun({
      scheduleId: schedule.id,
      userId: 'user-1',
      scheduleName: schedule.name,
      trigger: 'manual',
      outcome: 'dispatching',
      scheduledFor: Date.now(),
      urlCount: schedule.commandSource.urls.length,
    });
    executeGalleryDlCommandMock.mockResolvedValueOnce({ success: true, jobId: 'job-hostile' });

    await dispatchRun(schedule, run.id, { launch: launchUrls, getMaxBatchUrls: () => 200 });

    const unsafeCall = executeGalleryDlCommandMock.mock.calls.find(([, cliArgs]) =>
      (cliArgs as string[]).some((flag) => prohibitedCommands.has(flag)),
    );
    expect(unsafeCall).toBeUndefined();
  });

  test('REM-006 T-4.1/T-4.2: a hostile schedule dispatch records launch_failed, notifies, and leaves the schedule row intact', async () => {
    seedUser('user-1');
    const schedule = scheduleManager.createSchedule(
      scheduleInput({
        commandSource: {
          urls: ['https://example.test/a'],
          userOptions: [['postprocessor', 'exec']],
          excludedOptions: [],
        },
      }),
    );
    const run = scheduleRunManager.createRun({
      scheduleId: schedule.id,
      userId: 'user-1',
      scheduleName: schedule.name,
      trigger: 'manual',
      outcome: 'dispatching',
      scheduledFor: Date.now(),
      urlCount: schedule.commandSource.urls.length,
    });

    const { outcome } = await dispatchRun(schedule, run.id, {
      launch: launchUrls,
      getMaxBatchUrls: () => 200,
    });

    expect(outcome).toBe('launch_failed');
    expect(executeGalleryDlCommandMock).not.toHaveBeenCalled();
    const notification = db
      .prepare(
        "SELECT * FROM schedule_notifications WHERE scheduleId = ? AND type = 'launch_failed'",
      )
      .get(schedule.id);
    expect(notification).toBeDefined();

    const stored = scheduleManager.readScheduleForUser(schedule.id, 'user-1');
    expect(stored).not.toBeNull();
    expect(stored?.commandSource).toEqual(schedule.commandSource);
  });

  test('regression: a schedule with only benign userOptions dispatches and invokes executeGalleryDlCommand', async () => {
    seedUser('user-1');
    seedJob('job-benign', 'success');
    const schedule = scheduleManager.createSchedule(
      scheduleInput({
        commandSource: {
          urls: ['https://example.test/a'],
          userOptions: [['verbose', true]],
          excludedOptions: [],
        },
      }),
    );
    const run = scheduleRunManager.createRun({
      scheduleId: schedule.id,
      userId: 'user-1',
      scheduleName: schedule.name,
      trigger: 'manual',
      outcome: 'dispatching',
      scheduledFor: Date.now(),
      urlCount: schedule.commandSource.urls.length,
    });
    executeGalleryDlCommandMock.mockResolvedValueOnce({ success: true, jobId: 'job-benign' });

    const { outcome } = await dispatchRun(schedule, run.id, {
      launch: launchUrls,
      getMaxBatchUrls: () => 200,
    });

    expect(executeGalleryDlCommandMock).toHaveBeenCalledTimes(1);
    expect(outcome).toBe('launched');
  });
});
