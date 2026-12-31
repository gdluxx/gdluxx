/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { isHttpUrl } from '#src/shared/urlProtocol';

export interface SubRule {
  id: string;
  pattern: string;
  replacement: string;
  flags: string;
  enabled: boolean;
  order: number;
}

export interface SubResult {
  modifiedUrl: string;
  modified: boolean;
  // the rules turned it into something that isn't a web link, so it was left alone
  blocked: boolean;
  rulesApplied: string[];
}

export interface SubPreviewItem {
  original: string;
  modified: string;
  changed: boolean;
  rulesApplied: string[];
}

export interface SubPreviewSummary {
  items: SubPreviewItem[];
  changedCount: number;
  scanned: number;
}

export const PREVIEW_SAMPLE_LIMIT = 500;

const DEFAULT_FLAGS = 'g';

function normaliseFlags(flags: string): string {
  if (!flags) return DEFAULT_FLAGS;
  const unique = new Set(flags.split('').filter(Boolean));
  if (!unique.has('g')) {
    unique.add('g');
  }
  return Array.from(unique).join('');
}

export function createSubRule(
  pattern = '',
  replacement = '',
  flags = DEFAULT_FLAGS,
  order = 0,
): SubRule {
  return {
    id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    pattern: pattern.trim(),
    replacement,
    flags: normaliseFlags(flags),
    enabled: true,
    order,
  };
}

export function validateRegexPattern(
  pattern: string,
  flags: string,
): { valid: boolean; error?: string } {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return { valid: false, error: 'Pattern cannot be empty' };
  }

  try {
    new RegExp(trimmed, normaliseFlags(flags));
    return { valid: true };
  } catch (error) {
    return {
      valid: false,
      error: error instanceof Error ? error.message : 'Invalid regex pattern',
    };
  }
}

export type Substitute = (url: string) => SubResult;

export function compileSubRules(rules: readonly SubRule[]): Substitute {
  const compiled: { id: string; regex: RegExp; replacement: string }[] = [];
  const active = rules
    .filter((rule) => rule.enabled && rule.pattern.trim())
    .sort((a, b) => a.order - b.order);

  for (const { id, pattern, flags, replacement } of active) {
    try {
      compiled.push({ id, regex: new RegExp(pattern, normaliseFlags(flags)), replacement });
    } catch (error) {
      console.error(`Substitution rule ${id} failed:`, error);
    }
  }

  return (url) => {
    let current = url;
    const rulesApplied: string[] = [];

    for (const { id, regex, replacement } of compiled) {
      const next = current.replace(regex, replacement);
      if (next !== current) {
        rulesApplied.push(id);
        current = next;
      }
    }

    if (current !== url && !isHttpUrl(current)) {
      return { modifiedUrl: url, modified: false, blocked: true, rulesApplied: [] };
    }
    return { modifiedUrl: current, modified: current !== url, blocked: false, rulesApplied };
  };
}

export function substituteAll(urls: string[], rules: readonly SubRule[]): string[] {
  const substitute = compileSubRules(rules);
  return urls.map((url) => substitute(url).modifiedUrl);
}

export function summarisePreview(
  urls: readonly string[],
  rules: SubRule[],
  limit = 5,
): SubPreviewSummary {
  const items: SubPreviewItem[] = [];
  if (!rules.length || !urls.length) {
    return { items, changedCount: 0, scanned: 0 };
  }

  const substitute = compileSubRules(rules);
  let changedCount = 0;
  for (const url of urls) {
    const result = substitute(url);
    if (!result.modified) continue;
    changedCount += 1;
    if (items.length < limit) {
      items.push({
        original: url,
        modified: result.modifiedUrl,
        changed: true,
        rulesApplied: result.rulesApplied,
      });
    }
  }

  return { items, changedCount, scanned: urls.length };
}
