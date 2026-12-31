/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { extr, extrIter } from './gallerizedExtract';
import { extractAll } from './extract';
import { isTargetedConfigValid } from '#src/shared/extractionProfiles';
import { isPreviewUrl } from '#src/shared/urlProtocol';
import type { ExtractionConfig, TargetedExtractionConfig } from '#src/content/types';

export function resolveUrl(raw: string): string | null {
  try {
    const { href } = new URL(raw.trim(), location.href);
    return isPreviewUrl(href) ? href : null;
  } catch {
    return null;
  }
}

export function discoverImages(config: ExtractionConfig): string[] {
  if (config.mode === 'range') {
    return extractAll(config.startSelector, config.endSelector).images;
  }
  return discoverTargetedImages(config);
}

// Built in a separate document so the browser doesn't download every image a second time
function parseDetached(html: string): Element {
  const root = document.implementation.createHTMLDocument('').createElement('div');
  root.innerHTML = html;
  return root;
}

function discoverTargetedImages(config: TargetedExtractionConfig): string[] {
  if (!isTargetedConfigValid(config)) return [];

  const urls = new Set<string>();
  let containerHtml = '';
  let containerEl: Element | null = null;

  const { container } = config;
  if (container.via === 'body') {
    containerEl = document.body;
  } else if (container.via === 'selector') {
    try {
      containerEl = document.querySelector(container.selector);
    } catch {
      return [];
    }
  } else {
    containerHtml = extr(document.body.innerHTML, container.begin, container.end);
  }

  if (!containerEl && !containerHtml) return [];

  const { images } = config;
  if (images.via === 'selector') {
    const root = containerEl ?? parseDetached(containerHtml);
    try {
      for (const el of root.querySelectorAll(images.selector)) {
        const raw = el.getAttribute(images.attr);
        if (raw) {
          const resolved = resolveUrl(raw);
          if (resolved) urls.add(resolved);
        }
      }
    } catch {
      return [];
    }
  } else {
    const html = containerEl?.innerHTML ?? containerHtml;
    for (const raw of extrIter(html, images.begin, images.end)) {
      const resolved = resolveUrl(raw);
      if (resolved) urls.add(resolved);
    }
  }

  return [...urls];
}
