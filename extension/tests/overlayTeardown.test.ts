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
import { lockPageScroll, unlockPageScroll } from '#src/content/scrollLock';
import { createTeardown } from '#src/content/teardown';
import { listenToLocalStorage } from '#src/shared/storageEvents';
import { getMockBrowser, resetMockBrowser } from './support/mockBrowser';

describe('teardown', () => {
  test('runs newest first and only once', () => {
    const order: string[] = [];
    const teardown = createTeardown();
    teardown.add(() => order.push('first'));
    teardown.add(() => order.push('second'));
    teardown.run();
    teardown.run();
    expect(order).toEqual(['second', 'first']);
  });

  test('one failure does not stop the rest', () => {
    const step = vi.fn();
    const teardown = createTeardown();
    teardown.add(step);
    teardown.add(() => {
      throw new Error('Extension context invalidated.');
    });
    expect(() => teardown.run()).not.toThrow();
    expect(step).toHaveBeenCalledOnce();
  });

  test('anything added too late is cleaned up right away', () => {
    const step = vi.fn();
    const teardown = createTeardown();
    teardown.run();
    teardown.add(step);
    expect(step).toHaveBeenCalledOnce();
  });
});

describe('storage listener', () => {
  beforeEach(async () => resetMockBrowser());
  afterEach(() => vi.restoreAllMocks());

  test('stops after being detached', async () => {
    const listener = vi.fn();
    const detach = listenToLocalStorage(listener);
    await getMockBrowser().storage.local.set({ a: 1 });
    detach();
    await getMockBrowser().storage.local.set({ a: 2 });
    expect(listener).toHaveBeenCalledOnce();
  });

  test('detaching survives an extension reload', () => {
    const detach = listenToLocalStorage(() => {});
    vi.spyOn(getMockBrowser().storage.onChanged, 'removeListener').mockImplementationOnce(() => {
      throw new Error('Extension context invalidated.');
    });
    expect(detach).not.toThrow();
    detach();
  });
});

function fakeStyle(initial: Record<string, [string, string]> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getPropertyValue: (name: string) => values.get(name)?.[0] ?? '',
    getPropertyPriority: (name: string) => values.get(name)?.[1] ?? '',
    setProperty: (name: string, value: string, priority = '') => {
      values.set(name, [value, priority]);
    },
    removeProperty: (name: string) => values.delete(name),
    dump: () => Object.fromEntries(values),
  };
}

describe('page scroll lock', () => {
  afterEach(() => {
    unlockPageScroll();
    vi.unstubAllGlobals();
  });

  test('puts the inline styles back how they were', () => {
    const html = fakeStyle({ 'overflow-y': ['scroll', 'important'] });
    const body = fakeStyle();
    vi.stubGlobal('document', { documentElement: { style: html }, body: { style: body } });

    lockPageScroll();
    lockPageScroll();
    expect(html.getPropertyValue('overflow-y')).toBe('hidden');
    expect(body.getPropertyValue('overflow-x')).toBe('hidden');

    unlockPageScroll();
    expect(html.dump()).toEqual({ 'overflow-y': ['scroll', 'important'] });
    expect(body.dump()).toEqual({});
  });

  test('leaves values the page changed in the meantime', () => {
    const html = fakeStyle();
    const body = fakeStyle({ 'overflow-y': ['auto', ''] });
    vi.stubGlobal('document', { documentElement: { style: html }, body: { style: body } });

    lockPageScroll();
    body.setProperty('overflow-y', 'clip');
    unlockPageScroll();
    expect(body.dump()).toEqual({ 'overflow-y': ['clip', ''] });
  });
});
