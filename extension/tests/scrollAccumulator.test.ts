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
import { configure, count, isActive, reset, snapshot } from '#utils/scrollAccumulator';
import type { TargetedExtractionConfig } from '#src/content/types';

const SETTLE_MS = 400;

class FakeElement {
  isConnected = true;
  children: FakeElement[] = [];
  constructor(private attrs: Record<string, string> = {}) {}
  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  matches(selector: string) {
    return selector === 'img' && 'img' in this.attrs;
  }
  querySelectorAll(selector: string) {
    return this.children.filter((child) => child.matches(selector));
  }
}

class FakeObserver {
  static live = new Set<FakeObserver>();
  target: unknown = null;
  options: MutationObserverInit = {};
  constructor(private callback: (records: unknown[]) => void) {}
  observe(target: unknown, options: MutationObserverInit) {
    this.target = target;
    this.options = options;
    FakeObserver.live.add(this);
  }
  disconnect() {
    FakeObserver.live.delete(this);
  }
  emit(records: unknown[]) {
    this.callback(records);
  }
}

const body = new FakeElement();
let container: FakeElement | null = null;

const image = (url: string, attr = 'src') => new FakeElement({ img: '', [attr]: url });

const observerOf = (target: FakeElement | null) =>
  [...FakeObserver.live].find((observer) => observer.target === target);

function config(attr = 'src', selector = '#grid'): TargetedExtractionConfig {
  return {
    mode: 'targeted',
    container: { via: 'selector', selector },
    images: { via: 'selector', selector: 'img', attr },
  };
}

function append(target: FakeElement, ...nodes: FakeElement[]) {
  target.children.push(...nodes);
  observerOf(target)?.emit([{ type: 'childList', addedNodes: nodes }]);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  container = null;
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('MutationObserver', FakeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback());
  vi.stubGlobal('location', { href: 'https://example.com/' });
  vi.stubGlobal('document', {
    body,
    querySelector: (selector: string) => {
      if (selector === '##') throw new SyntaxError('bad selector');
      return container;
    },
  });
});

afterEach(() => {
  reset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('scroll accumulator', () => {
  test('picks up a container that shows up late', () => {
    configure(config());
    expect(isActive()).toBe(false);

    container = new FakeElement();
    container.children = [image('/a.jpg')];
    observerOf(body)?.emit([]);
    vi.advanceTimersByTime(SETTLE_MS);

    expect(isActive()).toBe(true);
    expect(snapshot()).toEqual(['https://example.com/a.jpg']);
    expect(observerOf(body)).toBeUndefined();
  });

  test('the same settings again retry a missing container', () => {
    configure(config());
    container = new FakeElement();
    configure(config());
    expect(isActive()).toBe(true);
  });

  test('a broken selector does not watch the page forever', () => {
    configure(config('src', '##'));
    expect(FakeObserver.live.size).toBe(0);
  });

  test('a replaced container keeps what was already collected', () => {
    container = new FakeElement();
    container.children = [image('/a.jpg')];
    configure(config());

    container.isConnected = false;
    container = new FakeElement();
    container.children = [image('/b.jpg')];
    configure(config());
    expect(snapshot()).toEqual(['https://example.com/a.jpg', 'https://example.com/b.jpg']);
  });

  test('watches the configured attribute', () => {
    container = new FakeElement();
    const lazy = image('/small.jpg', 'data-full');
    container.children = [lazy];
    configure(config('data-full'));

    const observer = observerOf(container);
    expect(observer?.options.attributeFilter).toContain('data-full');

    lazy.setAttribute('data-full', '/full.jpg');
    observer?.emit([{ type: 'attributes', target: lazy }]);
    vi.advanceTimersByTime(SETTLE_MS);
    expect(snapshot()).toContain('https://example.com/full.jpg');
  });

  test('stops watching once it is full but keeps what it has', () => {
    container = new FakeElement();
    configure(config());
    append(container, ...Array.from({ length: 5001 }, (_, i) => image(`/${i}.jpg`)));
    vi.advanceTimersByTime(SETTLE_MS);

    expect(count()).toBe(5000);
    expect(FakeObserver.live.size).toBe(0);
    expect(console.warn).toHaveBeenCalledOnce();

    container.isConnected = false;
    expect(isActive()).toBe(true);
    expect(FakeObserver.live.size).toBe(0);
  });
});
