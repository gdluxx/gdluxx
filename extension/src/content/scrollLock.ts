/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

const AXES = ['overflow-x', 'overflow-y'] as const;

interface SavedOverflow {
  style: CSSStyleDeclaration;
  axis: (typeof AXES)[number];
  value: string;
  priority: string;
}

let saved: SavedOverflow[] | null = null;

export function lockPageScroll(): void {
  if (saved) return;
  saved = [];
  for (const { style } of [document.documentElement, document.body]) {
    for (const axis of AXES) {
      saved.push({
        style,
        axis,
        value: style.getPropertyValue(axis),
        priority: style.getPropertyPriority(axis),
      });
      style.setProperty(axis, 'hidden');
    }
  }
}

export function unlockPageScroll(): void {
  for (const { style, axis, value, priority } of saved ?? []) {
    // The page changed it while we were open, so it's theirs now
    if (style.getPropertyValue(axis) !== 'hidden') continue;
    if (value) style.setProperty(axis, value, priority);
    else style.removeProperty(axis);
  }
  saved = null;
}
