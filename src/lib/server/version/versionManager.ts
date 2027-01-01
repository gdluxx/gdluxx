/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { mkdir, chmod, stat, readdir, rename, rm } from 'fs/promises';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';
import { serverLogger as logger } from '$lib/server/logger';
import { ClientError } from '$lib/server/clientError';
import { PATHS, GITHUB } from '$lib/server/constants';
import type { ReleaseProvider } from '$lib/server/constants';
import { galleryDlEnv } from '$lib/server/galleryDlProcess';
import { createSettingsManager } from '$lib/server/settingsManager';
import {
  downloadVerifiedBinary,
  fetchLatestRelease,
  type Release,
} from '$lib/server/version/releaseDownload';

export interface SourceInfo {
  user: string;
  repo: string;
  isArm64: boolean;
  provider: ReleaseProvider;
}

export function getSourceInfo(): SourceInfo {
  return {
    user: GITHUB.ACTIVE_USER,
    repo: GITHUB.ACTIVE_REPO,
    isArm64: GITHUB.IS_ARM64,
    provider: GITHUB.ACTIVE_PROVIDER,
  };
}

const execFileAsync = promisify(execFile);
const VERSION_TIMEOUT_MS = 60_000;

export interface VersionInfo {
  current: string | null;
  latestAvailable: string | null;
  lastChecked: number | null;
}

export const DEFAULT_VERSION_INFO: VersionInfo = {
  current: null,
  latestAvailable: null,
  lastChecked: null,
};

async function ensureDataDir(): Promise<void> {
  try {
    await mkdir(PATHS.DATA_DIR, { recursive: true });
  } catch (error) {
    logger.error('Failed to create data directory:', PATHS.DATA_DIR, error);
    throw new Error('Failed to ensure data directory exists.', { cause: error });
  }
}

const settingsManager = createSettingsManager('version', DEFAULT_VERSION_INFO, [
  'current',
  'latestAvailable',
  'lastChecked',
]);

export async function readVersionInfo(): Promise<VersionInfo> {
  try {
    await ensureDataDir();
    return await settingsManager.read();
  } catch (error) {
    logger.error('Error reading version from database:', error);
    return { ...DEFAULT_VERSION_INFO };
  }
}

export async function writeVersionInfo(info: VersionInfo): Promise<void> {
  try {
    await ensureDataDir();
    await settingsManager.write(info);
  } catch (error) {
    logger.error('Error writing version to database:', error);
    throw new Error('Failed to write version information.', { cause: error });
  }
}

async function readBinaryVersion(file: string): Promise<string | null> {
  // --version exits before config or postprocessor loading. Adding config or
  // extraction flags here would require the execution guard.
  const { stdout } = await execFileAsync(file, ['--version'], {
    env: galleryDlEnv(),
    timeout: VERSION_TIMEOUT_MS,
  });
  return stdout.match(/(\d+\.\d+\.\d+)/)?.[1] ?? null;
}

export async function getCurrentVersionFromBinary(): Promise<string | null> {
  try {
    await mkdir(PATHS.DATA_DIR, { recursive: true });
    await stat(PATHS.BIN_FILE);

    return await readBinaryVersion(PATHS.BIN_FILE);
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'ENOENT'
    ) {
      logger.info('gallery-dl.bin not found at:', PATHS.BIN_FILE);
    } else {
      logger.error('Error getting current version from binary:', error);
    }
    return null;
  }
}

export async function checkBinaryExists(): Promise<boolean> {
  try {
    await stat(PATHS.BIN_FILE);
    return true;
  } catch {
    return false;
  }
}

async function removeStagedFiles(): Promise<void> {
  const prefix = `${path.basename(PATHS.BIN_FILE)}.`;
  const directory = path.dirname(PATHS.BIN_FILE);
  for (const name of await readdir(directory)) {
    if (name.startsWith(prefix) && name.endsWith('.tmp')) {
      await rm(path.join(directory, name), { force: true });
    }
  }
}

async function installRelease(release: Release): Promise<void> {
  await ensureDataDir();
  // Anything still here is from an update that got cut off
  await removeStagedFiles();

  const stagedFile = `${PATHS.BIN_FILE}.${randomUUID()}.tmp`;
  try {
    await downloadVerifiedBinary(release, stagedFile);
    await chmod(stagedFile, 0o755);

    const stagedVersion = await readBinaryVersion(stagedFile).catch((error) => {
      throw new ClientError("The new gallery-dl won't run here, so the old one was kept.", 502, {
        cause: error,
      });
    });
    if (stagedVersion !== release.version) {
      throw new ClientError(
        `Expected gallery-dl ${release.version} but got ${stagedVersion ?? 'something else'}.`,
        502,
      );
    }
    await rename(stagedFile, PATHS.BIN_FILE);
  } catch (error) {
    await rm(stagedFile, { force: true }).catch((cleanupError) =>
      logger.error('Error cleaning up staged binary:', cleanupError),
    );
    throw error;
  }
}

let busy = false;

// Checks take a turn too, or a slow one could save the old version over a fresh update
async function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  if (busy) {
    throw new ClientError('gallery-dl is already being checked or updated.', 409);
  }
  busy = true;
  try {
    return await task();
  } finally {
    busy = false;
  }
}

async function getInstalledVersion(info: VersionInfo): Promise<string | null> {
  if (!(await checkBinaryExists())) {
    return null;
  }
  return info.current ?? (await getCurrentVersionFromBinary());
}

export function checkForUpdate(): Promise<VersionInfo> {
  return oneAtATime(async () => {
    const release = await fetchLatestRelease();
    const info: VersionInfo = {
      current: await getInstalledVersion(await readVersionInfo()),
      latestAvailable: release.version,
      lastChecked: Date.now(),
    };
    await writeVersionInfo(info);
    return info;
  });
}

export function updateBinary(): Promise<{ info: VersionInfo; updated: boolean }> {
  return oneAtATime(async () => {
    const release = await fetchLatestRelease();
    const current = await getInstalledVersion(await readVersionInfo());
    const updated = current === null || compareVersions(release.version, current) > 0;

    if (updated) {
      logger.info(`Updating gallery-dl from ${current ?? 'unknown'} to ${release.version}`);
      await installRelease(release);
    }
    const info: VersionInfo = {
      current: updated ? release.version : current,
      latestAvailable: release.version,
      lastChecked: Date.now(),
    };
    await writeVersionInfo(info);
    return { info, updated };
  });
}

export function compareVersions(a: string | null, b: string | null): number {
  if (a === null && b === null) {
    return 0;
  }
  if (a === null) {
    return -1;
  }
  if (b === null) {
    return 1;
  }

  const parse: (v: string) => number[] = (v: string): number[] =>
    v.split('.').map((num) => parseInt(num, 10) || 0);
  const versionA: number[] = parse(a);
  const versionB: number[] = parse(b);

  for (let i = 0; i < Math.max(versionA.length, versionB.length); i++) {
    const numA: number = versionA[i] || 0;
    const numB: number = versionB[i] || 0;
    if (numA > numB) {
      return 1;
    }
    if (numA < numB) {
      return -1;
    }
  }
  return 0;
}
