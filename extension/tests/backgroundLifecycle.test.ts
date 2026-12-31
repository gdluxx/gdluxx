/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getMockBrowser, resetMockBrowser } from './support/mockBrowser';

const MENU_IDS = ['open-overlay-panel', 'send-image-to-gdluxx', 'send-link-to-gdluxx'];

type Listener = () => Promise<void>;

async function startBackground(): Promise<{ onInstalled: Listener; onStartup: Listener }> {
  vi.resetModules();
  await import('../entrypoints/background');
  const { onInstalled, onStartup } = getMockBrowser().runtime;
  return {
    onInstalled: onInstalled.addListener.mock.lastCall?.[0] as Listener,
    onStartup: onStartup.addListener.mock.lastCall?.[0] as Listener,
  };
}

function createdMenus(): string[] {
  return getMockBrowser().contextMenus.create.mock.calls.map(([menu]) => menu.id);
}

beforeEach(async () => {
  await resetMockBrowser();
  vi.stubGlobal('defineBackground', (main: () => void) => main());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('startup picks pending jobs back up', async () => {
  const now = Date.now();
  await getMockBrowser().storage.local.set({
    gdluxx_pending_jobs: [
      {
        batchId: 'b',
        createdAt: now,
        updatedAt: now,
        jobs: [{ jobId: '1', url: 'https://a.example' }],
      },
    ],
  });
  const { onStartup } = await startBackground();
  await onStartup();
  expect(getMockBrowser().alarms.create).toHaveBeenCalledWith('gdluxx-jobs-poll', {
    periodInMinutes: 1,
  });
});

test('startup without pending jobs leaves the jobs alarm off', async () => {
  const { onStartup } = await startBackground();
  await onStartup();
  expect(getMockBrowser().alarms.create).not.toHaveBeenCalledWith(
    'gdluxx-jobs-poll',
    expect.anything(),
  );
});

test('Chrome gets its menus on install, not every time the worker wakes up', async () => {
  const { onInstalled } = await startBackground();
  expect(createdMenus()).toEqual([]);
  await onInstalled();
  expect(getMockBrowser().contextMenus.removeAll).toHaveBeenCalledTimes(1);
  expect(createdMenus()).toEqual(MENU_IDS);
});

test('Firefox gets its menus whenever the background page loads', async () => {
  vi.stubEnv('FIREFOX', 'true');
  const { onInstalled } = await startBackground();
  await vi.waitFor(() => expect(createdMenus()).toEqual(MENU_IDS));
  await onInstalled();
  expect(createdMenus()).toEqual(MENU_IDS);
});
