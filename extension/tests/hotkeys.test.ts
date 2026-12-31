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
import { captureHotkey, findHotkeyConflict, matchesHotkey } from '#utils/hotkeys';

function press(key: string, modifiers: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...modifiers,
  } as KeyboardEvent;
}

describe('hotkey round trips', () => {
  test.each([
    ['Ctrl+Space', press(' ', { ctrlKey: true })],
    ['Ctrl++', press('+', { ctrlKey: true })],
    ['Ctrl+Shift++', press('+', { ctrlKey: true, shiftKey: true })],
    ['Ctrl+E', press('e', { ctrlKey: true })],
    ['Alt+ArrowUp', press('ArrowUp', { altKey: true })],
  ])('%s is captured and then matched', (combo, event) => {
    expect(captureHotkey(event)).toBe(combo);
    expect(matchesHotkey(event, combo)).toBe(true);
  });

  test('older saved strings still work', () => {
    expect(matchesHotkey(press('l', { altKey: true }), 'alt+l')).toBe(true);
    expect(matchesHotkey(press('k', { metaKey: true }), 'Cmd+K')).toBe(true);
  });

  test('a combo missing its key matches nothing useful', () => {
    expect(matchesHotkey(press('+', { ctrlKey: true }), 'Ctrl+')).toBe(false);
  });

  test('modifiers have to match exactly', () => {
    expect(matchesHotkey(press('+', { ctrlKey: true, shiftKey: true }), 'Ctrl++')).toBe(false);
    expect(matchesHotkey(press(' '), 'Ctrl+Space')).toBe(false);
  });

  test('nothing is captured without both a modifier and a key', () => {
    expect(captureHotkey(press('a'))).toBeNull();
    expect(captureHotkey(press('Control', { ctrlKey: true }))).toBeNull();
  });

  test('conflicts are spotted for plus', () => {
    const settings = { hotkey: 'ctrl++', sendTabHotkey: '', galleryHotkey: '' };
    expect(findHotkeyConflict('Ctrl++', settings, 'galleryHotkey')).toBe('Overlay toggle');
  });
});
