/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { readFile, writeFile, rename, rm, unlink, readdir, stat } from 'fs/promises';
import { join, dirname } from 'path';
import { randomUUID } from 'node:crypto';
import { serverLogger as logger } from '$lib/server/logger';
import { ensureDir } from '$lib/utils/fs';
import { ClientError } from '$lib/server/clientError';
import { isRunningInDockerCached } from './environment';
import {
  assertCommandExecutionAbsent,
  assertPathsConfined,
  parseConfigText,
} from '$lib/server/validation/exec-policy';

export const DATA_PATH = process.env.FILE_STORAGE_PATH ?? './data';
export const CONFIG_FILE = 'config.json';
export const EXAMPLE_CONFIG_FILE = './static/config-example.json';
export const CONFIG_HISTORY_DIR = 'config-history';
export const CONFIG_HISTORY_LIMIT = 5;

const DEFAULT_DOWNLOAD_ROOT = '/app/data/downloads';

interface DownloadRoot {
  base: string;
  partDirectory: string;
}

let downloadRootCache: DownloadRoot | null = null;

// Resolve the Docker download root and part-directory target.
// Lazily computed and cached so the fallback warning is
// logged on first use rather than at import time, avoiding
// logger circular dependency
export function getDownloadRoot(): DownloadRoot {
  if (downloadRootCache) {
    return downloadRootCache;
  }

  const envValue = process.env.DOWNLOAD_PATH;

  // Unset/empty use defaults silently
  if (!envValue) {
    downloadRootCache = {
      base: DEFAULT_DOWNLOAD_ROOT,
      partDirectory: '/app/data/temp',
    };
    return downloadRootCache;
  }

  const trimmedRoot = envValue.trim().replace(/\/+$/, '');

  if (trimmedRoot.startsWith('/')) {
    downloadRootCache = {
      base: trimmedRoot,
      partDirectory: `${trimmedRoot}/temp`,
    };
    return downloadRootCache;
  }

  // Set, but invalid (relative, ~/..., or empty/whitespace-only after trim).
  logger.warn(
    `Invalid DOWNLOAD_PATH "${envValue}": must be an absolute path. Falling back to default (${DEFAULT_DOWNLOAD_ROOT}).`,
  );

  downloadRootCache = {
    base: DEFAULT_DOWNLOAD_ROOT,
    partDirectory: '/app/data/temp',
  };
  return downloadRootCache;
}

export interface ConfigReadResult {
  content: string;
  source: 'config' | 'example';
  path: string;
  message?: string;
  mtimeMs?: number;
  mtimeISO?: string;
}

export interface ConfigWriteResult {
  success: boolean;
  message: string;
  path: string;
  transformed: boolean;
  content?: string;
}

interface KeyPathConfig {
  replacementPath: string | (() => string);
  preserveFilename?: boolean;
  customTransform?: (value: string) => string;
  logConflictAvoidance?: boolean;
  // True only for the download-target keys (base-directory, path,
  // part-directory) that follow the DOWNLOAD_PATH override. When a custom
  // download root is active, these keys migrate existing /app/data/* values
  // to the new root instead of skipping them.
  usesDownloadRoot?: boolean;
}

function resolveReplacementPath(config?: KeyPathConfig): string {
  const replacementPath = config?.replacementPath ?? '/app/data';
  return typeof replacementPath === 'function' ? replacementPath() : replacementPath;
}

const keyConfigs: Record<string, KeyPathConfig> = {
  // Archive keys at any nesting level
  archive: {
    replacementPath: '/app/data/archives',
    preserveFilename: true,
  },

  // Download directory
  'extractor.base-directory': {
    replacementPath: () => getDownloadRoot().base,
    preserveFilename: false,
    usesDownloadRoot: true,
  },

  // General paths
  path: {
    replacementPath: () => getDownloadRoot().base,
    preserveFilename: false,
    usesDownloadRoot: true,
  },

  // Part directories
  'part-directory': {
    replacementPath: () => getDownloadRoot().partDirectory,
    preserveFilename: false,
    usesDownloadRoot: true,
  },

  // Cookie files
  'extractor.cookies.path': {
    replacementPath: '/app/data/cookies',
    preserveFilename: true,
  },
  'extractor.cookies-update.path': {
    replacementPath: '/app/data/cookies',
    preserveFilename: true,
  },

  // Binary files
  'extractor.ytdl.module': {
    replacementPath: '/app/data/bin',
    preserveFilename: true,
  },
  'downloader.ytdl.module': {
    replacementPath: '/app/data/bin',
    preserveFilename: true,
  },

  // Log files
  'output.logfile.path': {
    replacementPath: '/app/data/logs',
    preserveFilename: true,
  },
  'output.unsupportedfile.path': {
    replacementPath: '/app/data/logs',
    preserveFilename: true,
  },
  'output.errorfile.path': {
    replacementPath: '/app/data/logs',
    preserveFilename: true,
  },

  // Metadata
  'metadata.base-directory': {
    replacementPath: '/app/data/metadata',
    preserveFilename: false,
  },
};

