/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { spawn } from '@homebridge/node-pty-prebuilt-multiarch';
import type { IPty } from '@homebridge/node-pty-prebuilt-multiarch';
import { jobManager } from './jobManager';
import { jobQueue } from './jobQueue';
import { buildQueuedExecution, type QueuedExecutionInput } from './queuedExecution';
import { serverLogger as logger } from '$lib/server/logger';
import { GALLERY_DL_MODE } from '$lib/server/galleryDlMode';
import { galleryDlConfigArgs, galleryDlEnv } from '$lib/server/galleryDlProcess';
import { PATHS, TERMINAL } from '$lib/server/constants';
import { redactSensitiveArgs } from '$lib/server/validation/option-validation';
import { createJobCookieFile, type JobCookieFile } from '$lib/server/cookieFileManager';
import { isUnsupportedUrlExit, resolveExitCode } from './galleryDlExit';
import { assertConfigFileSafeForExecution } from './configGuard';
import { ConfigExecutionBlockedError } from '$lib/server/validation/exec-policy';
import type { JobSource } from '$lib/types/jobs';

export interface CommandExecutionResult {
  success: boolean;
  jobId?: string;
  error?: string;
  status?: 'waiting' | 'running';
}

export interface GalleryDlCommandOptions {
  fallbackUrls?: string[];
  fallbackCliArgs?: string[];
  fallbackDiagnostic?: string;
}

export interface GalleryDlBatchCommandOptions {
  cookieUrl?: string;
}

const START_FAILURE_MESSAGE = 'gallery-dl could not be started. Check the server logs for details.';

async function prepareCookies(
  jobId: string,
  candidateUrls: string[],
  cliArgs: string[],
): Promise<JobCookieFile | null> {
  if (cliArgs.includes('--cookies')) {
    return null;
  }

  for (const url of candidateUrls) {
    if (!url) {
      continue;
    }
    const cookies = await createJobCookieFile(jobId, url);
    if (cookies) {
      return cookies;
    }
  }

  return null;
}

function withCookieArgs(cliArgs: string[], cookies: JobCookieFile | null): string[] {
  return cookies ? [...cliArgs, '--cookies', cookies.path] : cliArgs;
}

