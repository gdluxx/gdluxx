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
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerLoggingConfig } from '../src/lib/logging';

const state = vi.hoisted(() => ({
  lines: [] as string[],
  opened: [] as string[],
  closed: [] as string[],
  docker: false,
  config: {} as Record<string, unknown>,
}));

vi.mock('winston-daily-rotate-file', async () => {
  const { default: winston } = await import('winston');
  const { Writable } = await import('node:stream');

  class MemoryTransport extends winston.transports.Stream {
    filename: string;

    constructor(options: { filename: string; format: never }) {
      if (options.filename.includes('broken')) {
        throw new Error('cannot open');
      }
      const stream = new Writable({
        write(chunk, _encoding, done) {
          state.lines.push(String(chunk).trimEnd());
          done();
        },
      });
      super({ stream, format: options.format });
      this.filename = options.filename;
      state.opened.push(options.filename);
    }

    close() {
      state.closed.push(this.filename);
    }
  }
  return { default: MemoryTransport };
});

vi.mock('../src/lib/server/environment', () => ({
  isRunningInDockerCached: () => state.docker,
}));

vi.mock('../src/lib/server/database', () => ({
  openDatabase: () => ({ prepare: () => ({ get: () => state.config }), close: () => undefined }),
}));

const BASE_CONFIG: ServerLoggingConfig = {
  enabled: true,
  level: 'debug',
  format: 'json',
  consoleEnabled: false,
  fileEnabled: true,
  fileDirectory: '/first',
  fileMaxSize: '10m',
  fileMaxFiles: '7d',
  performanceLogging: true,
  slowQueryThreshold: 1000,
};

async function loadLogger(config: Partial<ServerLoggingConfig> = {}) {
  vi.resetModules();
  state.config = { ...BASE_CONFIG, ...config };
  const { serverLogger } = await import('../src/lib/server/logger');
  await vi.waitFor(() => expect(serverLogger.getConfig().level).toBe('debug'));
  state.lines.length = 0;
  return serverLogger;
}

function lastLine(): Record<string, unknown> {
  return JSON.parse(state.lines.at(-1) ?? '');
}

beforeEach(() => {
  state.lines.length = 0;
  state.opened.length = 0;
  state.closed.length = 0;
  state.docker = false;
});

afterEach(() => vi.restoreAllMocks());

describe('log lines', () => {
  test('keep the error details without changing the message', async () => {
    const logger = await loadLogger();
    logger.error('Save failed:', Object.assign(new Error('disk full'), { code: 'ENOSPC' }));

    expect(lastLine()).toMatchObject({
      level: 'error',
      message: 'Save failed:',
      error: {
        name: 'Error',
        message: 'disk full',
        code: 'ENOSPC',
        stack: expect.stringContaining('server-logger.test'),
      },
    });
  });

  test('keep plain values and percent signs', async () => {
    const logger = await loadLogger();
    logger.info('Got https://example.test/a%20d%s', { id: 1 }, 'extra', 200);

    expect(lastLine()).toMatchObject({
      message: 'Got https://example.test/a%20d%s',
      id: 1,
      args: ['extra', 200],
    });
  });

  test('never contain secrets from the message or its values', async () => {
    const logger = await loadLogger();
    logger.warn('password=sentinel', { proxy: 'http://me:sentinel@host' }, ['--proxy', 'sentinel']);

    expect(state.lines).toHaveLength(1);
    expect(state.lines[0]).not.toContain('sentinel');
  });

  test('simple console output stays on one line', async () => {
    const written: string[] = [];
    const capture = (chunk: unknown) => {
      written.push(String(chunk));
      return true;
    };
    const consoleStreams = console as unknown as { _stdout?: NodeJS.WriteStream };
    if (consoleStreams._stdout) {
      vi.spyOn(consoleStreams._stdout, 'write').mockImplementation(capture);
    }
    vi.spyOn(console, 'log').mockImplementation(capture);

    const logger = await loadLogger({ consoleEnabled: true, format: 'simple' });
    written.length = 0;
    logger.info('one\r\ntwo');

    expect(written.join('').trimEnd()).toMatch(/one\\r\\ntwo$/);
    expect(lastLine().message).toBe('one\r\ntwo');
  });
});

describe('swapping transports', () => {
  test('closes the old transport after opening the new one', async () => {
    const logger = await loadLogger();
    await logger.updateConfig({ fileDirectory: '/second' });

    expect(state.opened.at(-1)).toBe('/second/gdluxx-%DATE%.log');
    expect(state.closed).toContain('/first/gdluxx-%DATE%.log');
    expect(state.closed).not.toContain('/second/gdluxx-%DATE%.log');
  });

  test('keeps the old transport when the new one cannot be opened', async () => {
    const logger = await loadLogger();
    const closedBefore = state.closed.length;
    await expect(logger.updateConfig({ fileDirectory: '/broken' })).rejects.toThrow('cannot open');

    expect(state.closed).toHaveLength(closedBefore);
    expect(logger.getConfig().fileDirectory).toBe('/first');
    logger.info('still here');
    expect(lastLine().message).toBe('still here');
  });
});

describe('log directory', () => {
  test.each(['./logs', '/app/data/custom', '/app/database', './other'])(
    'Docker writes and reads %s in the same place',
    async (fileDirectory) => {
      state.docker = true;
      const logger = await loadLogger({ fileDirectory: '/app/data/before' });

      state.config = { ...BASE_CONFIG, fileDirectory };
      await logger.updateConfig({ fileDirectory });

      const { readServerLoggingConfig } = await import('../src/lib/server/loggingManager');
      const read = await readServerLoggingConfig();
      expect(logger.getConfig().fileDirectory).toBe(read.fileDirectory);
      expect(state.opened.at(-1)).toBe(`${read.fileDirectory}/gdluxx-%DATE%.log`);
      expect(read.fileDirectory).toMatch(/^\/app\/data(\/|$)/);
    },
  );
});

test('the log tail redacts old lines', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gdluxx-tail-'));
  try {
    const fileDirectory = join(root, 'logs');
    await mkdir(fileDirectory);
    await writeFile(
      join(fileDirectory, 'gdluxx-2026-12-29.log'),
      '{"message":"using http://me:sentinel@host"}\n',
    );
    await loadLogger();
    const { readLogTail } = await import('../src/lib/server/logTail');
    const tail = await readLogTail({ ...BASE_CONFIG, fileDirectory });
    expect(tail.lines).toEqual(['{"message":"using http://[REDACTED]@host"}']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