// Transforms a single path for Docker compatibility when running in container.
// Only applies Docker path transformations when actually running in Docker.

export function transformPath(originalPath: string, config?: KeyPathConfig): string {
  // Skipif not running in Docker
  if (!isRunningInDockerCached()) {
    return originalPath;
  }

  // Use existing transformation logic
  const needsTransformation = (value: string): boolean => {
    if (!value) {
      return false;
    }

    const { base: downloadRoot } = getDownloadRoot();
    const customRootActive = downloadRoot !== DEFAULT_DOWNLOAD_ROOT && config?.usesDownloadRoot;

    if (customRootActive) {
      // Download-target keys with a custom root: the only skip is "already
      // at/under the root". Existing /app/data/* values (from earlier saves)
      // must migrate to the new location.
      if (value === downloadRoot || value.startsWith(`${downloadRoot}/`)) {
        return false;
      }
    } else if (value === '/app/data' || value.startsWith('/app/data/')) {
      // Skip if already using `/app/data`
      return false;
    }

    // Only prefix paths that won't work in the container
    return value.startsWith('/') || value.startsWith('~/') || value.startsWith('./');
  };

  if (!needsTransformation(originalPath)) {
    return originalPath;
  }

  if (config?.customTransform) {
    return config.customTransform(originalPath);
  }

  const replacementPath = resolveReplacementPath(config);
  const preserveFilename = config?.preserveFilename ?? false;

  if (preserveFilename) {
    // Extract filename from the original path
    const filename = originalPath.split('/').pop() || '';
    return filename ? `${replacementPath}/${filename}` : replacementPath;
  } else {
    // Use the replacement path as is for directories
    return replacementPath;
  }
}

// Replace config paths for Docker container compatibility.
// Only applies transformations when running in Docker container.
// Replaces paths with /app/data based paths since we're working with docker bind mounts
export function transformConfigPaths(jsonString: string): string {
  // Skip transformation entirely if not running in Docker
  if (!isRunningInDockerCached()) {
    return jsonString;
  }
  try {
    const config = JSON.parse(jsonString);

    // Helper to build full key path
    const buildKeyPath = (keyPath: string[]): string => {
      return keyPath.join('.');
    };

    // wildcard support to match key patterns
    const matchesPattern = (keyPath: string, pattern: string): boolean => {
      if (pattern === keyPath) {
        return true;
      }

      // Convert pattern to regex, very simple wildcards (possible future use)
      const regexPattern = pattern.replace(/\./g, '\\.').replace(/\*/g, '[^.]*');

      return new RegExp(`^${regexPattern}$`).test(keyPath);
    };

    const findMatchingConfig = (keyPath: string[], currentKey: string): KeyPathConfig | null => {
      const fullPath = buildKeyPath(keyPath);

      // try exact match
      if (keyConfigs[fullPath]) {
        return keyConfigs[fullPath];
      }

      // Try pattern matching with wildcards (prioritize longer patterns)
      const matchingConfigs = Object.entries(keyConfigs).filter(([configKey]) =>
        matchesPattern(fullPath, configKey),
      );

      if (matchingConfigs.length > 0) {
        // Sort by pattern length (longer patterns = more specific)
        const sortedMatches = matchingConfigs.sort(([a], [b]) => b.length - a.length);
        return sortedMatches[0][1];
      }

      // if any part of the path contains 'archive', they'll get dumped to /app/data/archives
      if (keyPath.some((part) => part === 'archive') || currentKey === 'archive') {
        return keyConfigs.archive;
      }

      // And then try current key alone (least specific)
      if (keyConfigs[currentKey]) {
        return keyConfigs[currentKey];
      }

      return null;
    };

    // Now we're replacing
    const replacePathForDocker = (value: string, config: KeyPathConfig | null): string => {
      return transformPath(value, config || undefined);
    };

    // Recursively replace paths in the config object
    const transformObject = (obj: unknown, keyPath: string[] = []): unknown => {
      if (typeof obj === 'string') {
        const currentKey = keyPath[keyPath.length - 1];
        const config: KeyPathConfig | null = findMatchingConfig(keyPath, currentKey);
        return replacePathForDocker(obj, config);
      }

      if (Array.isArray(obj)) {
        return obj.map((item, index) => transformObject(item, [...keyPath, index.toString()]));
      }

      if (obj && typeof obj === 'object') {
        const transformed: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(obj)) {
          const newKeyPath = [...keyPath, key];
          transformed[key] = transformObject(value, newKeyPath);
        }
        return transformed;
      }

      return obj;
    };

    const transformedConfig: unknown = transformObject(config);
    return JSON.stringify(transformedConfig, null, 2);
  } catch (error) {
    // If JSON parsing fails, return original content
    logger.warn('Failed to parse JSON for path transformation:', error);
    return jsonString;
  }
}

