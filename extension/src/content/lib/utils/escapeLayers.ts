/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

// In paint order, so an open gallery never steals Escape from the overlay sitting on top of it
const SURFACES = ['gallery', 'overlay'] as const;
type Surface = (typeof SURFACES)[number];

interface Layer {
  close: () => void;
  surface: Surface;
}

const layers: Layer[] = [];

function rank(layer: Layer): number {
  return SURFACES.indexOf(layer.surface);
}

export function handleEscape(event: KeyboardEvent): void {
  if (!event.isTrusted || event.isComposing || event.key !== 'Escape') return;
  const top = layers.at(-1);
  if (!top) return;
  event.preventDefault();
  if (!event.repeat) top.close();
}

export function pushEscapeLayer(close: () => void, surface: Surface = 'overlay'): () => void {
  const layer: Layer = { close, surface };
  const above = layers.findIndex((other) => rank(other) > rank(layer));
  if (layers.length === 0) window.addEventListener('keydown', handleEscape);
  layers.splice(above === -1 ? layers.length : above, 0, layer);

  return () => {
    const index = layers.indexOf(layer);
    if (index === -1) return;
    layers.splice(index, 1);
    if (layers.length === 0) window.removeEventListener('keydown', handleEscape);
  };
}
