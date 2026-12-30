/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { types } from 'node:util';

const REDACTED = '[REDACTED]';
const REDACTION_FAILED = '[REDACTION FAILED]';
const MAX_DEPTH = 8;
const RESERVED_KEYS = new Set(['level', 'message', 'timestamp', 'args']);

const SECRET_FIELD =
  /(?:password|passwd|passphrase|secret|token|apikey|privatekey|accesskey|authorization|cookies?|credentials?|proxy|jwt)$|^(?:key|secretkey|signingkey|encryptionkey)$/;

const SECRET_NAME =
  '(?:password|passwd|passphrase|secret|token|cookies?|(?:api|private|access|secret|signing|encryption)[-_ ]?key|(?<![a-z0-9])key)';
const ASSIGN = String.raw`(?:\\*["'])?\s{0,8}[=:]\s{0,8}`;
const QUOTED = String.raw`"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|\\+"[^"\\]*(?:\\+")?`;
const BARE = String.raw`(?:[^\s"'},\\]|,(?![\s"'\\]|$)|\\(?!["']))+`;

const TEXT_PATTERNS = [
  /(\b[a-z][a-z0-9+.-]{0,20}:\/\/)([^\s/?#"'<>]*)(?=@)/gi,
  new RegExp(
    String.raw`(cookies?${ASSIGN})([^\s"'=;]+=[^\s"';]*(?:;\s*[^\s"'=;]+(?:=[^\s"';]*)?)*)`,
    'gi',
  ),
  new RegExp(
    `(authorization${ASSIGN})(${QUOTED}|(?:(?:bearer|basic|digest|token)\\s+)?${BARE})`,
    'gi',
  ),
  /(\bbearer\s+)([\w.~+/=-]+)/gi,
  new RegExp(
    String.raw`(--(?:password|passwd|token|secret|key|api-key|cookies?|proxy)(?:\\*["'])?(?:\s*,\s*|\s+|=))(${QUOTED}|${BARE})`,
    'gi',
  ),
  new RegExp(`(${SECRET_NAME}${ASSIGN})(${QUOTED}|${BARE})`, 'gi'),
];

function redactMatch(_match: string, prefix: string, value: string): string {
  const quote = /^\\*["']/.exec(value)?.[0] ?? '';
  const closing = value.length > quote.length && value.endsWith(quote) ? quote : '';
  return `${prefix}${quote}${REDACTED}${closing}`;
}

export function redactText(text: string): string {
  try {
    return TEXT_PATTERNS.reduce((result, pattern) => result.replace(pattern, redactMatch), text);
  } catch {
    return REDACTION_FAILED;
  }
}

function isSecretField(name: string): boolean {
  return SECRET_FIELD.test(name.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

function isError(value: unknown): value is Error {
  return value instanceof Error || types.isNativeError(value);
}

function redactFields(
  entries: Array<[string, unknown]>,
  depth: number,
  ancestors: object[],
): Record<string, unknown> {
  return Object.fromEntries(
    entries.map(([name, value]) => {
      const hidden =
        value !== null && value !== undefined && typeof value !== 'boolean' && isSecretField(name);
      return [name, hidden ? REDACTED : redact(value, depth, ancestors)];
    }),
  );
}

function redactArray(items: unknown[], depth: number, ancestors: object[]): unknown[] {
  return items.map((item, index) => {
    const previous = items[index - 1];
    const followsSecretFlag =
      typeof item === 'string' &&
      typeof previous === 'string' &&
      /^--[\w-]+$/.test(previous) &&
      isSecretField(previous);
    return followsSecretFlag ? REDACTED : redact(item, depth, ancestors);
  });
}

function redact(value: unknown, depth: number, ancestors: object[]): unknown {
  if (typeof value === 'string') {
    return redactText(value);
  }
  if (typeof value === 'bigint' || typeof value === 'symbol') {
    return redactText(String(value));
  }
  if (typeof value === 'function') {
    return '[Function]';
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (ancestors.includes(value)) {
    return '[Circular]';
  }
  if (depth >= MAX_DEPTH) {
    return '[Truncated]';
  }

  const nextDepth = depth + 1;
  const path = [...ancestors, value];

  if (isError(value)) {
    const { name, message, stack, cause } = value;
    const code = (value as NodeJS.ErrnoException).code;
    const fields = Object.entries({ name, message, stack, code, cause });
    return redactFields(
      fields.filter(([, field]) => field !== undefined),
      nextDepth,
      path,
    );
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return '[Binary data]';
  }
  if (Array.isArray(value)) {
    return redactArray(value, nextDepth, path);
  }
  if (value instanceof Set) {
    return redactArray([...value], nextDepth, path);
  }
  if (value instanceof Map) {
    return redactFields(
      [...value].map(([key, item]) => [String(key), item]),
      nextDepth,
      path,
    );
  }
  if ('toJSON' in value && typeof value.toJSON === 'function') {
    return redact(value.toJSON(), nextDepth, path);
  }
  return redactFields(Object.entries(value), nextDepth, path);
}

export function redactValue(value: unknown): unknown {
  try {
    return redact(value, 0, []);
  } catch {
    return REDACTION_FAILED;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function buildLogMeta(args: unknown[]): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  const rest: unknown[] = [];

  for (const arg of args) {
    if (arg === undefined) {
      continue;
    }

    const redacted = redactValue(arg);
    // Winston glues a top level message onto the log line, so errors get their own key.
    const fields = isError(arg) ? { error: redacted } : redacted;
    const fits =
      isRecord(fields) &&
      Object.keys(fields).every((key) => !RESERVED_KEYS.has(key) && !Object.hasOwn(meta, key));

    if (fits) {
      Object.assign(meta, fields);
    } else {
      rest.push(redacted);
    }
  }

  if (rest.length > 0) {
    meta.args = rest;
  }
  return meta;
}
