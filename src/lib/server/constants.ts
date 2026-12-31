/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import path from 'path';
import { arch } from 'node:os';

const isArm64 = arch() === 'arm64';

export type ReleaseProvider = 'github' | 'codeberg';

function getCwd(): string {
  if (typeof process === 'undefined' || !process.cwd) {
    return '.';
  }
  try {
    return process.cwd();
  } catch {
    return '.';
  }
}

let _paths: ReturnType<typeof createPaths> | null = null;

function createPaths() {
  const cwd = getCwd();
  return {
    BIN_FILE: path.join(cwd, 'data', 'gallery-dl.bin'),
    DATA_DIR: path.join(cwd, 'data'),
    CONFIG_FILE: path.join(cwd, 'data', 'config.json'),
    COOKIES_DIR: path.join(cwd, 'data', 'cookies'),
  } as const;
}

function getPaths() {
  if (!_paths) {
    _paths = createPaths();
  }
  return _paths;
}

export const PATHS = {
  get BIN_FILE() {
    return getPaths().BIN_FILE;
  },
  get DATA_DIR() {
    return getPaths().DATA_DIR;
  },
  get CONFIG_FILE() {
    return getPaths().CONFIG_FILE;
  },
  get COOKIES_DIR() {
    return getPaths().COOKIES_DIR;
  },
} as const;

export const TERMINAL = {
  NAME: 'xterm-256color',
  COLS: 120,
  ROWS: 30,
} as const;

export const GITHUB = {
  USER: 'mikf',
  REPO: 'gallery-dl',
  ARM64_USER: 'gdluxx',
  ARM64_REPO: 'gdl-arm',

  get IS_ARM64() {
    return isArm64;
  },
  get ACTIVE_PROVIDER(): ReleaseProvider {
    return isArm64 ? 'github' : 'codeberg';
  },
  get ACTIVE_USER() {
    return isArm64 ? this.ARM64_USER : this.USER;
  },
  get ACTIVE_REPO() {
    return isArm64 ? this.ARM64_REPO : this.REPO;
  },
  get LATEST_RELEASE_URL() {
    if (this.ACTIVE_PROVIDER === 'codeberg') {
      return `https://codeberg.org/api/v1/repos/${this.ACTIVE_USER}/${this.ACTIVE_REPO}/releases/latest`;
    }

    return `https://api.github.com/repos/${this.ACTIVE_USER}/${this.ACTIVE_REPO}/releases/latest`;
  },
} as const;

export const API_LIMITS = {
  MAX_BATCH_URLS: 10000,
  MAX_RETRY_FAILED_JOBS: 500,
} as const;

export const JOB_QUEUE = {
  MAX_CONCURRENT_JOBS: { DEFAULT: 5, MIN: 1, MAX: 100 },
  MAX_CONCURRENT_JOBS_PER_HOST: { MIN: 1, MAX: 100 },
  SAME_HOST_START_DELAY_SECONDS: { MIN: 0, MAX: 3600 },
} as const;

export const SHUTDOWN_TIMEOUT_SECONDS = { DEFAULT: 8, MIN: 1, MAX: 300 } as const;
