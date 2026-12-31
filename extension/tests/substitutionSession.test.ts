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
import { compileSubRules, createSubRule, type Substitute } from '#utils/substitution';
import { createSubstitutionSession, type UrlLists } from '#utils/substitutionSession';

const url = (name: string) => `https://example.com/${name}`;

function lists(images: string[], counts: number[] = []): UrlLists {
  return {
    links: [],
    images,
    linkCounts: {},
    imageCounts: Object.fromEntries(images.map((image, i) => [image, counts[i] ?? 1])),
  };
}

function replace(pattern: string, replacement: string): Substitute {
  return compileSubRules([createSubRule(pattern, replacement)]);
}

const stripSize = replace('-(small|medium|large)', '');

function applyAll(before: UrlLists, substitute: Substitute, selected: string[] = before.images) {
  const session = createSubstitutionSession();
  const applied = session.apply(before, selected, new Set(selected), substitute);
  return { session, applied };
}

describe('URLs that turn into the same one', () => {
  const before = lists([url('a-small'), url('x'), url('a-large')], [5, 2, 4]);

  test('show up once with their counts added', () => {
    const { applied, session } = applyAll(before, stripSize);
    expect(applied.images).toEqual([url('a'), url('x')]);
    expect(applied.imageCounts).toEqual({ [url('a')]: 9, [url('x')]: 2 });
    expect(applied.modifiedCount).toBe(2);
    expect([...applied.newSelection]).toEqual([url('a'), url('x')]);
    expect(session.modifications().get(url('a'))?.initialUrls).toEqual([
      url('a-small'),
      url('a-large'),
    ]);
  });

  test('all come back on undo', () => {
    const { applied, session } = applyAll(before, stripSize);
    const undone = session.reset(applied, applied.newSelection);
    expect(undone.images).toEqual(before.images);
    expect(undone.imageCounts).toEqual(before.imageCounts);
    expect(undone.newSelection).toEqual(new Set(before.images));
    expect(session.modifications().size).toBe(0);
  });

  test('three at once', () => {
    const three = lists([url('a-small'), url('a-medium'), url('a-large')], [1, 2, 3]);
    const { applied, session } = applyAll(three, stripSize);
    expect(applied.imageCounts).toEqual({ [url('a')]: 6 });
    expect(session.reset(applied, applied.newSelection).images).toEqual(three.images);
  });

  test('merging into one that was already there', () => {
    const existing = lists([url('a'), url('a-small')], [3, 2]);
    const { applied, session } = applyAll(existing, stripSize, [url('a-small')]);
    expect(applied.images).toEqual([url('a')]);
    expect(applied.imageCounts).toEqual({ [url('a')]: 5 });

    const undone = session.reset(applied, applied.newSelection);
    expect(undone.images).toEqual(existing.images);
    expect(undone.imageCounts).toEqual(existing.imageCounts);
    expect(undone.newSelection).toEqual(new Set([url('a-small')]));
  });

  test('links and images are merged on their own', () => {
    const both: UrlLists = {
      links: [url('a-small'), url('a-large')],
      images: [url('a-large')],
      linkCounts: { [url('a-small')]: 1, [url('a-large')]: 2 },
      imageCounts: { [url('a-large')]: 7 },
    };
    const { applied, session } = applyAll(both, stripSize, both.links);
    expect(applied.linkCounts).toEqual({ [url('a')]: 3 });
    expect(applied.imageCounts).toEqual({ [url('a')]: 7 });
    expect(session.reset(applied, applied.newSelection)).toMatchObject(both);
  });
});

test('undo goes back past several applies', () => {
  const before = lists([url('a-small'), url('a-large'), url('b')], [1, 2, 3]);
  const { applied, session } = applyAll(before, stripSize);
  const again = session.apply(
    applied,
    applied.images,
    applied.newSelection,
    replace('/[ab]$', '/c'),
  );
  expect(again.images).toEqual([url('c')]);
  expect(again.imageCounts).toEqual({ [url('c')]: 6 });
  expect(again.modifiedCount).toBe(3);

  const undone = session.reset(again, again.newSelection);
  expect(undone.images).toEqual(before.images);
  expect(undone.imageCounts).toEqual(before.imageCounts);
  expect(undone.newSelection).toEqual(new Set(before.images));
});

test('changing a URL back by hand clears its modified mark', () => {
  const { applied, session } = applyAll(lists([url('a')]), replace('/a$', '/b'));
  const back = session.apply(applied, applied.images, new Set(), replace('/b$', '/a'));
  expect(back.images).toEqual([url('a')]);
  expect(session.modifications().size).toBe(0);
});

test('images picked up while scrolling survive undo', () => {
  const before = lists([url('a-small'), url('a-large')]);
  const { applied, session } = applyAll(before, stripSize);
  expect(session.isReplaced(url('a-small'))).toBe(true);

  const scrolled = lists([...applied.images, url('new'), url('a-small')]);
  const undone = session.reset(scrolled, new Set([url('new')]));
  expect(undone.images).toEqual([...before.images, url('new')]);
  expect([...undone.newSelection]).toEqual([url('new')]);
});

test('a row picked after rules ran by themselves undoes to all its URLs', () => {
  const before = lists([url('a-small'), url('a-large')]);
  const session = createSubstitutionSession();
  const applied = session.apply(before, before.images, new Set(), stripSize);
  expect(applied.newSelection.size).toBe(0);
  expect(session.reset(applied, new Set([url('a')])).newSelection).toEqual(new Set(before.images));
});

test('a rule that makes a javascript: link changes nothing', () => {
  const before = lists([url('a')]);
  const { applied, session } = applyAll(before, replace('^https://.*', 'javascript:alert(1)'));
  expect(applied.images).toEqual(before.images);
  expect(applied).toMatchObject({ modifiedCount: 0, blockedCount: 1 });
  expect(session.modifications().size).toBe(0);
});