// Read configuration file, falling back to example if not found.
export async function readConfigFile(): Promise<ConfigReadResult> {
  const configPath = join(DATA_PATH, CONFIG_FILE);

  try {
    const content: string = await readFile(configPath, 'utf-8');

    // Get file stats for mtime info
    const stats = await stat(configPath);

    // Don't validate JSON here - just return the raw content
    // Otherwise the editor won't show parts of the JSON that are invalid,
    //   yet it will exist in the file
    // The frontend editor will handle validation and show linting errors

    return {
      content,
      source: 'config',
      path: CONFIG_FILE,
      mtimeMs: stats.mtimeMs,
      mtimeISO: stats.mtime.toISOString(),
    };
  } catch (configError) {
    // If it doesn't exist, load the example config
    if ((configError as NodeJS.ErrnoException).code === 'ENOENT') {
      try {
        const exampleContent: string = await readFile(EXAMPLE_CONFIG_FILE, 'utf-8');

        return {
          content: exampleContent,
          source: 'example',
          path: CONFIG_FILE,
          message: 'Loaded example configuration. Save to create your config file.',
        };
      } catch (exampleError) {
        throw new Error('Both config.json and config-example.json are unavailable', {
          cause: exampleError,
        });
      }
    } else {
      throw new Error(`Failed to read configuration file: ${(configError as Error).message}`, {
        cause: configError,
      });
    }
  }
}

function historySnapshotTimestamp(): string {
  const iso = new Date().toISOString().replace(/[:.]/g, '-');
  const nanos = process.hrtime.bigint().toString(36);
  return `${iso}-${nanos}`;
}

async function pruneConfigHistory(historyDir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(historyDir);
  } catch (error) {
    logger.warn('Failed to read config history directory for pruning:', error);
    return;
  }

  const snapshots = entries
    .filter((name) => name.startsWith('config-') && name.endsWith('.json'))
    .sort();

  if (snapshots.length <= CONFIG_HISTORY_LIMIT) {
    return;
  }

  const stale = snapshots.slice(0, snapshots.length - CONFIG_HISTORY_LIMIT);
  await Promise.all(
    stale.map((name) =>
      unlink(join(historyDir, name)).catch((error) => {
        logger.warn(`Failed to prune stale config history file "${name}":`, error);
      }),
    ),
  );
}

let lastConfigWrite: Promise<unknown> = Promise.resolve();

function inConfigQueue<T>(work: () => Promise<T>): Promise<T> {
  const run = lastConfigWrite.then(work);
  lastConfigWrite = run.catch(() => undefined);
  return run;
}

export function writeConfigFile(content: string): Promise<ConfigWriteResult> {
  return inConfigQueue(() => saveConfigText(content));
}

/** Reads, changes and saves the config in one go. Return `text: null` to leave the file alone. */
export function updateConfigFile<T extends { text: string | null }>(
  change: (content: string) => T,
): Promise<T> {
  return inConfigQueue(async () => {
    const { content } = await readConfigFile();
    const result = change(content);
    if (result.text !== null) {
      await saveConfigText(result.text);
    }
    return result;
  });
}

