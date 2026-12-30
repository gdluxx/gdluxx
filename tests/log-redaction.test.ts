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
import { buildLogMeta, redactText, redactValue } from '../src/lib/server/logRedaction';

describe('redactText', () => {
  test.each([
    ['password=hunter2', 'password=[REDACTED]'],
    ['password=pass', 'password=[REDACTED]'],
    ['token: tok', 'token: [REDACTED]'],
    ['password="two words" ok', 'password="[REDACTED]" ok'],
    ["password='two words' ok", "password='[REDACTED]' ok"],
    ['{"password":"a\\"b","id":1}', '{"password":"[REDACTED]","id":1}'],
    ['{\\"password\\":\\"abc\\",\\"id\\":1}', '{\\"password\\":\\"[REDACTED]\\",\\"id\\":1}'],
    ['{"auth":"Bearer abc.def"}', '{"auth":"Bearer [REDACTED]"}'],
    ['Authorization: Basic dXNlcg==', 'Authorization: [REDACTED]'],
    ['Cookie: a=1; b=2; c=3', 'Cookie: [REDACTED]'],
    ['https://x.test/?api_key=abc', 'https://x.test/?api_key=[REDACTED]'],
    ['https://x.test/?key=abc', 'https://x.test/?key=[REDACTED]'],
    ['http://me:p@ss@host:80/x', 'http://[REDACTED]@host:80/x'],
    ['--password hunter2 --quiet', '--password [REDACTED] --quiet'],
    ['--proxy me:pw@host', '--proxy [REDACTED]'],
    ['"--token","abc"', '"--token","[REDACTED]"'],
  ])('%s', (input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  test.each([
    'apiKeyId: abc123',
    'monkey: banana',
    'https://www.tiktok.com/@someone',
    'https://x.test/a%20b?page=2',
    'Synced cookies for example.test',
  ])('leaves "%s" alone', (text) => {
    expect(redactText(text)).toBe(text);
  });

  test('copes with long junk quickly', () => {
    const junk = ['a.', 'token', '"', '\\', 'a://', 'cookie:a=b;'].map((s) => s.repeat(20_000));
    const start = performance.now();
    for (const text of junk) {
      redactText(text);
    }
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('redactValue', () => {
  test('hides secret fields and keeps useful ones', () => {
    expect(
      redactValue({
        apiKeyId: 'id-1',
        apiKey: 'x',
        newPassword: 'x',
        'access-token': 'x',
        cookies: [{ name: 'a', value: 'x' }],
        proxy: 'me:x@host',
        hasToken: true,
        secret: null,
        nested: { AUTH_SECRET: 'x', count: 2 },
      }),
    ).toEqual({
      apiKeyId: 'id-1',
      apiKey: '[REDACTED]',
      newPassword: '[REDACTED]',
      'access-token': '[REDACTED]',
      cookies: '[REDACTED]',
      proxy: '[REDACTED]',
      hasToken: true,
      secret: null,
      nested: { AUTH_SECRET: '[REDACTED]', count: 2 },
    });
  });

  test('hides the value after a secret flag', () => {
    expect(redactValue(['--password', 'x', '--quiet', 'y'])).toEqual([
      '--password',
      '[REDACTED]',
      '--quiet',
      'y',
    ]);
  });

  test('keeps nested causes and redacts inside them', () => {
    const error = new TypeError('outer', { cause: new Error('token=abc') });
    expect(redactValue({ error })).toMatchObject({
      error: {
        name: 'TypeError',
        message: 'outer',
        stack: expect.stringContaining('outer'),
        cause: { name: 'Error', message: 'token=[REDACTED]' },
      },
    });
  });

  test('handles circular errors and very deep objects', () => {
    const error: Error = new Error('loop');
    error.cause = error;
    expect(redactValue(error)).toMatchObject({ message: 'loop', cause: '[Circular]' });

    let deep: unknown = 'bottom';
    for (let i = 0; i < 50; i++) {
      deep = { deep };
    }
    expect(JSON.stringify(redactValue(deep))).toContain('[Truncated]');
  });

  test('the same object used twice is not circular', () => {
    const shared = { id: 1 };
    expect(redactValue({ a: shared, b: shared })).toEqual({ a: { id: 1 }, b: { id: 1 } });
  });

  test('gives a placeholder when a value cannot be read', () => {
    const broken = {
      safe: 'sentinel',
      get boom(): string {
        throw new Error('sentinel');
      },
    };
    expect(redactValue(broken)).toBe('[REDACTION FAILED]');
  });

  test('handles dates, maps, sets, buffers and bigints', () => {
    expect(
      redactValue({
        date: new Date(0),
        map: new Map([['token', 'x']]),
        set: new Set([1]),
        buffer: Buffer.from('x'),
        big: 5n,
      }),
    ).toEqual({
      date: '1970-01-01T00:00:00.000Z',
      map: { token: '[REDACTED]' },
      set: [1],
      buffer: '[Binary data]',
      big: '5',
    });
  });
});

describe('buildLogMeta', () => {
  test('nothing gets lost when keys clash', () => {
    expect(buildLogMeta([{ id: 1 }, { id: 2 }, { message: 'hi' }, 'text', undefined])).toEqual({
      id: 1,
      args: [{ id: 2 }, { message: 'hi' }, 'text'],
    });
  });
});
