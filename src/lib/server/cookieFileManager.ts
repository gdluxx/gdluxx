/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { renameSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { PATHS } from '$lib/server/constants';
import { serverLogger as logger } from '$lib/server/logger';
import {
  findCookieDomainForHost,
  isCookieExpired,
  listCookieRevisions,
  type StoredCookie,
} from '$lib/server/cookieBackupManager';

const NETSCAPE_HEADER = '# Netscape HTTP Cookie File';
const COOKIE_FILE_MODE = 0o600;
const COOKIE_DIR_MODE = 0o700;

const SOURCE_FILE = /^.+\.([0-9a-f]{32})\.txt$/;
const SOURCE_TEMP_FILE = /^.+\.txt\.(?:[0-9a-f-]{36}|\d+\.\d+)\.tmp$/;
const OLD_SOURCE_FILE = /^(.+)\.txt(?:\.tmp)?$/;
const JOB_FILE = /^[0-9a-f-]{36}\.txt(?:\.tmp)?$/;

export interface JobCookieFile {
  path: string;
  /** Saves refreshed cookies and deletes the job's copy. Never throws. */
  release: () => Promise<void>;
}

function stripFieldSeparators(value: string): string {
  return value.replace(/[\t\r\n]/g, '');
}

export function sanitizeDomainForFilename(domain: string): string | null {
  const normalized = domain.trim().toLowerCase().replace(/^\./, '');
  if (!normalized || normalized.includes('/') || normalized.includes('\\')) {
    return null;
  }

  const sanitized = normalized.replace(/[^a-z0-9.-]/g, '-');
  if (!sanitized.replace(/[.-]/g, '')) {
    return null;
  }
  return sanitized;
}

export function toNetscapeCookieFile(cookies: StoredCookie[], nowSeconds: number): string {
  const lines = [NETSCAPE_HEADER, ''];

  for (const cookie of cookies) {
    if (isCookieExpired(cookie, nowSeconds)) {
      continue;
    }

    const domain = stripFieldSeparators(cookie.domain);
    const prefix = cookie.httpOnly ? '#HttpOnly_' : '';
    const includeSubdomains = cookie.hostOnly === true ? 'FALSE' : 'TRUE';
    const cookiePath = stripFieldSeparators(cookie.path || '/');
    const secure = cookie.secure ? 'TRUE' : 'FALSE';
    const expiry =
      cookie.session === true || cookie.expirationDate === undefined
        ? 0
        : Math.floor(cookie.expirationDate);

    lines.push(
      [
        `${prefix}${domain}`,
        includeSubdomains,
        cookiePath,
        secure,
        String(expiry),
        stripFieldSeparators(cookie.name),
        stripFieldSeparators(cookie.value),
      ].join('\t'),
    );
  }

  return `${lines.join('\n')}\n`;
}

function jobCookiesDir(): string {
  return path.join(PATHS.COOKIES_DIR, 'jobs');
}

function hasUsableCookies(contents: string, nowSeconds: number): boolean {
  return contents.split(/\r?\n/).some((line) => {
    if (line.startsWith('#') && !line.startsWith('#HttpOnly_')) {
      return false;
    }
    const fields = line.split('\t');
    if (fields.length !== 7) {
      return false;
    }
    const expiry = Number(fields[4]);
    return expiry === 0 || expiry > nowSeconds;
  });
}

async function setMode(target: string, mode: number): Promise<void> {
  try {
    await chmod(target, mode);
  } catch (error) {
    logger.warn(`Unable to set permissions on ${target}`, error);
  }
}

async function ensureCookieDirs(): Promise<void> {
  for (const dir of [PATHS.COOKIES_DIR, jobCookiesDir()]) {
    await mkdir(dir, { recursive: true, mode: COOKIE_DIR_MODE });
    await setMode(dir, COOKIE_DIR_MODE);
  }
}

async function writePrivateFile(filePath: string, contents: string): Promise<void> {
  await writeFile(filePath, contents, { encoding: 'utf8', mode: COOKIE_FILE_MODE });
  await setMode(filePath, COOKIE_FILE_MODE);
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.error(`Failed to list cookie files in ${dir}`, error);
    }
    return [];
  }
}

async function removeFile(filePath: string): Promise<void> {
  try {
    await rm(filePath, { force: true });
  } catch (error) {
    logger.error(`Failed to remove cookie file ${filePath}`, error);
  }
}

