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
import type { ExtractionBundle, ExtractionProfile } from '#src/content/types';
import { connectBackground } from './support/background';
import { getMockBrowser, resetMockBrowser } from './support/mockBrowser';

const PROFILES = 'gdluxx_extraction_profiles';
const VERSION = 'gdluxx_extraction_profiles_version';
const DRAFTS = 'gdluxx_extraction_draft_configs';
const SENT = 'gdluxx_sent_urls';

const local = getMockBrowser().storage.local;
const { get: realGet, set: realSet } = local;
const range = { mode: 'range' as const, startSelector: '#a', endSelector: '#b' };
const draft = { extraction: range, rules: [], applyToPreview: false };

/** Each call is a separate copy of the module, like a separate tab. */
async function openTab() {
  vi.resetModules();
  return {
    ...(await import('#utils/storageExtractionProfiles')),
    ...(await import('#utils/storageSentHistory')),
  };
}
type Tab = Awaited<ReturnType<typeof openTab>>;

function save(tab: Tab, host: string, scope: 'host' | 'path' = 'host') {
  return tab.saveExtractionProfile({
    scope,
    host,
    path: '/album',
    extraction: range,
    rules: [],
    applyToPreview: false,
  });
}

function storedIds(): string[] {
  return Object.keys((local.dump()[PROFILES] as ExtractionBundle).profiles).sort();
}

function failReads(): void {
  local.get = vi.fn().mockRejectedValue(new Error('storage unavailable'));
}

function incoming(overrides: Record<string, unknown>): ExtractionProfile {
  return {
    scope: 'host',
    host: 'new.example',
    extraction: range,
    rules: [],
    applyToPreview: false,
    autoApply: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  } as unknown as ExtractionProfile;
}

beforeEach(async () => {
  await resetMockBrowser();
  connectBackground();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  local.get = realGet;
  local.set = realSet;
  vi.restoreAllMocks();
  connectBackground();
});

describe('several tabs', () => {
  test('a lookup in one tab keeps what another tab saved', async () => {
    const a = await openTab();
    const b = await openTab();
    await save(a, 'a.example');
    await save(b, 'b.example');

    expect((await a.getProfileForUrl('https://a.example/'))?.id).toBe('host::a.example');
    expect((await a.getProfileForUrl('https://b.example/'))?.id).toBe('host::b.example');
    await a.renameExtractionProfile('host::a.example', 'flush');
    expect(storedIds()).toEqual(['host::a.example', 'host::b.example']);
  });

  test('overlapping saves all land', async () => {
    const a = await openTab();
    const b = await openTab();
    await Promise.all([save(a, 'a.example'), save(b, 'b.example'), save(a, 'c.example')]);
    expect(storedIds()).toHaveLength(3);
  });

  test('a lookup does not bring back a profile deleted meanwhile', async () => {
    const a = await openTab();
    const b = await openTab();
    await save(a, 'a.example');
    const lookup = a.getProfileForUrl('https://a.example/');
    await b.deleteExtractionProfile('host::a.example');
    await lookup;
    await save(b, 'b.example');
    expect(storedIds()).toEqual(['host::b.example']);
  });
});

describe('lookup', () => {
  test('records the last use and prefers the narrower scope', async () => {
    const tab = await openTab();
    const { id } = await save(tab, 'a.example', 'path');
    await save(tab, 'a.example');
    vi.spyOn(Date, 'now').mockReturnValue(9_999_999_999_999);

    expect((await tab.getProfileForUrl('https://a.example/album'))?.id).toBe(id);
    await vi.waitFor(() =>
      expect((local.dump()[PROFILES] as ExtractionBundle).profiles[id].lastUsed).toBe(
        9_999_999_999_999,
      ),
    );
  });

  test('works when the last use cannot be saved', async () => {
    const tab = await openTab();
    await save(tab, 'a.example');
    getMockBrowser().runtime.sendMessage.mockRejectedValue(new Error('no background'));
    expect((await tab.getProfileForUrl('https://a.example/'))?.id).toBe('host::a.example');
  });
});

