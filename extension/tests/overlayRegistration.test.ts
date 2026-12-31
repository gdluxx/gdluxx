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
import { requestOrigins, syncOverlayRegistration } from '#src/background/permissions';

beforeEach(async () => {
  await resetMockBrowser();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('site access is requested before anything else runs', () => {
  const { permissions } = getMockBrowser();
  permissions.request.mockResolvedValue(true);

  void requestOrigins(['https://a.example/*']);

  expect(permissions.request).toHaveBeenCalledWith({ origins: ['https://a.example/*'] });
  expect(permissions.contains).not.toHaveBeenCalled();
});

test('overlapping syncs take turns, share the waiting one and end on the latest permissions', async () => {
  const { permissions, scripting } = getMockBrowser();
  const steps: string[] = [];
  let release = (): void => {};
  let origins = ['https://a.example/*'];
  permissions.getAll.mockImplementation(async () => ({ origins }));
  scripting.unregisterContentScripts.mockImplementation(async () => {
    steps.push('unregister');
    if (steps.length === 1) await new Promise<void>((resolve) => (release = resolve));
  });
  scripting.registerContentScripts.mockImplementation(
    async ([script]: Array<{ matches: string[] }>) => {
      steps.push(script.matches.join());
    },
  );

  const first = syncOverlayRegistration();
  await vi.waitFor(() => expect(steps).toEqual(['unregister']));
  origins = ['https://b.example/*'];
  const rest = [syncOverlayRegistration(), syncOverlayRegistration()];
  release();
  await Promise.all([first, ...rest]);

  expect(steps).toEqual(['unregister', 'https://a.example/*', 'unregister', 'https://b.example/*']);
});

test('a failed registration is reported and does not block the next one', async () => {
  const { permissions, scripting } = getMockBrowser();
  permissions.getAll.mockResolvedValue({ origins: ['https://a.example/*'] });
  scripting.registerContentScripts.mockRejectedValueOnce(new Error('bad pattern'));

  expect(await syncOverlayRegistration()).toMatch(/bad pattern/);
  expect(await syncOverlayRegistration()).toBeNull();
});
