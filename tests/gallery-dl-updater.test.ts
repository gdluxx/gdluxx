/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RELEASE_URL = 'https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest';
const DOWNLOADS = 'https://codeberg.org/mikf/gallery-dl/releases/download/v2.0.0';
const BINARY_URL = `${DOWNLOADS}/gallery-dl.bin`;
const SUMS_URL = `${DOWNLOADS}/SHA256SUMS`;

const { dataDir, database } = vi.hoisted(() => ({
  dataDir: { path: '' },
  database: { file: '' },
}));

vi.mock('$app/environment', () => ({ dev: false, building: false, browser: false }));
vi.mock('$lib/server/database', async () => {
  const { default: Sqlite } = await import('better-sqlite3');
  return { openDatabase: () => new Sqlite(database.file) };
});
vi.mock('$lib/server/logger', () => ({
  serverLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('$lib/server/constants', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PATHS: {
    get DATA_DIR() {
      return dataDir.path;
    },
    get BIN_FILE() {
      return `${dataDir.path}/gallery-dl.bin`;
    },
  },
  GITHUB: {
    LATEST_RELEASE_URL: 'https://codeberg.org/api/v1/repos/mikf/gallery-dl/releases/latest',
    ACTIVE_USER: 'mikf',
    ACTIVE_REPO: 'gallery-dl',
    ACTIVE_PROVIDER: 'codeberg',
    IS_ARM64: false,
  },
}));

const root = mkdtempSync(join(tmpdir(), 'gdluxx-updater-'));
database.file = join(root, 'test.db');
const db = new Database(database.file);
db.exec(readFileSync(new URL('../src/lib/server/schema.sql', import.meta.url), 'utf8'));

const { readVersionInfo, writeVersionInfo } =
  await import('../src/lib/server/version/versionManager');
const { POST: check } = await import('../src/routes/api/settings/version/+server');
const { POST: update } = await import('../src/routes/api/settings/version/update/+server');

const fakeBinary = (version: string) => `#!/bin/sh\necho ${version}\n`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });

const OLD_BINARY = fakeBinary('1.0.0');
const NEW_BINARY = fakeBinary('2.0.0');
const OLD_INFO = { current: '1.0.0', latestAvailable: '1.0.0', lastChecked: 1_000 };

type Answer = () => Response | Promise<Response>;
let answers: Record<string, Answer>;
const fetchMock = vi.fn(async (input: URL | string, _init?: RequestInit) => {
  const answer = answers[String(input)];
  if (!answer) {
    throw new TypeError(`fetch failed for ${String(input)}`);
  }
  return answer();
});

function release(
  assets: Array<{ name: string; browser_download_url: string; digest?: string }> = [
    { name: 'gallery-dl.bin', browser_download_url: BINARY_URL },
    { name: 'SHA256SUMS', browser_download_url: SUMS_URL },
  ],
): Answer {
  return () => Response.json({ tag_name: 'v2.0.0', assets });
}

function serveBinary(text: string): void {
  answers[BINARY_URL] = () => new Response(text);
  answers[SUMS_URL] = () =>
    new Response(`${sha256('nope')}  gallery-dl.exe\n${sha256(text)}  gallery-dl.bin\n`);
}

async function call(handler: typeof check | typeof update) {
  const response = await handler({ locals: { user: { id: 'user-1' } } } as never);
  return { status: response.status, body: await response.json() };
}

const binFile = () => join(dataDir.path, 'gallery-dl.bin');

async function expectNothingChanged(): Promise<void> {
  expect(readFileSync(binFile(), 'utf8')).toBe(OLD_BINARY);
  expect(readdirSync(dataDir.path)).toEqual(['gallery-dl.bin']);
  expect(await readVersionInfo()).toEqual(OLD_INFO);
}

beforeEach(async () => {
  dataDir.path = mkdtempSync(join(root, 'data-'));
  writeFileSync(binFile(), OLD_BINARY, { mode: 0o755 });
  await writeVersionInfo(OLD_INFO);

  answers = { [RELEASE_URL]: release() };
  serveBinary(NEW_BINARY);
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('checking for updates', () => {
  test('saves the version it found', async () => {
    const { status, body } = await call(check);

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ current: '1.0.0', latestAvailable: '2.0.0' });
    expect((await readVersionInfo()).latestAvailable).toBe('2.0.0');
  });

  test.each<[string, Answer]>([
    ['a server error', () => new Response('nope', { status: 503 })],
    ['a page that is not JSON', () => new Response('<html>')],
    ['a release without a usable tag', () => Response.json({ tag_name: 'nightly', assets: [] })],
    ['no connection', () => Promise.reject(new TypeError('fetch failed'))],
  ])('reports %s and keeps what was saved', async (_name, answer) => {
    answers[RELEASE_URL] = answer;
    const { status, body } = await call(check);

    expect(status).toBe(502);
    expect(body.success).toBe(false);
    await expectNothingChanged();
  });
});

