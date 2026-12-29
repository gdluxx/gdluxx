/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JobOutput } from '$lib/server/jobs/jobManager';
import { createJobOutputFormatter } from '$lib/utils/jobOutput';

// DOMPurify has no sanitize function without a DOM, so these tests check how it is called.
const sanitize = vi.hoisted(() => vi.fn((html: string, _config: unknown) => html));
vi.mock('dompurify', () => ({ default: { sanitize } }));

const MARKUP = [
  '<img src=x onerror="alert(1)">',
  '<span style="position:fixed">overlay</span>',
  'Falling back to https://example.com/?q=<img/onerror=alert(1)>&amp;',
];

beforeEach(() => {
  sanitize.mockClear();
});

describe('non-terminal job output', () => {
  const types = ['info', 'error', 'fatal', 'status', 'some-future-type'] as Array<
    JobOutput['type']
  >;

  it.each(types)('keeps markup in %s output as literal text', (type) => {
    const format = createJobOutputFormatter();
    for (const data of MARKUP) {
      expect(format({ type, data })).toEqual({ kind: 'text', text: data });
    }
    expect(sanitize).not.toHaveBeenCalled();
  });
});

describe.each(['stdout', 'stderr'] as const)('%s job output', (type) => {
  function render(data: string): string {
    const result = createJobOutputFormatter()({ type, data });
    if (result.kind !== 'terminal') {
      throw new Error(`Expected terminal output, got ${result.kind}`);
    }
    return result.html;
  }

  it('sanitizes with only styled spans allowed', () => {
    render('hello');
    expect(sanitize).toHaveBeenCalledExactlyOnceWith('hello', {
      ALLOWED_TAGS: ['span'],
      ALLOWED_ATTR: ['style'],
    });
  });

  it('escapes markup before sanitizing', () => {
    render('<img src=x onerror=alert(1)>');
    expect(sanitize.mock.calls[0][0]).toBe('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('converts ANSI colors to inline styles', () => {
    expect(render('\u001b[31mred\u001b[0m')).toMatch(/^<span style="color:[^"]+">red<\/span>$/);
  });

  it('styles success and skip lines, including after a carriage return', () => {
    expect(render('\r✔ file.jpg')).toContain('<span style="color: var(--color-success);">');
    expect(render('\r# file.jpg')).toContain(
      '<span style="color: var(--color-muted-foreground);">',
    );
  });
});

it('carries ANSI color across lines of one job but not into another', () => {
  const format = createJobOutputFormatter();
  format({ type: 'stdout', data: '\u001b[31mred' });
  expect(format({ type: 'stdout', data: 'still red' })).toMatchObject({
    html: expect.stringContaining('color:'),
  });
  expect(createJobOutputFormatter()({ type: 'stdout', data: 'plain' })).toEqual({
    kind: 'terminal',
    html: 'plain',
  });
});