async function saveConfigText(content: string): Promise<ConfigWriteResult> {
  if (!content) {
    throw new ClientError('Content cannot be empty', 400);
  }

  // The transform only rewrites path-string leaves, so it cannot introduce or
  // remove a command-bearing key.
  assertCommandExecutionAbsent(parseConfigText(content));

  const transformedContent: string = transformConfigPaths(content);
  const wasTransformed: boolean = content !== transformedContent;

  // In Docker, validate the normalized bytes that will actually be persisted;
  // on bare metal the transform is a no-op.
  assertPathsConfined(parseConfigText(transformedContent));

  const fullPath: string = join(DATA_PATH, CONFIG_FILE);
  const tmpPath = `${fullPath}.${randomUUID()}.tmp`;

  await ensureDir(dirname(fullPath));

  let existingContent: string | undefined;
  try {
    existingContent = await readFile(fullPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(`Failed to read existing configuration file: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  const message = wasTransformed
    ? 'Saved successfully (paths transformed)!'
    : 'Saved successfully!';

  if (existingContent !== undefined && existingContent === transformedContent) {
    // Identical content: writing would change nothing on disk, so skip the
    // history snapshot and the tmp-write/rename entirely.
    return {
      success: true,
      message,
      path: CONFIG_FILE,
      transformed: wasTransformed,
      content: wasTransformed ? transformedContent : undefined,
    };
  }

  if (existingContent !== undefined) {
    const historyDir = join(DATA_PATH, CONFIG_HISTORY_DIR);
    await ensureDir(historyDir);
    const snapshotPath = join(historyDir, `config-${historySnapshotTimestamp()}.json`);
    await writeFile(snapshotPath, existingContent, 'utf-8');
    await pruneConfigHistory(historyDir);
  }

  try {
    await writeFile(tmpPath, transformedContent, 'utf-8');
    await rename(tmpPath, fullPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }

  return {
    success: true,
    message,
    path: CONFIG_FILE,
    transformed: wasTransformed,
    content: wasTransformed ? transformedContent : undefined,
  };
}

// Transform log directory path for Docker bind mount
// "logs" becomes "gdluxx_logs" to avoid conflicting with gallery-dl logs
export function transformLogPath(originalPath: string): string {
  if (!isRunningInDockerCached()) {
    return originalPath;
  }

  if (!originalPath) {
    return originalPath;
  }

  const normalizedPath = originalPath.replace(/\\/g, '/').trim();

  // Check if path ends with exactly logs and not substring like application_logs
  const logsPattern = /^(.*[/])?logs$/;
  const isLogsDirectory = logsPattern.test(normalizedPath) || normalizedPath === 'logs';

  if (isLogsDirectory) {
    return '/app/data/gdluxx_logs';
  }

  // Apply standard transformation for other non-logs paths
  return transformPath(normalizedPath, {
    replacementPath: '/app/data',
    preserveFilename: false,
  });
}

// log path transforming, error handling, with warnings
export function transformLogPathSafe(originalPath: string): {
  path: string;
  wasTransformed: boolean;
  warnings: string[];
  errors: string[];
} {
  const result = {
    path: originalPath,
    wasTransformed: false,
    warnings: [] as string[],
    errors: [] as string[],
  };

  if (!originalPath?.trim()) {
    result.errors.push('Path cannot be empty');
    return result;
  }

  try {
    const transformedPath = transformLogPath(originalPath);
    result.path = transformedPath;
    result.wasTransformed = originalPath !== transformedPath;

    // These are specific warnings for Docker transformations
    if (isRunningInDockerCached() && result.wasTransformed) {
      const normalizedOriginal = originalPath.replace(/\\/g, '/').trim();
      const logsPattern = /^(.*[/])?logs$/;
      const isLogsDirectory = logsPattern.test(normalizedOriginal) || normalizedOriginal === 'logs';

      if (isLogsDirectory) {
        result.warnings.push('Path "logs" changed to "gdluxx_logs" to avoid gallery-dl conflicts');
      } else {
        result.warnings.push('Path transformed for Docker container compatibility');
      }
    }
  } catch (error) {
    result.errors.push(`Path transformation failed: ${(error as Error).message}`);
  }

  return result;
}

// Example of loading and transforming a config file with conditional Docker path rewriting
export async function loadAndTransformConfig(): Promise<{
  config: unknown;
  wasTransformed: boolean;
}> {
  const result = await readConfigFile();
  const originalContent = result.content;

  // Transform paths conditionally based on environment
  const transformedContent = transformConfigPaths(originalContent);
  const wasTransformed = originalContent !== transformedContent;

  return {
    config: JSON.parse(transformedContent),
    wasTransformed,
  };
}
