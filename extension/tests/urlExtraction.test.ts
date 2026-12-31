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
import { parseSrcSet } from '#utils/extract';
import { resolveUrl } from '#utils/gallerizedUtils';
import { isHttpUrl, isPreviewUrl } from '#src/shared/urlProtocol';

describe('parseSrcSet', () => {
  test.each([
    ['a.jpg 1x, b.jpg 2x', ['a.jpg', 'b.jpg']],
    ['a.jpg, b.jpg', ['a.jpg', 'b.jpg']],
    ['a.jpg 1x,b.jpg 2x', ['a.jpg', 'b.jpg']],
    [
      'https://cdn.example/w_200,h_100/a.jpg 200w, https://cdn.example/w_400,h_200/a.jpg 400w',
      ['https://cdn.example/w_200,h_100/a.jpg', 'https://cdn.example/w_400,h_200/a.jpg'],
    ],
    ['data:image/png;base64,AAAA 1x, b.png 2x', ['data:image/png;base64,AAAA', 'b.png']],
    ['a.jpg size(1, 2), b.jpg', ['a.jpg', 'b.jpg']],
    ['\n  a.jpg 100w 50h,\n\t b.jpg\n', ['a.jpg', 'b.jpg']],
    [' , a.jpg,, ', ['a.jpg']],
    ['', []],
  ])('%j', (srcset, expected) => {
    expect(parseSrcSet(srcset)).toEqual(expected);
  });
});

test.each([
  ['https://example.com/a.jpg', true, true],
  ['http://example.com/a.jpg', true, true],
  ['data:image/png;base64,AAAA', false, true],
  ['blob:https://example.com/1234', false, true],
  ['javascript:alert(1)', false, false],
  ['file:///etc/passwd', false, false],
  ['not a url', false, false],
])('%s: send %s, preview %s', (url, sendable, previewable) => {
  expect(isHttpUrl(url)).toBe(sendable);
  expect(isPreviewUrl(url)).toBe(previewable);
});

describe('resolveUrl', () => {
  beforeEach(() => vi.stubGlobal('location', { href: 'https://example.com/gallery/' }));
  afterEach(() => vi.unstubAllGlobals());

  test('keeps page images and drops script links', () => {
    expect(resolveUrl('a.jpg')).toBe('https://example.com/gallery/a.jpg');
    expect(resolveUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(resolveUrl(' javascript:alert(1)')).toBeNull();
  });
});