describe('updating', () => {
  test('installs the new binary using one release response', async () => {
    const { status, body } = await call(update);

    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      current: '2.0.0',
      latestAvailable: '2.0.0',
      message: 'Update completed successfully.',
    });
    expect(readFileSync(binFile(), 'utf8')).toBe(NEW_BINARY);
    expect(statSync(binFile()).mode & 0o777).toBe(0o755);
    expect(readdirSync(dataDir.path)).toEqual(['gallery-dl.bin']);
    expect(fetchMock.mock.calls.filter(([url]) => String(url) === RELEASE_URL)).toHaveLength(1);
  });

  test('uses the release digest when there is one', async () => {
    answers[RELEASE_URL] = release([
      {
        name: 'gallery-dl.bin',
        browser_download_url: BINARY_URL,
        digest: `sha256:${sha256(NEW_BINARY)}`,
      },
    ]);
    expect((await call(update)).status).toBe(200);
    expect(readFileSync(binFile(), 'utf8')).toBe(NEW_BINARY);
  });

  test('follows redirects between known hosts', async () => {
    const storageUrl = 'https://release-assets.githubusercontent.com/some-file';
    answers[BINARY_URL] = () => redirectTo(storageUrl);
    answers[storageUrl] = () => new Response(NEW_BINARY);
    expect((await call(update)).status).toBe(200);
  });

  test('installs when there is no binary yet', async () => {
    rmSync(binFile());
    expect((await call(update)).body.data.current).toBe('2.0.0');
  });

  test('skips the download when already up to date', async () => {
    await writeVersionInfo({ ...OLD_INFO, current: '2.0.0' });
    const { body } = await call(update);

    expect(body.data.message).toBe('Already up to date.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('cleans up after an update that got cut off', async () => {
    writeFileSync(`${binFile()}.leftover.tmp`, 'half a file');
    writeFileSync(`${binFile()}.tmp`, 'half a file');
    await call(update);
    expect(readdirSync(dataDir.path)).toEqual(['gallery-dl.bin']);
  });

  test.each<[string, () => void]>([
    ['the checksum is wrong', () => (answers[BINARY_URL] = () => new Response('tampered'))],
    [
      'the checksum list skips gallery-dl.bin',
      () => (answers[SUMS_URL] = () => new Response(`${sha256(NEW_BINARY)}  gallery-dl.exe\n`)),
    ],
    [
      'there is no checksum at all',
      () =>
        (answers[RELEASE_URL] = release([
          { name: 'gallery-dl.bin', browser_download_url: BINARY_URL },
        ])),
    ],
    ['the release has no binary', () => (answers[RELEASE_URL] = release([]))],
    [
      'the download stops early',
      () => (answers[BINARY_URL] = () => new Response(NEW_BINARY.slice(0, 10))),
    ],
    [
      'the connection drops midway',
      () =>
        (answers[BINARY_URL] = () =>
          new Response(
            new ReadableStream({
              start: (controller) => controller.enqueue(Buffer.from('#!/bin')),
              pull: (controller) => controller.error(new TypeError('terminated')),
            }),
          )),
    ],
    [
      'the download never ends',
      () => {
        const chunk = new Uint8Array(16 * 1024 * 1024);
        answers[BINARY_URL] = () =>
          new Response(new ReadableStream({ pull: (controller) => controller.enqueue(chunk) }));
      },
    ],
    [
      'it redirects to an unknown host',
      () => (answers[BINARY_URL] = () => redirectTo('https://example.com/gallery-dl.bin')),
    ],
    [
      'it redirects to plain http',
      () => (answers[BINARY_URL] = () => redirectTo(BINARY_URL.replace('https:', 'http:'))),
    ],
    ['it redirects forever', () => (answers[BINARY_URL] = () => redirectTo(BINARY_URL))],
    ['the binary is a different version', () => serveBinary(fakeBinary('1.9.0'))],
    ['the binary does not run', () => serveBinary('#!/bin/sh\nexit 1\n')],
    [
      'the release check fails',
      () => (answers[RELEASE_URL] = () => new Response('', { status: 500 })),
    ],
  ])('keeps the old binary when %s', async (_name, breakIt) => {
    breakIt();
    const { status, body } = await call(update);

    expect(status).toBe(502);
    expect(body.error).not.toBe('An unexpected error occurred.');
    await expectNothingChanged();
  });

  test('never contacts a host it does not know', async () => {
    answers[BINARY_URL] = () => redirectTo('https://example.com/gallery-dl.bin');
    await call(update);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('example.com'))).toBe(false);
    expect(fetchMock.mock.calls.every(([, init]) => init?.redirect === 'manual')).toBe(true);
  });

  test('turns away a second update or check until the first is done', async () => {
    let finishDownload: () => void = () => undefined;
    const downloadStarted = new Promise<void>((started) => {
      answers[BINARY_URL] = () =>
        new Promise((resolve) => {
          finishDownload = () => resolve(new Response(NEW_BINARY));
          started();
        });
    });

    const first = call(update);
    await downloadStarted;
    expect((await call(update)).status).toBe(409);
    expect((await call(check)).status).toBe(409);

    finishDownload();
    expect((await first).status).toBe(200);
    expect((await call(update)).body.data.message).toBe('Already up to date.');
  });
});
