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
import { getMockBrowser, resetMockBrowser } from './support/mockBrowser';
import {
  readConnection,
  resolveConnectionInput,
  saveConnection,
  SERVER_URL_KEY,
} from '#src/shared/connection';
import { connectionChanged, repingAfterConnectionChange } from '#src/background/serverCompatSync';
import { resolveActiveElement } from '#utils/hotkeys';
import { loadSettings, saveSettings } from '#utils/settings';

const A = { serverUrl: 'https://a.example', apiKey: 'key-a' };
const B = { serverUrl: 'https://b.example', apiKey: 'key-b' };

beforeEach(async () => {
  await resetMockBrowser();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('saving', () => {
  test('the pair is written in one storage call', async () => {
    const set = vi.spyOn(getMockBrowser().storage.local, 'set');
    await saveConnection({ serverUrl: ' https://a.example ', apiKey: ' key-a ' });
    expect(set).toHaveBeenCalledTimes(1);
    expect(await readConnection()).toEqual(A);
  });

  test('settings are written in one storage call', async () => {
    const set = vi.spyOn(getMockBrowser().storage.local, 'set');
    await saveSettings({ hotkey: 'Alt+K', hotkeyEnabled: false });
    expect(set).toHaveBeenCalledTimes(1);
  });

  test('a save after a failed settings read leaves other settings alone', async () => {
    const { local } = getMockBrowser().storage;
    await local.set({ gdluxx_hotkey: 'Ctrl+Y', gdluxx_show_sent_marks: false });
    vi.spyOn(local, 'get').mockRejectedValue(new Error('unavailable'));
    await loadSettings();
    await saveConnection(A);
    expect(local.dump()).toMatchObject({ gdluxx_hotkey: 'Ctrl+Y', gdluxx_show_sent_marks: false });
  });
});

describe('resolveConnectionInput', () => {
  test('a blank key keeps the saved one', async () => {
    await saveConnection(A);
    expect(await resolveConnectionInput(B.serverUrl, '')).toEqual({
      ok: true,
      connection: { serverUrl: B.serverUrl, apiKey: A.apiKey },
    });
  });

  test('reports which field is wrong', async () => {
    expect(await resolveConnectionInput('nope', 'k')).toMatchObject({ field: 'serverUrl' });
    expect(await resolveConnectionInput(A.serverUrl, ' ')).toMatchObject({ field: 'apiKey' });
  });

  test('a failed read of the saved key rejects instead of reporting it missing', async () => {
    vi.spyOn(getMockBrowser().storage.local, 'get').mockRejectedValue(new Error('unavailable'));
    await expect(resolveConnectionInput(A.serverUrl, '')).rejects.toThrow('unavailable');
  });
});

describe('connection changes', () => {
  test('rewritten but identical values are ignored', () => {
    expect(connectionChanged({ [SERVER_URL_KEY]: { oldValue: 'x', newValue: 'x' } })).toBe(false);
    expect(connectionChanged({ [SERVER_URL_KEY]: { oldValue: 'x', newValue: 'y' } })).toBe(true);
    expect(connectionChanged({ gdluxx_hotkey: { oldValue: 'x', newValue: 'y' } })).toBe(false);
  });

  test('rapid A to B saves only ever send complete pairs, one at a time, ending on B', async () => {
    const sent: string[] = [];
    let active = 0;
    let maxActive = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      maxActive = Math.max(maxActive, ++active);
      sent.push(`${new URL(url).origin} ${(init.headers as Record<string, string>).Authorization}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return new Response(JSON.stringify({ success: true, data: {} }));
    });

    let last: Promise<void> = Promise.resolve();
    const onChanged = (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>) => {
      if (connectionChanged(changes)) last = repingAfterConnectionChange();
    };
    getMockBrowser().storage.onChanged.addListener(onChanged);

    await saveConnection(A);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await saveConnection(B);
    await saveConnection(A);
    await saveConnection(B);
    await last;
    getMockBrowser().storage.onChanged.removeListener(onChanged);

    const pairs = ['https://a.example Bearer key-a', 'https://b.example Bearer key-b'];
    expect(sent.every((entry) => pairs.includes(entry))).toBe(true);
    expect(sent.at(-1)).toBe(pairs[1]);
    expect(maxActive).toBe(1);
  });
});

describe('resolveActiveElement', () => {
  test('looks inside our own roots only', () => {
    const host = {} as Element;
    const input = {} as Element;
    const pageElement = {} as Element;
    const root = { host, activeElement: input };
    expect(resolveActiveElement(host, [root])).toBe(input);
    expect(resolveActiveElement(pageElement, [root])).toBe(pageElement);
    expect(resolveActiveElement(host, [{ host, activeElement: null }])).toBe(host);
  });
});
