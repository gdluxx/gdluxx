/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { randomUuid } from '#src/shared/uuid';
import { getMockBrowser, resetMockBrowser } from './support/mockBrowser';

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function stubInsecureContextCrypto(fill?: (bytes: Uint8Array) => void): ReturnType<typeof vi.fn> {
  const realGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  const getRandomValues = vi.fn((array: ArrayBufferView<ArrayBuffer>) => {
    if (fill && array instanceof Uint8Array) {
      fill(array);
      return array;
    }
    return realGetRandomValues(array);
  });

  vi.stubGlobal('crypto', { getRandomValues });
  return getRandomValues;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('randomUuid', () => {
  test('uses crypto.randomUUID when available', () => {
    const nativeUuid = '11111111-2222-4333-8444-555555555555';
    const randomUUID = vi.fn(() => nativeUuid);
    const getRandomValues = vi.fn();
    vi.stubGlobal('crypto', { randomUUID, getRandomValues });

    expect(randomUuid()).toBe(nativeUuid);
    expect(randomUUID).toHaveBeenCalledOnce();
    expect(getRandomValues).not.toHaveBeenCalled();
  });

  test('falls back to crypto.getRandomValues when crypto.randomUUID is unavailable', () => {
    const getRandomValues = stubInsecureContextCrypto();

    const first = randomUuid();
    const second = randomUuid();

    expect(getRandomValues).toHaveBeenCalledTimes(2);
    expect(first).toMatch(UUID_V4_PATTERN);
    expect(second).toMatch(UUID_V4_PATTERN);
    expect(first).not.toBe(second);
  });

  test('sets RFC 9562 v4 version and variant bits for all-zero and all-0xff inputs', () => {
    stubInsecureContextCrypto((bytes) => bytes.fill(0x00));
    expect(randomUuid()).toBe('00000000-0000-4000-8000-000000000000');

    stubInsecureContextCrypto((bytes) => bytes.fill(0xff));
    expect(randomUuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });
});

describe('insecure-context regression checks', () => {
  beforeEach(async () => {
    await resetMockBrowser();
  });

  test('toastStore.success succeeds when crypto.randomUUID is unavailable', async () => {
    stubInsecureContextCrypto();
    const { toastStore } = await import('#src/content/lib/stores/toast');

    const id = toastStore.success('Imported extraction profiles.');
    expect(id).toMatch(UUID_V4_PATTERN);
    toastStore.clear();
  });

  test('sendUrls succeeds when crypto.randomUUID is unavailable', async () => {
    stubInsecureContextCrypto();
    const browser = getMockBrowser();
    await browser.storage.local.set({
      gdluxx_server_url: 'http://192.168.1.50:7555',
      gdluxx_api_key: 'test-api-key',
    });

    let sentBatchId: unknown;
    browser.runtime.sendMessage.mockImplementation(async (message: unknown) => {
      const msg = message as { action: string; batchId?: unknown; urls?: string[] };
      if (msg.action !== 'sendCommand') return { success: true };
      sentBatchId = msg.batchId;
      return {
        success: true,
        data: {
          overallSuccess: true,
          results: (msg.urls ?? []).map((url) => ({ url, success: true, jobId: 'job-1' })),
        },
      };
    });

    const { sendUrls } = await import('#utils/gdluxxApi');
    const result = await sendUrls(['http://192.168.1.50/gallery/1']);

    expect(result.success).toBe(true);
    expect(sentBatchId).toMatch(UUID_V4_PATTERN);
  });
});
