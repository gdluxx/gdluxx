/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { PATHS } from '$lib/server/constants';
import { GALLERY_DL_MODE } from '$lib/server/galleryDlMode';

// Format strings can read these, so gallery-dl only gets what it needs to run
const RESTRICTED_VARIABLES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'LANG',
  'LANGUAGE',
  'TZ',
  'TMPDIR',
  'TMP',
  'TEMP',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
]);

const AUTH_SECRETS: ReadonlySet<string> = new Set(['AUTH_SECRET', 'BETTER_AUTH_SECRET']);

function isPassedOn(name: string): boolean {
  if (GALLERY_DL_MODE === 'unrestricted') {
    return !AUTH_SECRETS.has(name);
  }
  return RESTRICTED_VARIABLES.has(name.toUpperCase()) || name.startsWith('LC_');
}

export function galleryDlEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => isPassedOn(name));
  return { ...Object.fromEntries(inherited), ...extra } as NodeJS.ProcessEnv;
}

export function galleryDlConfigArgs(): string[] {
  const configArgs = ['--config', PATHS.CONFIG_FILE];
  return GALLERY_DL_MODE === 'restricted' ? ['--config-ignore', ...configArgs] : configArgs;
}