async function readIfPresent(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function replaceSourceFile(
  sourcePath: string,
  contents: string,
  revision: string,
): Promise<void> {
  const tempPath = `${sourcePath}.${randomUUID()}.tmp`;
  try {
    await writePrivateFile(tempPath, contents);
    // Has to be the sync rename, or a sync/delete could sneak in after the check.
    if (listCookieRevisions()?.has(revision)) {
      renameSync(tempPath, sourcePath);
    }
  } finally {
    await removeFile(tempPath);
  }
}

/** Deletes cached files whose backup was replaced or removed. Never throws. */
export async function sweepCookieFiles(): Promise<void> {
  // List files first, so one made for a brand new sync doesn't get tossed.
  const names = await listFiles(PATHS.COOKIES_DIR);
  const revisions = listCookieRevisions();
  if (!revisions) {
    return;
  }

  const stale = names.filter((name) => {
    const revision = SOURCE_FILE.exec(name)?.[1];
    return revision !== undefined && !revisions.has(revision);
  });
  await Promise.all(stale.map((name) => removeFile(path.join(PATHS.COOKIES_DIR, name))));
}

/** Only safe while no jobs are running. Never throws. */
export async function removeLeftoverCookieFiles(): Promise<void> {
  await sweepCookieFiles();

  const names = await listFiles(PATHS.COOKIES_DIR);
  const leftovers = names.filter((name) => {
    if (SOURCE_FILE.test(name)) {
      return false;
    }
    if (SOURCE_TEMP_FILE.test(name)) {
      return true;
    }
    // People keep their own cookie files in here too, so only grab ones for synced sites.
    const host = OLD_SOURCE_FILE.exec(name)?.[1];
    return host !== undefined && findCookieDomainForHost(host) !== null;
  });
  const jobFiles = (await listFiles(jobCookiesDir())).filter((name) => JOB_FILE.test(name));

  await Promise.all([
    ...leftovers.map((name) => removeFile(path.join(PATHS.COOKIES_DIR, name))),
    ...jobFiles.map((name) => removeFile(path.join(jobCookiesDir(), name))),
  ]);
}

/** Runs the leftover cleanup once per process. */
export function cleanUpCookieFilesOnce(): Promise<void> {
  // Lives on globalThis so a dev reload doesn't delete files from running jobs.
  const g = globalThis as typeof globalThis & { __gdluxxCookieCleanup?: Promise<void> };
  return (g.__gdluxxCookieCleanup ??= removeLeftoverCookieFiles());
}

async function saveRefreshedCookies(
  jobPath: string,
  original: string,
  sourcePath: string,
  revision: string,
): Promise<void> {
  try {
    const contents = await readIfPresent(jobPath);
    if (
      contents !== null &&
      contents !== original &&
      hasUsableCookies(contents, Math.floor(Date.now() / 1000))
    ) {
      await replaceSourceFile(sourcePath, contents, revision);
    }
  } catch (error) {
    logger.error(`Failed to save refreshed cookies to ${sourcePath}`, error);
  }
}

async function removeJobFiles(jobPath: string): Promise<void> {
  await Promise.all([removeFile(jobPath), removeFile(`${jobPath}.tmp`)]);
}

export async function createJobCookieFile(
  jobId: string,
  url: string,
): Promise<JobCookieFile | null> {
  // The queue can start jobs before the server's init hook gets around to this.
  await cleanUpCookieFilesOnce();

  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return null;
  }

  const match = findCookieDomainForHost(hostname);
  if (!match) {
    return null;
  }

  // Named for the job host, not the stored domain key: the fallback lookup can
  // resolve two hosts to the same entry with different applicable subsets, and
  // a shared filename would hand a narrow subset to a host that needs the full
  // set.
  const filename = sanitizeDomainForFilename(hostname);
  if (!filename) {
    logger.warn(`Job host "${hostname}" cannot be mapped to a safe cookie filename`);
    return null;
  }

  const { revision } = match;
  const sourcePath = path.join(PATHS.COOKIES_DIR, `${filename}.${revision}.txt`);
  const jobPath = path.join(jobCookiesDir(), `${jobId}.txt`);
  const nowSeconds = Math.floor(Date.now() / 1000);

  try {
    await ensureCookieDirs();

    let contents = await readIfPresent(sourcePath);
    if (contents === null || !hasUsableCookies(contents, nowSeconds)) {
      if (match.entry.cookies.every((cookie) => isCookieExpired(cookie, nowSeconds))) {
        logger.warn(
          `All stored cookies for domain "${match.domain}" are expired; continuing without cookies`,
        );
        return null;
      }
      contents = toNetscapeCookieFile(match.entry.cookies, nowSeconds);
      await replaceSourceFile(sourcePath, contents, revision);
    }

    await writePrivateFile(jobPath, contents);

    const original = contents;
    let released: Promise<void> | undefined;
    return {
      path: jobPath,
      release: () =>
        (released ??= saveRefreshedCookies(jobPath, original, sourcePath, revision).then(() =>
          removeJobFiles(jobPath),
        )),
    };
  } catch (error) {
    logger.error(`Failed to materialize cookie file for domain "${match.domain}"`, error);
    await removeJobFiles(jobPath);
    return null;
  }
}