describe('unreadable profiles', () => {
  test('a failed read blocks every write and export, then recovers by itself', async () => {
    const tab = await openTab();
    await save(tab, 'a.example');
    const before = local.dump();
    failReads();

    expect(await tab.getExtractionStorageStatus()).toMatchObject({
      degraded: true,
      resettable: false,
    });
    await expect(save(tab, 'b.example')).rejects.toBeInstanceOf(tab.ProfileError);
    await expect(tab.exportExtractionProfiles()).rejects.toBeInstanceOf(tab.ProfileError);
    await expect(tab.clearExtractionProfiles()).rejects.toBeInstanceOf(tab.ProfileError);
    await expect(tab.resetExtractionProfiles()).rejects.toBeInstanceOf(tab.ProfileError);
    expect(local.dump()).toEqual(before);

    local.get = realGet;
    expect((await tab.getExtractionStorageStatus()).degraded).toBe(false);
    await save(tab, 'b.example');
    expect(storedIds()).toEqual(['host::a.example', 'host::b.example']);
  });

  test.each([
    ['a list', { version: 1, profiles: [] }],
    ['text', 'junk'],
    ['a damaged profile', { version: 1, profiles: { 'host::x': null } }],
  ])('%s is left alone until it is reset', async (_label, junk) => {
    await local.set({ [PROFILES]: junk });
    const tab = await openTab();

    await expect(save(tab, 'a.example')).rejects.toThrow(tab.UNREADABLE_BUNDLE_MESSAGE);
    await expect(tab.exportExtractionProfiles()).rejects.toThrow(tab.UNREADABLE_BUNDLE_MESSAGE);
    await expect(tab.clearExtractionProfiles()).rejects.toThrow(tab.UNREADABLE_BUNDLE_MESSAGE);
    expect(local.dump()[PROFILES]).toEqual(junk);

    await tab.resetExtractionProfiles();
    await save(tab, 'a.example');
    expect(storedIds()).toEqual(['host::a.example']);
  });

  test('profiles from a newer version cannot be changed or reset', async () => {
    const newer = { [PROFILES]: { version: 2, profiles: {} }, [VERSION]: 2 };
    await local.set(newer);
    const tab = await openTab();
    await expect(save(tab, 'a.example')).rejects.toBeInstanceOf(tab.ProfileError);
    await expect(tab.resetExtractionProfiles()).rejects.toBeInstanceOf(tab.ProfileError);
    expect(local.dump()).toEqual(newer);
  });

  test('healthy profiles cannot be reset', async () => {
    const tab = await openTab();
    await save(tab, 'a.example');
    await expect(tab.resetExtractionProfiles()).rejects.toBeInstanceOf(tab.ProfileError);
    expect(storedIds()).toEqual(['host::a.example']);
  });
});

describe('drafts', () => {
  test('two tabs keep drafts for different hosts', async () => {
    const a = await openTab();
    const b = await openTab();
    await Promise.all([
      a.persistDraftConfig('a.example', draft),
      b.persistDraftConfig('b.example', draft),
    ]);
    expect((await a.loadDraftConfig('b.example'))?.extraction).toEqual(range);
    await a.clearDraftConfig('b.example');
    expect(Object.keys(local.dump()[DRAFTS] as object)).toEqual(['a.example']);
  });

  test('only the newest 50 hosts are kept', async () => {
    const old = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`h${i}`, { config: draft, savedAt: i + 1 }]),
    );
    await local.set({ [DRAFTS]: old });
    await (await openTab()).persistDraftConfig('new.example', draft);
    const kept = Object.keys(local.dump()[DRAFTS] as object);
    expect(kept).toHaveLength(50);
    expect(kept).toContain('new.example');
    expect(kept).not.toContain('h0');
  });

  test('a failed or malformed read is never saved over', async () => {
    const tab = await openTab();
    await tab.persistDraftConfig('a.example', draft);
    const before = local.dump();
    failReads();
    await expect(tab.persistDraftConfig('b.example', draft)).rejects.toThrow();
    expect(local.dump()).toEqual(before);

    local.get = realGet;
    await local.set({ [DRAFTS]: 'junk' });
    await expect(tab.persistDraftConfig('b.example', draft)).rejects.toThrow();
    expect(await tab.loadDraftConfig('b.example')).toBeNull();
    expect(local.dump()[DRAFTS]).toBe('junk');
  });
});

