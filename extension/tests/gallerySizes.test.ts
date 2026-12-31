/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { describe, expect, test } from 'vitest';
import { areThumbSizesUsable, cloneGalleryConfig } from '#src/shared/extractionProfiles';
import type { GalleryDisplayConfig } from '#src/content/types';

const sizesAfterImport = (thumbSizes: unknown) =>
  cloneGalleryConfig({
    thumbSizes,
    gap: 1,
    border: 1,
    buttonCorner: 'top-left',
  } as GalleryDisplayConfig)?.thumbSizes;

describe('gallery thumbnail sizes', () => {
  test.each([
    ['good sizes are left alone', [300, 100, 700], [300, 100, 700]],
    ['one duplicate', [200, 200, 300], [150, 200, 300]],
    ['all the same', [250, 250, 250], [150, 200, 250]],
    ['junk values', [0, 'big', 400], [150, 200, 400]],
    ['too few', [100], [100, 150, 200]],
    ['too many', [100, 200, 300, 400], [100, 200, 300]],
    ['missing', undefined, [150, 200, 300]],
    ['not a list', 5, [150, 200, 300]],
  ])('%s', (_name, input, expected) => {
    expect(sizesAfterImport(input)).toEqual(expected);
    expect(areThumbSizesUsable(expected)).toBe(true);
  });

  test('edits with duplicates or blanks are not usable', () => {
    expect(areThumbSizesUsable([200, 200, 300])).toBe(false);
    expect(areThumbSizesUsable([0, 200, 300])).toBe(false);
    expect(areThumbSizesUsable([150.5, 200, 300])).toBe(false);
  });
});
