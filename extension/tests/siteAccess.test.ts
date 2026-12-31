/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { beforeEach, describe, expect, test } from 'vitest';
import { getMockBrowser, resetMockBrowser } from './support/mockBrowser';
import { formatOriginPattern } from '#src/shared/originPattern';
import { coversAllPorts, findSiteAccess } from '#src/shared/siteAccess';

const URL_WITH_PORT = 'http://localhost:5173/a?b=1';

function grant(...granted: string[]): void {
  getMockBrowser().permissions.contains.mockImplementation(
    async ({ origins }: { origins: string[] }) => origins.every((o) => granted.includes(o)),
  );
}

beforeEach(resetMockBrowser);

test('the port is only left out when the browser cannot take one', () => {
  expect(formatOriginPattern(URL_WITH_PORT, true)).toBe('http://localhost:5173/*');
  expect(formatOriginPattern(URL_WITH_PORT, false)).toBe('http://localhost/*');
  expect(formatOriginPattern('http://[::1]:80/x', false)).toBe('http://[::1]/*');
  expect(formatOriginPattern('about:blank', false)).toBeNull();
});

test('a pattern covers all ports only when the page has one and the pattern does not', () => {
  expect(coversAllPorts(URL_WITH_PORT, 'http://localhost/*')).toBe(true);
  expect(coversAllPorts(URL_WITH_PORT, 'http://localhost:5173/*')).toBe(false);
  expect(coversAllPorts('https://a.example/', 'https://a.example/*')).toBe(false);
});

describe('findSiteAccess', () => {
  test('finds an exact grant', async () => {
    grant('http://localhost:5173/*');
    expect(await findSiteAccess(URL_WITH_PORT)).toEqual({
      pattern: 'http://localhost:5173/*',
      coversAllPorts: false,
    });
  });

  test('finds a grant for the whole host', async () => {
    grant('http://localhost/*', 'http://localhost:5173/*');
    expect(await findSiteAccess(URL_WITH_PORT)).toEqual({
      pattern: 'http://localhost/*',
      coversAllPorts: true,
    });
  });

  test('finds nothing without a grant or on browser pages', async () => {
    grant();
    expect((await findSiteAccess(URL_WITH_PORT)).pattern).toBeNull();
    expect((await findSiteAccess('about:blank')).pattern).toBeNull();
  });
});