async function queueExecution(
  input: QueuedExecutionInput,
  source: JobSource | undefined,
  batchCount?: number,
): Promise<CommandExecutionResult> {
  try {
    const jobId = await jobManager.createQueuedJob(
      input.url,
      buildQueuedExecution(input, GALLERY_DL_MODE),
      source,
      batchCount,
    );
    const job = await jobManager.getJob(jobId);
    return { success: true, jobId, status: job?.status === 'running' ? 'running' : 'waiting' };
  } catch (error) {
    logger.error('Failed to queue gallery-dl command:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
}

async function reportStartFailure(jobId: string, error: unknown): Promise<void> {
  logger.error(`Failed to start gallery-dl for job ${jobId}:`, error);
  const message =
    error instanceof ConfigExecutionBlockedError ? error.clientMessage : START_FAILURE_MESSAGE;
  await jobManager.failJob(jobId, message);
}

// Kills the process when its job was deleted while it was starting.
async function attachProcess(
  jobId: string,
  ptyProcess: IPty,
  cookies: JobCookieFile | null,
): Promise<boolean> {
  if (await jobManager.setJobProcess(jobId, ptyProcess)) {
    return true;
  }
  logger.info(`Job ${jobId} was deleted while starting; killing PID ${ptyProcess.pid}`);
  if (cookies) {
    ptyProcess.onExit(() => void cookies.release());
  }
  ptyProcess.kill();
  return false;
}

export async function executeGalleryDlCommand(
  url: string,
  cliArgs: string[],
  source: JobSource,
  options?: GalleryDlCommandOptions,
): Promise<CommandExecutionResult> {
  // This layer reports per-URL failures as results; throwing a policy failure
  // would let callers flatten it into an unrelated route-level error.
  try {
    await assertConfigFileSafeForExecution();
  } catch (error) {
    if (error instanceof ConfigExecutionBlockedError) {
      logger.error('Refusing to spawn gallery-dl:', error.violations);
      return { success: false, error: error.clientMessage };
    }
    throw error;
  }

  return queueExecution({ kind: 'single', url, cliArgs, options }, source);
}

async function startGalleryDlCommand(
  jobId: string,
  url: string,
  cliArgs: string[],
  options?: GalleryDlCommandOptions,
): Promise<void> {
  let cookies: JobCookieFile | null = null;
  try {
    await assertConfigFileSafeForExecution();

    cookies = await prepareCookies(jobId, [url], cliArgs);
    const processArgs = [...withCookieArgs(cliArgs, cookies), ...galleryDlConfigArgs(), url];

    logger.info(
      `Starting gallery-dl process for job ${jobId} with args:`,
      redactSensitiveArgs(processArgs),
    );

    const ptyProcess: IPty = spawn(PATHS.BIN_FILE, processArgs, {
      name: TERMINAL.NAME,
      cols: TERMINAL.COLS,
      rows: TERMINAL.ROWS,
      cwd: process.cwd(),
      env: galleryDlEnv({ NO_COLOR: '0', TERM: TERMINAL.NAME }),
    });

    if (!(await attachProcess(jobId, ptyProcess, cookies))) {
      return;
    }
    await jobManager.addOutput(jobId, 'info', `Process started with PID: ${ptyProcess.pid}`);

    ptyProcess.onData(async (data: string): Promise<void> => {
      await jobManager.addOutput(jobId, 'stdout', data);
    });

    ptyProcess.onExit(
      async ({
        exitCode,
        signal,
      }: {
        exitCode: number;
        signal?: number | undefined;
      }): Promise<void> => {
        logger.info(`Process for job ${jobId} exited with code ${exitCode}, signal ${signal}`);
        await cookies?.release();

        let handedOff = false;
        if (!signal && isUnsupportedUrlExit(exitCode)) {
          if (options?.fallbackUrls?.length) {
            try {
              const source = await jobManager.getJobSource(jobId);
              if (!(await jobManager.getJob(jobId))) {
                return;
              }
              const fb = await executeGalleryDlBatchCommand(
                options.fallbackUrls,
                options.fallbackCliArgs ?? [],
                source,
                { cookieUrl: url },
              );
              if (fb.jobId && !(await jobManager.getJob(jobId))) {
                logger.info(`Job ${jobId} was deleted during handoff; dropping job ${fb.jobId}`);
                await jobManager.deleteJob(fb.jobId);
                return;
              }
              if (fb.success && fb.jobId) {
                handedOff = true;
                const queued = fb.status === 'waiting';
                await jobManager.addOutput(
                  fb.jobId,
                  'info',
                  `${queued ? 'Queued' : 'Started'} as a direct-link fallback for unsupported URL ${url} (job ${jobId})`,
                );
                await jobManager.addOutput(
                  jobId,
                  'info',
                  `Unsupported URL, ${queued ? 'queued' : 'started'} direct-link fallback job ${fb.jobId} for ${options.fallbackUrls.length} extracted URL(s)`,
                );
              }
            } catch (error) {
              logger.error(`Fallback batch failed for job ${jobId}:`, error);
            }
          } else if (options?.fallbackDiagnostic) {
            logger.warn(
              `Job ${jobId} exited unsupported (code ${exitCode}) with no fallback batch to run: ${options.fallbackDiagnostic}. url=${url}`,
            );
          }
          // No `options` at all e.g. /api/command/start, which never passes
          // a GalleryDlCommandOptions
        }

        // A handed-off job can't replay as a retry would queue a second fallback batch.
        await jobManager.completeJob(jobId, resolveExitCode(exitCode, signal), {
          retryable: !handedOff,
        });
      },
    );
  } catch (error) {
    await cookies?.release();
    await reportStartFailure(jobId, error);
  }
}

// source is undefined only for a fallback whose parent predates source tracking.
export async function executeGalleryDlBatchCommand(
  urls: string[],
  cliArgs: string[],
  source: JobSource | undefined,
  options?: GalleryDlBatchCommandOptions,
): Promise<CommandExecutionResult> {
  try {
    await assertConfigFileSafeForExecution();
  } catch (error) {
    if (error instanceof ConfigExecutionBlockedError) {
      logger.error('Refusing to spawn gallery-dl:', error.violations);
      return { success: false, error: error.clientMessage };
    }
    throw error;
  }

  return queueExecution(
    { kind: 'batch', url: 'directlink batch', urls, cliArgs, options },
    source,
    urls.length,
  );
}

async function startGalleryDlBatchCommand(
  jobId: string,
  urls: string[],
  cliArgs: string[],
  options?: GalleryDlBatchCommandOptions,
): Promise<void> {
  let cookies: JobCookieFile | null = null;
  try {
    await assertConfigFileSafeForExecution();
    const cookieCandidates = [...new Set([options?.cookieUrl, urls[0]])].filter((u): u is string =>
      Boolean(u),
    );
    cookies = await prepareCookies(jobId, cookieCandidates, cliArgs);
    const processArgs = [...withCookieArgs(cliArgs, cookies), ...galleryDlConfigArgs(), ...urls];

    logger.info(`Starting gallery-dl batch process for job ${jobId} with ${urls.length} URL(s)`);

    const ptyProcess: IPty = spawn(PATHS.BIN_FILE, processArgs, {
      name: TERMINAL.NAME,
      cols: TERMINAL.COLS,
      rows: TERMINAL.ROWS,
      cwd: process.cwd(),
      env: galleryDlEnv({ NO_COLOR: '0', TERM: TERMINAL.NAME }),
    });

    if (!(await attachProcess(jobId, ptyProcess, cookies))) {
      return;
    }
    await jobManager.addOutput(
      jobId,
      'info',
      `Batch process started with PID: ${ptyProcess.pid} for ${urls.length} URL(s)`,
    );

    ptyProcess.onData(async (data: string): Promise<void> => {
      await jobManager.addOutput(jobId, 'stdout', data);
    });

    ptyProcess.onExit(
      async ({
        exitCode,
        signal,
      }: {
        exitCode: number;
        signal?: number | undefined;
      }): Promise<void> => {
        logger.info(
          `Batch process for job ${jobId} exited with code ${exitCode}, signal ${signal}`,
        );
        await cookies?.release();
        await jobManager.completeJob(jobId, resolveExitCode(exitCode, signal));
      },
    );
  } catch (error) {
    await cookies?.release();
    await reportStartFailure(jobId, error);
  }
}

jobQueue.registerHandlers({
  start: async (jobId, payload, startTime) => {
    if (!jobManager.markQueuedJobRunning(jobId, startTime)) {
      return;
    }
    if (payload.kind === 'single') {
      const { fallbackUrls, fallbackCliArgs, fallbackDiagnostic } = payload.options ?? {};
      await startGalleryDlCommand(jobId, payload.url, payload.cliArgs, {
        fallbackUrls,
        fallbackCliArgs,
        fallbackDiagnostic,
      });
    } else {
      await startGalleryDlBatchCommand(jobId, payload.urls ?? [], payload.cliArgs, {
        cookieUrl: payload.options?.cookieUrl,
      });
    }
  },
  fail: (jobId, message, retryable) => jobManager.failJob(jobId, message, { retryable }),
});
