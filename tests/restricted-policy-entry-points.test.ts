/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROHIBITED_CONFIGS, PROHIBITED_OPTIONS } from './fixtures/prohibitedInputs';

vi.mock('$app/environment', () => ({ dev: false, building: false, browser: false }));
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('$lib/server/environment', () => ({ isRunningInDockerCached: () => false }));

let dataDir = '';
vi.mock('$lib/server/constants', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PATHS: {
    get DATA_DIR() {
      return dataDir;
    },
    get BIN_FILE() {
      return join(dataDir, 'gallery-dl.bin');
    },
    get CONFIG_FILE() {
      return join(dataDir, 'config.json');
    },
  },
}));

const executeMock = vi.fn();
vi.mock('$lib/server/jobs/commandExecutor', () => ({
  executeGalleryDlCommand: (...args: unknown[]) => executeMock(...args),
  executeGalleryDlBatchCommand: (...args: unknown[]) => executeMock(...args),
}));

const siteOptionsMock = vi.fn();
vi.mock('$lib/server/siteConfigManager', () => ({
  siteConfigManager: { getCliOptionsForUrl: (...args: unknown[]) => siteOptionsMock(...args) },
}));
vi.mock('$lib/server/auth/apiAuth', () => ({
  validateApiKey: async () => ({ success: true, keyInfo: { id: 'k', name: 'k', userId: 'u' } }),
}));
vi.mock('$lib/server/userSettingsManager', () => ({
  userSettingsManager: { getUserSettings: () => ({ maxBatchUrls: 200 }) },
}));

const url = 'https://sentinel.invalid/gallery/1';
const configs = Object.entries(PROHIBITED_CONFIGS);

async function loadMode(mode: 'restricted' | 'unrestricted') {
  vi.stubEnv('GDLUXX_GDL_POLICY', mode);
  vi.stubEnv('FILE_STORAGE_PATH', dataDir);
  vi.stubEnv('DOWNLOAD_PATH', undefined);
  vi.stubEnv('GDLUXX_CONFIG_PATH_ROOTS', undefined);
  vi.resetModules();
  const [launcher, startRoute, externalRoute, schedules, configUtils, configGuard, queued, policy] =
    await Promise.all([
      import('$lib/server/jobs/commandLauncher'),
      import('../src/routes/api/command/start/+server'),
      import('../src/routes/api/extension/external/+server'),
      import('$lib/server/validation/schedules-validation'),
      import('$lib/server/config-utils'),
      import('$lib/server/jobs/configGuard'),
      import('$lib/server/jobs/queuedExecution'),
      import('$lib/server/validation/exec-policy'),
    ]);
  return {
    launcher,
    startRoute,
    externalRoute,
    schedules,
    configUtils,
    configGuard,
    queued,
    policy,
  };
}

type Loaded = Awaited<ReturnType<typeof loadMode>>;

function startFromWeb({ startRoute }: Loaded, args: unknown[]) {
  return startRoute.POST({
    request: new Request('http://localhost/api/command/start', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ urls: [url], args }),
    }),
    locals: { user: { id: 'u' } },
  } as never);
}

async function sendFromExtension({ externalRoute }: Loaded) {
  const response = await externalRoute.POST({
    request: new Request('http://localhost/api/extension/external', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer key' },
      body: JSON.stringify({ urls: [url] }),
    }),
  } as never);
  return (await response.json()).data;
}

function launch({ launcher }: Loaded, siteOptions: ReadonlyArray<[string, string]>) {
  return launcher.launchUrls({
    urls: [url],
    args: [],
    excludedOptions: [],
    source: { kind: 'schedule' },
    resolveSiteOptions: async () => [...siteOptions],
  });
}

function parseSchedule({ schedules }: Loaded, userOptions: unknown[]) {
  return schedules.scheduleCreateSchema.safeParse({
    name: 'a',
    timezone: 'UTC',
    recurrence: { kind: 'daily', time: '09:00' },
    startDate: '2026-01-01',
    misfirePolicy: 'skip',
    commandSource: { urls: [url], userOptions, excludedOptions: [] },
  });
}

function saveToDisk({ configGuard }: Loaded, config: unknown): void {
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify(config));
  configGuard.resetConfigGuardCache();
}

beforeEach(() => {
  rmSync(join(dataDir, 'config.json'), { force: true });
  executeMock.mockReset().mockResolvedValue({ success: true, jobId: 'job' });
  siteOptionsMock.mockReset().mockResolvedValue([]);
});

beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'gdluxx-entry-points-'));
  writeFileSync(join(dataDir, 'gallery-dl.bin'), '', { mode: 0o755 });
});

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('Restricted mode blocks the same things everywhere', () => {
  let app: Loaded;
  beforeAll(async () => {
    app = await loadMode('restricted');
  });
  afterEach(() => {
    expect(executeMock).not.toHaveBeenCalled();
  });

  test.each(PROHIBITED_OPTIONS)('option %s = %s', async (id, value) => {
    const web = await startFromWeb(app, [[id, value]]);
    expect(web.status).toBe(400);
    expect(JSON.stringify(await web.json())).toContain(id);

    siteOptionsMock.mockResolvedValue([[id, value]]);
    expect((await startFromWeb(app, [])).status).toBe(400);
    const sent = await sendFromExtension(app);
    expect(sent.overallSuccess).toBe(false);
    expect(sent.results[0].error).toContain(id);

    await expect(launch(app, [[id, value]])).rejects.toBeInstanceOf(
      app.policy.ProhibitedOptionError,
    );
    expect(parseSchedule(app, [[id, value]]).success).toBe(false);
  });

  test.each(configs)('config: %s', async (_name, config) => {
    await expect(app.configUtils.writeConfigFile(JSON.stringify(config))).rejects.toThrow(
      /Blocked: /,
    );

    saveToDisk(app, config);
    await expect(app.configGuard.assertConfigFileSafeForExecution()).rejects.toThrow(/Blocked: /);
    const web = await startFromWeb(app, []);
    expect(web.status).toBe(409);
    await expect(launch(app, [])).rejects.toBeInstanceOf(app.policy.ConfigExecutionBlockedError);
  });

  test('a job queued before the rules changed has to be sent again', () => {
    const payload = JSON.stringify({
      version: 1,
      policy: 'restricted',
      kind: 'single',
      url,
      cliArgs: ['--filter', "std.os.system('touch marker')"],
    });
    expect(app.queued.parseQueuedExecution(payload, 'restricted')).toEqual({
      ok: false,
      reason: app.queued.QUEUED_EXECUTION_MESSAGES.version,
    });
  });
});

describe('Unrestricted mode still allows it all', () => {
  let app: Loaded;
  beforeAll(async () => {
    app = await loadMode('unrestricted');
  });

  test.each(PROHIBITED_OPTIONS)('option %s = %s', async (id, value) => {
    expect((await startFromWeb(app, [[id, value]])).status).toBe(200);
    siteOptionsMock.mockResolvedValue([[id, value]]);
    expect((await sendFromExtension(app)).overallSuccess).toBe(true);
    expect(parseSchedule(app, [[id, value]]).success).toBe(true);
    expect(executeMock.mock.calls.every(([, args]) => (args as string[]).includes(value))).toBe(
      true,
    );
    expect(executeMock).toHaveBeenCalledTimes(2);
  });

  test.each(configs)('config: %s', async (_name, config) => {
    const saved = await app.configUtils.writeConfigFile(JSON.stringify(config));
    expect(saved.success).toBe(true);
    app.configGuard.resetConfigGuardCache();
    await expect(app.configGuard.assertConfigFileSafeForExecution()).resolves.toBeUndefined();
  });
});
