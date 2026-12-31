/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { Settings } from './settings';

export interface ParsedHotkey {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface HotkeyValidationResult {
  valid: boolean;
  error?: string;
}

function normalizeKey(key: string): string {
  if (key === ' ' || key === 'Spacebar') return 'Space';
  return key.length === 1 ? key.toUpperCase() : key;
}

function toComparableKey(key: string): string {
  return normalizeKey(key).toLowerCase();
}

export function parseHotkey(hotkey: string): ParsedHotkey {
  const trimmed = hotkey.trim();
  const keyIsPlus = trimmed === '+' || trimmed.endsWith('++');
  const parts = (keyIsPlus ? trimmed.slice(0, -1) : trimmed).split('+');
  const lastPart = parts.pop() ?? '';
  const modifiers = new Set(parts.map((part) => part.toLowerCase()));

  return {
    key: toComparableKey(keyIsPlus ? '+' : lastPart),
    ctrl: modifiers.has('ctrl') || modifiers.has('control'),
    alt: modifiers.has('alt'),
    shift: modifiers.has('shift'),
    meta: modifiers.has('meta') || modifiers.has('cmd') || modifiers.has('command'),
  };
}

export function matchesHotkey(event: KeyboardEvent, definition: string): boolean {
  const hotkey = parseHotkey(definition);
  if (!!hotkey.ctrl !== event.ctrlKey) return false;
  if (!!hotkey.alt !== event.altKey) return false;
  if (!!hotkey.shift !== event.shiftKey) return false;
  if (!!hotkey.meta !== event.metaKey) return false;
  return toComparableKey(event.key ?? '') === hotkey.key;
}

type HotkeySlot = 'hotkey' | 'sendTabHotkey' | 'galleryHotkey';

const HOTKEY_LABELS: Record<HotkeySlot, string> = {
  hotkey: 'Overlay toggle',
  sendTabHotkey: 'Send current tab',
  galleryHotkey: 'Gallery',
};

function hotkeysEqual(a: string, b: string): boolean {
  const pa = parseHotkey(a);
  const pb = parseHotkey(b);
  return (
    pa.key === pb.key &&
    pa.ctrl === pb.ctrl &&
    pa.alt === pb.alt &&
    pa.shift === pb.shift &&
    pa.meta === pb.meta
  );
}

export function findHotkeyConflict(
  candidate: string,
  settings: Pick<Settings, HotkeySlot>,
  exclude: HotkeySlot,
): string | null {
  const slots = Object.keys(HOTKEY_LABELS) as HotkeySlot[];

  for (const slot of slots) {
    if (slot === exclude) continue;
    const combo = settings[slot];
    if (!combo || combo.trim() === '') continue;
    if (hotkeysEqual(candidate, combo)) return HOTKEY_LABELS[slot];
  }

  return null;
}

export function captureHotkey(event: KeyboardEvent): string | null {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');

  const { key } = event;
  if (parts.length === 0 || !key || ['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null;

  return [...parts, normalizeKey(key)].join('+');
}

/** The document only reports the host of a focused shadow root, so look inside our own roots. */
export function resolveActiveElement(
  active: Element | null,
  privateRoots: ReadonlyArray<Pick<ShadowRoot, 'host' | 'activeElement'>>,
): Element | null {
  const root = privateRoots.find(({ host }) => host === active);
  return root?.activeElement ?? active;
}

export function shouldIgnoreForTyping(target: Element | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  const tag = element.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    element.isContentEditable ||
    (element as HTMLInputElement).type === 'text'
  );
}

export function validateHotkey(hotkey: string): HotkeyValidationResult {
  if (!hotkey || hotkey.trim() === '') {
    return { valid: false, error: 'Hotkey cannot be empty' };
  }

  const parts = hotkey.trim().split('+');
  if (parts.length < 2) {
    return {
      valid: false,
      error: 'Hotkey must include at least one modifier (Ctrl/Alt/Shift/Meta) and one key',
    };
  }

  return { valid: true };
}

export function formatHotkeyForDisplay(hotkey: string): string {
  return hotkey;
}
