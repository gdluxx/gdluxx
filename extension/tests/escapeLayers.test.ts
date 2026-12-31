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
import { handleEscape, pushEscapeLayer } from '#utils/escapeLayers';

const addEventListener = vi.fn();
const removeEventListener = vi.fn();
let cleanups: Array<() => void> = [];

function open(close: () => void, surface?: 'gallery' | 'overlay'): () => void {
  const pop = pushEscapeLayer(close, surface);
  cleanups.push(pop);
  return pop;
}

function pressEscape(overrides: Partial<KeyboardEvent> = {}) {
  const preventDefault = vi.fn();
  handleEscape({
    key: 'Escape',
    isTrusted: true,
    preventDefault,
    ...overrides,
  } as unknown as KeyboardEvent);
  return preventDefault;
}

beforeEach(() => vi.stubGlobal('window', { addEventListener, removeEventListener }));

afterEach(() => {
  cleanups.forEach((cleanup) => cleanup());
  cleanups = [];
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('escape layers', () => {
  test('only the top layer closes, one press at a time', () => {
    const closed: string[] = [];
    open(() => closed.push('overlay'));
    open(() => closed.push('modal'));
    const popDropdown = open(() => {
      closed.push('dropdown');
      popDropdown();
    });

    expect(pressEscape()).toHaveBeenCalledOnce();
    expect(closed).toEqual(['dropdown']);
    pressEscape();
    expect(closed).toEqual(['dropdown', 'modal']);
  });

  test('a gallery opened later stays below the overlay', () => {
    const overlay = vi.fn();
    const gallery = vi.fn();
    const popOverlay = open(overlay);
    open(gallery, 'gallery');

    pressEscape();
    expect(overlay).toHaveBeenCalledOnce();
    expect(gallery).not.toHaveBeenCalled();

    popOverlay();
    pressEscape();
    expect(gallery).toHaveBeenCalledOnce();
  });

  test('faked, held down and unrelated keys close nothing', () => {
    const close = vi.fn();
    open(close);
    pressEscape({ isTrusted: false });
    pressEscape({ repeat: true });
    pressEscape({ isComposing: true });
    pressEscape({ key: 'Enter' });
    expect(close).not.toHaveBeenCalled();
  });

  test('the page is only listened to while something is open', () => {
    const popFirst = open(() => {});
    const popSecond = open(() => {});
    expect(addEventListener).toHaveBeenCalledOnce();
    popFirst();
    popFirst();
    expect(removeEventListener).not.toHaveBeenCalled();
    popSecond();
    expect(removeEventListener).toHaveBeenCalledOnce();
  });
});