describe('sent history', () => {
  const sent = [{ url: 'https://a.example/1', jobId: 'j1' }];

  test('a failed or malformed read is never saved over', async () => {
    const tab = await openTab();
    await tab.recordSentUrls('a.example', sent);
    const before = local.dump();
    failReads();
    await tab.recordSentUrls('b.example', sent);
    expect(local.dump()).toEqual(before);

    local.get = realGet;
    await local.set({ [SENT]: ['junk'] });
    await tab.recordSentUrls('b.example', sent);
    await expect(tab.clearSentHistory('a.example')).rejects.toThrow();
    expect(local.dump()[SENT]).toEqual(['junk']);
  });

  test('clearing waits for a write that is already running', async () => {
    const tab = await openTab();
    const other = await openTab();
    let finishWrite = () => {};
    const gate = new Promise<void>((resolve) => (finishWrite = resolve));
    const slowSet = vi.fn(async (items: Record<string, unknown>) => {
      await gate;
      await realSet(items);
    });
    local.set = slowSet;

    const recording = tab.recordSentUrls('a.example', sent);
    await vi.waitFor(() => expect(slowSet).toHaveBeenCalled());
    const clearing = other.clearSentHistory();
    finishWrite();
    await Promise.all([recording, clearing]);
    expect(local.dump()[SENT]).toBeUndefined();
  });

  test('job results update the matching entry', async () => {
    const tab = await openTab();
    await tab.recordSentUrls('a.example', sent);
    await local.set({ gdluxx_job_results: [{ jobId: 'j1', url: 'x', status: 'success' }] });
    expect(await tab.reconcileWithJobResults('a.example')).toBe(true);
    expect((await tab.loadSentUrlsForHost('a.example'))[sent[0].url].status).toBe('success');
    expect(await tab.reconcileWithJobResults('a.example')).toBe(false);
  });
});

describe('import', () => {
  async function importAll(profiles: unknown[], tab?: Tab) {
    return (tab ?? (await openTab())).importExtractionProfiles({
      version: 1,
      profiles: Object.fromEntries(profiles.map((p, i) => [`k${i}`, p])),
    } as ExtractionBundle);
  }

  test('bad records are counted and the good one still lands', async () => {
    const result = await importAll([
      null,
      incoming({ extraction: { mode: 'range' } }),
      incoming({ extraction: undefined }),
      incoming({ extraction: { mode: 'targeted' } }),
      incoming({ host: '  ' }),
      incoming({ host: 5 }),
      incoming({ host: '', scope: 'nonsense' }),
      incoming({ scope: 'nonsense' }),
      incoming({ scope: 'origin' }),
      incoming({ rules: [null] }),
      incoming({ name: 7 }),
      incoming({ host: 'good.example' }),
    ]);
    expect(result).toMatchObject({ added: 1, skippedInvalid: 11 });
    expect(storedIds()).toEqual(['host::good.example']);
  });

  test('one missing range selector is fine', async () => {
    const result = await importAll([
      incoming({ extraction: { mode: 'range', startSelector: '#a' } }),
    ]);
    expect(result).toMatchObject({ added: 1, skippedInvalid: 0 });
  });

  test.each([
    [5, 9],
    [9, 5],
  ])('repeated profiles keep the newest one (%d, %d)', async (first, second) => {
    const tab = await openTab();
    const result = await importAll(
      [
        incoming({ host: 'A.example', name: `v${first}`, updatedAt: first }),
        incoming({ host: 'a.example', name: `v${second}`, updatedAt: second }),
      ],
      tab,
    );
    expect(result).toMatchObject({ added: 1, overwritten: 0, skippedDuplicate: 1 });
    expect((await tab.loadExtractionProfiles())[0].name).toBe('v9');
  });

  test('a restore does not replace a profile saved while the dialog was open', async () => {
    const tab = await openTab();
    const plan = await tab.planExtractionImport(
      { version: 1, profiles: { x: incoming({ host: 'a.example' }) } },
      { newerWins: true },
    );
    await save(await openTab(), 'a.example');
    expect(await tab.applyExtractionImportPlan(plan)).toMatchObject({
      added: 0,
      overwritten: 0,
      skippedOlder: 1,
    });
  });
});

test('malformed storage updates are refused', async () => {
  for (const operation of [undefined, {}, { type: 'toString' }, { type: 'saveProfile' }]) {
    expect(await browser.runtime.sendMessage({ action: 'updateStorage', operation })).toMatchObject(
      {
        success: false,
      },
    );
  }
  expect(local.dump()).toEqual({});
});
