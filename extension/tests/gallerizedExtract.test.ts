/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { extrIter } from '#utils/gallerizedExtract';
import { discoverImages } from '#utils/gallerizedUtils';

function take(txt: string, begin: string, end: string): string[] {
  const found: string[] = [];
  for (const value of extrIter(txt, begin, end)) {
    found.push(value);
    if (found.length > 50) throw new Error('extraction never finished');
  }
  return found;
}

describe('extrIter', () => {
  test('finds every match', () => {
    expect(take('<a><b>', '<', '>')).toEqual(['a', 'b']);
  });

  test.each([
    ['', ''],
    ['', '>'],
    ['<', ''],
  ])('finishes with markers %j and %j', (begin, end) => {
    expect(() => take('<a><b>', begin, end)).not.toThrow();
  });
});

describe('discoverImages with half filled markers', () => {
  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ['', ''],
    ['src="', ''],
    ['', '"'],
  ])('%j and %j find nothing', (begin, end) => {
    vi.stubGlobal('document', { body: { innerHTML: '<img src="https://a.example/1.jpg">' } });
    const body = { via: 'body' as const };
    const markers = { via: 'string' as const, begin, end };
    const good = { via: 'string' as const, begin: 'src="', end: '"' };

    expect(discoverImages({ mode: 'targeted', container: body, images: markers })).toEqual([]);
    expect(discoverImages({ mode: 'targeted', container: markers, images: good })).toEqual([]);
  });
});
