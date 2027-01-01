/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { ClientError } from '$lib/server/clientError';
import { GITHUB } from '$lib/server/constants';

const BINARY_NAME = 'gallery-dl.bin';
const CHECKSUMS_NAME = 'SHA256SUMS';

const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'codeberg.org',
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_REDIRECTS = 5;

const METADATA_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const MAX_METADATA_BYTES = 5 * 1024 * 1024;
const MAX_BINARY_BYTES = 200 * 1024 * 1024;

const releaseSchema = z.object({
  tag_name: z.string(),
  assets: z.array(
    z.object({
      name: z.string(),
      browser_download_url: z.string(),
      digest: z.string().nullish(),
    }),
  ),
});

export type Release = z.infer<typeof releaseSchema> & { version: string };

function assertAllowedUrl(url: URL): void {
  if (url.protocol !== 'https:' || url.port !== '' || !ALLOWED_HOSTS.has(url.hostname)) {
    throw new ClientError(`The release source pointed somewhere unexpected (${url.host}).`, 502);
  }
}

async function fetchFromReleaseHost(startUrl: string, signal: AbortSignal): Promise<Response> {
  let url = new URL(startUrl);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    assertAllowedUrl(url);
    const response = await fetch(url, {
      headers: { 'User-Agent': 'gdluxx' },
      redirect: 'manual',
      signal,
    });

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new ClientError(`${url.hostname} answered with an error (${response.status}).`, 502);
    }
    return response;
  }
  throw new ClientError('The release source redirected too many times.', 502);
}

async function* limitBytes(response: Response, maxBytes: number): AsyncGenerator<Uint8Array> {
  if (!response.body) {
    throw new ClientError('The release source sent an empty response.', 502);
  }
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.byteLength;
    if (received > maxBytes) {
      throw new ClientError('The release source sent more data than expected.', 502);
    }
    yield chunk;
  }
}

async function fetchText(url: string): Promise<string> {
  const response = await fetchFromReleaseHost(url, AbortSignal.timeout(METADATA_TIMEOUT_MS));
  const chunks: Uint8Array[] = [];
  for await (const chunk of limitBytes(response, MAX_METADATA_BYTES)) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchLatestRelease(): Promise<Release> {
  try {
    const release = releaseSchema.parse(JSON.parse(await fetchText(GITHUB.LATEST_RELEASE_URL)));
    const version = release.tag_name.trim().match(/^v?(\d+\.\d+\.\d+)$/)?.[1];
    if (!version) {
      throw new Error(`Unexpected release tag: ${release.tag_name}`);
    }
    return { ...release, version };
  } catch (error) {
    if (error instanceof ClientError) {
      throw error;
    }
    throw new ClientError("Couldn't get the latest gallery-dl release. Try again later.", 502, {
      cause: error,
    });
  }
}

async function fetchExpectedSha256(release: Release): Promise<string> {
  const digest = release.assets
    .find((asset) => asset.name === BINARY_NAME)
    ?.digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1];
  if (digest) {
    return digest.toLowerCase();
  }

  const checksums = release.assets.find((asset) => asset.name === CHECKSUMS_NAME);
  if (checksums) {
    for (const line of (await fetchText(checksums.browser_download_url)).split(/\r?\n/)) {
      const [, sha256, name] = line.match(/^([0-9a-f]{64}) [ *](.+)$/i) ?? [];
      if (name === BINARY_NAME) {
        return sha256.toLowerCase();
      }
    }
  }
  throw new ClientError('This release has no checksum for gallery-dl, so it was skipped.', 502);
}

export async function downloadVerifiedBinary(release: Release, destination: string): Promise<void> {
  const binary = release.assets.find((asset) => asset.name === BINARY_NAME);
  if (!binary) {
    throw new ClientError(`The latest release doesn't include ${BINARY_NAME}.`, 502);
  }

  try {
    const expected = await fetchExpectedSha256(release);
    const response = await fetchFromReleaseHost(
      binary.browser_download_url,
      AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    );
    const hash = createHash('sha256');
    await pipeline(
      Readable.from(limitBytes(response, MAX_BINARY_BYTES)),
      async function* (chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(destination, { flags: 'wx', mode: 0o600, flush: true }),
    );
    if (hash.digest('hex') !== expected) {
      throw new ClientError("The download didn't match its checksum, so it was thrown out.", 502);
    }
  } catch (error) {
    if (error instanceof ClientError) {
      throw error;
    }
    throw new ClientError('Downloading gallery-dl failed. Check the logs for details.', 502, {
      cause: error,
    });
  }
}
