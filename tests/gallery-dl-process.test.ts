/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, describe, expect, test, vi } from 'vitest';

async function loadMode(mode: 'restricted' | 'unrestricted') {
  vi.stubEnv('GDLUXX_GDL_POLICY', mode);
  vi.stubEnv('AUTH_SECRET', 'auth-secret-sentinel');
  vi.stubEnv('BETTER_AUTH_SECRET', 'better-auth-sentinel');
  vi.stubEnv('SOME_API_TOKEN', 'token-sentinel');
  vi.stubEnv('GDL_CONFIG_TYPE', 'yaml');
  vi.stubEnv('PATH', '/usr/bin');
  vi.stubEnv('HOME', '/home/someone');
  vi.stubEnv('LC_ALL', 'C.UTF-8');
  vi.stubEnv('TZ', 'UTC');
  vi.stubEnv('https_proxy', 'http://proxy.test');
  vi.stubEnv('SSL_CERT_FILE', '/certs.pem');
  vi.resetModules();
  return import('../src/lib/server/galleryDlProcess');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const NEEDED = {
  PATH: '/usr/bin',
  HOME: '/home/someone',
  LC_ALL: 'C.UTF-8',
  TZ: 'UTC',
  https_proxy: 'http://proxy.test',
  SSL_CERT_FILE: '/certs.pem',
};

describe('what gallery-dl gets from the server', () => {
  test('Restricted only passes on what it needs', async () => {
    const env = (await loadMode('restricted')).galleryDlEnv({ TERM: 'xterm' });

    expect(env).toMatchObject({ ...NEEDED, TERM: 'xterm' });
    expect(Object.keys(env)).not.toContain('GDL_CONFIG_TYPE');
    expect(JSON.stringify(env)).not.toMatch(/sentinel/);
  });

  test('Unrestricted passes on everything except the auth secrets', async () => {
    const env = (await loadMode('unrestricted')).galleryDlEnv();

    expect(env).toMatchObject({ ...NEEDED, SOME_API_TOKEN: 'token-sentinel' });
    expect(Object.keys(env)).not.toContain('AUTH_SECRET');
    expect(Object.keys(env)).not.toContain('BETTER_AUTH_SECRET');
  });

  test('only Restricted ignores config files outside gdluxx', async () => {
    const restricted = (await loadMode('restricted')).galleryDlConfigArgs();
    expect(restricted.slice(0, 2)).toEqual(['--config-ignore', '--config']);

    const unrestricted = (await loadMode('unrestricted')).galleryDlConfigArgs();
    expect(unrestricted).toEqual(restricted.slice(1));
  });
});
