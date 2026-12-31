/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type { Substitute, SubResult } from './substitution';

export interface UrlLists {
  links: string[];
  images: string[];
  linkCounts: Record<string, number>;
  imageCounts: Record<string, number>;
}

export interface UrlModification {
  modifiedUrl: string;
  initialUrl: string;
  initialUrls: string[];
}

export interface SessionApplyResult extends UrlLists {
  newSelection: Set<string>;
  modifiedCount: number;
  blockedCount: number;
}

// Keeps the lists as they were before any substitutions, and rebuilds what's
// shown from those. That way several URLs can turn into the same one and undo
// still gets all of them back.
export function createSubstitutionSession() {
  let original: UrlLists = emptyLists();
  const replacements = new Map<string, string>();
  const wasSelected = new Set<string>();

  function clear(): void {
    original = emptyLists();
    replacements.clear();
    wasSelected.clear();
  }

  function shownUrl(url: string): string {
    return replacements.get(url) ?? url;
  }

  function originalUrls(): Set<string> {
    return new Set([...original.links, ...original.images]);
  }

  // Scrolling can add more URLs in between applies
  function addNewUrls(lists: UrlLists): void {
    const modified = new Set(replacements.values());
    const isNew = (url: string) => !modified.has(url) && !replacements.has(url);
    const links = appendMissing(original.links, lists.links.filter(isNew));
    const images = appendMissing(original.images, lists.images.filter(isNew));
    original = {
      links,
      images,
      linkCounts: { ...pickCounts(links, lists.linkCounts), ...original.linkCounts },
      imageCounts: { ...pickCounts(images, lists.imageCounts), ...original.imageCounts },
    };
  }

  function rememberSelection(selected: ReadonlySet<string>): void {
    const modified = new Set(replacements.values());
    for (const url of originalUrls()) {
      if (replacements.has(url) || modified.has(url)) continue;
      if (selected.has(url)) wasSelected.add(url);
      else wasSelected.delete(url);
    }
  }

  function apply(
    lists: UrlLists,
    urls: Iterable<string>,
    selected: ReadonlySet<string>,
    substitute: Substitute,
  ): SessionApplyResult {
    addNewUrls(lists);
    rememberSelection(selected);

    const results = new Map<string, SubResult>();
    for (const url of urls) results.set(url, substitute(url));

    let modifiedCount = 0;
    let blockedCount = 0;
    for (const url of originalUrls()) {
      const result = results.get(shownUrl(url));
      if (result?.blocked) blockedCount++;
      if (!result?.modified) continue;
      modifiedCount++;
      if (result.modifiedUrl === url) replacements.delete(url);
      else replacements.set(url, result.modifiedUrl);
    }

    if (modifiedCount === 0) {
      return { ...lists, newSelection: new Set(selected), modifiedCount, blockedCount };
    }

    const links = mergeShown(original.links, original.linkCounts, shownUrl);
    const images = mergeShown(original.images, original.imageCounts, shownUrl);
    return {
      links: links.urls,
      images: images.urls,
      linkCounts: links.counts,
      imageCounts: images.counts,
      newSelection: new Set([...selected].map((url) => results.get(url)?.modifiedUrl ?? url)),
      modifiedCount,
      blockedCount,
    };
  }

  function modifications(): Map<string, UrlModification> {
    const mods = new Map<string, UrlModification>();
    for (const [initialUrl, modifiedUrl] of replacements) {
      const existing = mods.get(modifiedUrl);
      if (existing) existing.initialUrls.push(initialUrl);
      else mods.set(modifiedUrl, { modifiedUrl, initialUrl, initialUrls: [initialUrl] });
    }
    return mods;
  }

  function reset(
    lists: UrlLists,
    selected: ReadonlySet<string>,
  ): UrlLists & { newSelection: Set<string> } {
    addNewUrls(lists);

    const sources = new Map<string, string[]>();
    for (const url of originalUrls()) {
      const shown = shownUrl(url);
      sources.set(shown, [...(sources.get(shown) ?? []), url]);
    }

    const modified = new Set(replacements.values());
    const newSelection = new Set<string>();
    for (const url of selected) {
      const candidates = modified.has(url) ? (sources.get(url) ?? [url]) : [url];
      const previous = modified.has(url) ? candidates.filter((u) => wasSelected.has(u)) : [];
      for (const source of previous.length > 0 ? previous : candidates) newSelection.add(source);
    }

    const restored = { ...original, newSelection };
    clear();
    return restored;
  }

  return {
    apply,
    reset,
    clear,
    modifications,
    isReplaced: (url: string) => replacements.has(url),
  };
}

function emptyLists(): UrlLists {
  return { links: [], images: [], linkCounts: {}, imageCounts: {} };
}

function appendMissing(existing: string[], candidates: string[]): string[] {
  return [...new Set([...existing, ...candidates])];
}

function pickCounts(urls: string[], counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    urls.filter((url) => counts[url] !== undefined).map((url) => [url, counts[url]]),
  );
}

function mergeShown(
  urls: string[],
  counts: Record<string, number>,
  shownUrl: (url: string) => string,
): { urls: string[]; counts: Record<string, number> } {
  const merged = new Map<string, number>();
  for (const url of urls) {
    const shown = shownUrl(url);
    merged.set(shown, (merged.get(shown) ?? 0) + (counts[url] ?? 1));
  }
  return { urls: [...merged.keys()], counts: Object.fromEntries(merged) };
}
