/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

// Importing config-utils would create a cycle; importing the server logger
// would pull in the database-backed logging manager. Callers log instead.
import path from 'node:path';
import { PATHS } from '$lib/server/constants';
import { GALLERY_DL_MODE } from '$lib/server/galleryDlMode';

export type PolicyRule =
  | 'command-bearing-key'
  | 'prohibited-postprocessor'
  | 'exec-action'
  | 'python-expression'
  | 'special-format'
  | 'code-loading'
  | 'program-launch'
  | 'unconfined-path'
  | 'malformed-config'
  | 'max-depth-exceeded';

export interface PolicyViolation {
  rule: PolicyRule;
  /** Dotted key path; array elements as `[n]`. `''` is the document root. Never a value. */
  pointer: string;
  /** Only set for `unconfined-path`: the resolved filesystem path. Never any other value. */
  detail?: string;
}

// These messages get shown to people, so key names are fine in there but
// resolved paths and values aren't. Those stay in `.violations`.
export class ExecPolicyError extends Error {
  readonly violations: readonly PolicyViolation[];
  readonly clientMessage: string;

  constructor(message: string, clientMessage: string, violations: readonly PolicyViolation[]) {
    super(message);
    this.clientMessage = clientMessage;
    this.violations = violations;
  }
}

export class ProhibitedConfigError extends ExecPolicyError {
  constructor(message: string, clientMessage: string, violations: readonly PolicyViolation[]) {
    super(message, clientMessage, violations);
    this.name = 'ProhibitedConfigError';
  }
}

export class ConfigExecutionBlockedError extends ExecPolicyError {
  constructor(message: string, clientMessage: string, violations: readonly PolicyViolation[]) {
    super(message, clientMessage, violations);
    this.name = 'ConfigExecutionBlockedError';
  }
}

export class ProhibitedOptionError extends Error {
  readonly optionIds: readonly string[];
  readonly clientMessage: string;

  // Option ids are not secrets (unlike a resolved config path), so unlike
  // ExecPolicyError this embeds them directly in `.message`.
  constructor(optionIds: readonly string[]) {
    super(`Options not permitted: ${optionIds.join(', ')}`);
    this.name = 'ProhibitedOptionError';
    this.optionIds = optionIds;
    this.clientMessage = `One or more requested options are not permitted: ${optionIds.join(', ')}.`;
  }
}

type OptionRule = 'allowed' | 'blocked' | 'path' | 'format' | 'user-agent';

// Every option in options.json needs a spot here, a test complains if one's missing
export const OPTION_RULES: Readonly<Record<string, OptionRule>> = {
  option: 'blocked',
  postprocessor: 'blocked',
  'postprocessor-option': 'blocked',
  exec: 'blocked',
  'exec-after': 'blocked',
  filter: 'blocked',
  'chapter-filter': 'blocked',

  cookies: 'path',
  filename: 'format',
  'user-agent': 'user-agent',

  simulate: 'allowed',
  'get-urls': 'allowed',
  'resolve-urls': 'allowed',
  'no-download': 'allowed',
  'no-skip': 'allowed',
  verbose: 'allowed',
  'no-colors': 'allowed',
  'no-input': 'allowed',
  username: 'allowed',
  password: 'allowed',
  'clear-cache': 'allowed',
  retries: 'allowed',
  'http-timeout': 'allowed',
  proxy: 'allowed',
  'no-check': 'allowed',
  'limit-rate': 'allowed',
  'chunk-size': 'allowed',
  sleep: 'allowed',
  'sleep-request': 'allowed',
  'sleep-extractor': 'allowed',
  abort: 'allowed',
  terminate: 'allowed',
  'filesize-min': 'allowed',
  'filesize-max': 'allowed',
  range: 'allowed',
  'chapter-range': 'allowed',
  'no-postprocessors': 'allowed',
  'write-metadata': 'allowed',
  'write-info': 'allowed',
  'write-tags': 'allowed',
  zip: 'allowed',
  cbz: 'allowed',
  mtime: 'allowed',
  ugoira: 'allowed',
  'dump-json': 'allowed',
};

export const PROHIBITED_OPTION_IDS: ReadonlySet<string> = new Set(
  Object.keys(OPTION_RULES).filter((optionId) => OPTION_RULES[optionId] === 'blocked'),
);

// 'python' imports and calls a module in-process, providing the same arbitrary
// code-execution capability as 'exec'.
const PROHIBITED_POSTPROCESSOR_NAMES: ReadonlySet<string> = new Set(['exec', 'python']);

const YTDL_MODULES: ReadonlySet<string> = new Set(['yt_dlp', 'yt-dlp', 'youtube_dl', 'youtube-dl']);

type ConfigKeyRule =
  | 'command'
  | 'code'
  | 'module'
  | 'module-sources'
  | 'expression'
  | 'conditional'
  | 'actions'
  | 'postprocessor'
  | 'user-agent'
  | 'format'
  | 'path'
  | 'optional-path'
  | 'loose-path'
  | 'cookies'
  | 'folder'
  | 'segments'
  | 'segment-keys'
  | 'raw-args';

// Matched by full path first, then by the last part of the key. gallery-dl looks
// most options up at any level, so that's how they have to be caught here too.
export const CONFIG_KEY_RULES: Readonly<Record<string, readonly ConfigKeyRule[]>> = {
  command: ['command'],
  commands: ['command'],

  // Lines in an input file can set any option, so those count too
  environment: ['code'],
  globals: ['code'],
  'input-files': ['code'],
  jinja: ['code'],
  subconfigs: ['code'],

  'cmdline-args': ['code'],
  'config-file': ['code'],
  'raw-options': ['code'],
  'ffmpeg-location': ['code'],
  'mkvmerge-location': ['code'],
  module: ['module'],
  'module-sources': ['module-sources'],

  'file-filter': ['expression'],
  'image-filter': ['expression'],
  'post-filter': ['expression'],
  'child-filter': ['expression'],
  'chapter-filter': ['expression'],
  'skip-filter': ['expression'],
  filter: ['expression'],
  expression: ['expression'],

  actions: ['actions'],
  'signals-actions': ['actions'],
  action: ['actions'],
  mode: ['actions'],
  success: ['actions'],
  error: ['actions'],

  postprocessor: ['postprocessor'],
  postprocessors: ['postprocessor'],
  'user-agent': ['user-agent'],

  'base-directory': ['conditional', 'path'],
  'part-directory': ['conditional', 'path'],
  archive: ['path'],
  path: ['path'],
  'cache.file': ['path'],
  logfile: ['optional-path'],
  unsupportedfile: ['optional-path'],
  errorfile: ['optional-path'],
  'cookies-update': ['optional-path'],
  cookies: ['cookies'],
  files: ['loose-path'],
  'tags-blacklist': ['loose-path'],
  'tags-whitelist': ['loose-path'],
  'ffmpeg-args': ['raw-args'],
  'mkvmerge-args': ['raw-args'],

  directory: ['conditional', 'folder'],
  filename: ['conditional', 'segments'],
  extension: ['segments'],
  outtmpl: ['segments'],
  mapping: ['segment-keys'],

  // Special format strings get caught everywhere, these just need to be listed
  'archive-format': ['format'],
  'archive-prefix': ['format'],
  'archive-table': ['format'],
  'content-format': ['format'],
  'extension-format': ['format'],
  fields: ['format'],
  follow: ['format'],
  from: ['format'],
  log: ['format'],
  to: ['format'],
  value: ['format'],
};

const MAX_DEPTH = 64;

const ALWAYS_ENFORCED_RULES: ReadonlySet<PolicyRule> = new Set([
  'malformed-config',
  'max-depth-exceeded',
]);

const CLIENT_MESSAGE_PROHIBITED_SETTING =
  'This configuration contains a setting that is not permitted and was not saved.';
const CLIENT_MESSAGE_MALFORMED = 'The configuration is not valid JSON and was not saved.';
const CLIENT_MESSAGE_PATH_ESCAPE =
  'A path in this configuration points outside the allowed data directories and was not saved.';
const CLIENT_MESSAGE_EXECUTION_BLOCKED =
  'The saved gallery-dl configuration contains a setting that is not permitted, so the job was not started. Edit the configuration and try again.';

const MAX_LISTED_KEYS = 5;
const MAX_LISTED_KEY_LENGTH = 100;

function withBlockedKeys(message: string, violations: readonly PolicyViolation[]): string {
  const keys = [...new Set(violations.map(({ pointer }) => pointer).filter(Boolean))];
  if (keys.length === 0) {
    return message;
  }
  const listed = keys
    .slice(0, MAX_LISTED_KEYS)
    .map((key) =>
      key.length > MAX_LISTED_KEY_LENGTH ? `${key.slice(0, MAX_LISTED_KEY_LENGTH)}…` : key,
    )
    .join(', ');
  const extra = keys.length - MAX_LISTED_KEYS;
  return `${message} Blocked: ${listed}${extra > 0 ? ` and ${extra} more` : ''}.`;
}

function prohibitedConfig(
  base: string,
  violations: readonly PolicyViolation[],
): ProhibitedConfigError {
  const message = withBlockedKeys(base, violations);
  return new ProhibitedConfigError(message, message, violations);
}

export function configExecutionBlocked(
  violations: readonly PolicyViolation[],
): ConfigExecutionBlockedError {
  const message = withBlockedKeys(CLIENT_MESSAGE_EXECUTION_BLOCKED, violations);
  return new ConfigExecutionBlockedError(message, message, violations);
}

function normalizeRoot(candidate: string): string {
  const resolved = path.resolve(candidate);
  if (resolved !== path.sep && resolved.endsWith(path.sep)) {
    return resolved.slice(0, -path.sep.length);
  }
  return resolved;
}

export function getAllowedPathRoots(): string[] {
  const roots = new Set<string>();

  // Root 1: mirrors config-utils.DATA_PATH. Duplicated rather than imported
  // to avoid the config-utils <-> exec-policy cycle (see file-top comment).
  const dataPathRaw = process.env.FILE_STORAGE_PATH?.trim() || './data';
  roots.add(normalizeRoot(dataPathRaw));

  // Root 2: <cwd>/data, the dir --config is actually read from.
  roots.add(normalizeRoot(PATHS.DATA_DIR));

  // Root 3: the container data mount.
  roots.add(normalizeRoot('/app/data'));

  // Root 4: replicates only the pure part of config-utils.getDownloadRoot()
  // (no warn-log, no cache) for the same cycle-avoidance reason as root 1.
  // Unset/relative DOWNLOAD_PATH falls back to /app/data/*, already root 3.
  const downloadPathRaw = process.env.DOWNLOAD_PATH?.trim();
  if (downloadPathRaw?.startsWith('/')) {
    const trimmedRoot = downloadPathRaw.replace(/\/+$/, '');
    roots.add(normalizeRoot(trimmedRoot));
    roots.add(normalizeRoot(`${trimmedRoot}/temp`));
  }

  // Root 5: bare-metal escape hatch, process-environment only.
  const extraRootsRaw = process.env.GDLUXX_CONFIG_PATH_ROOTS;
  if (extraRootsRaw) {
    for (const entry of extraRootsRaw.split(':')) {
      const trimmed = entry.trim();
      if (trimmed.startsWith('/')) {
        roots.add(normalizeRoot(trimmed));
      }
    }
  }

  return Array.from(roots);
}

export function parseConfigText(text: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProhibitedConfigError(CLIENT_MESSAGE_MALFORMED, CLIENT_MESSAGE_MALFORMED, [
      { rule: 'malformed-config', pointer: '' },
    ]);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProhibitedConfigError(CLIENT_MESSAGE_MALFORMED, CLIENT_MESSAGE_MALFORMED, [
      { rule: 'malformed-config', pointer: '' },
    ]);
  }
  return parsed;
}

function normalizeName(value: string): string {
  return String(value).trim().toLowerCase();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSet(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  if (isPlainObject(value)) {
    return Object.keys(value).length > 0;
  }
  return Boolean(value);
}

function stripArrayIndices(pointer: string): string {
  return pointer.replace(/\[\d+\]/g, '');
}

function joinPointer(parent: string, key: string): string {
  return parent ? `${parent}.${key}` : key;
}

function checkPathValue(rawValue: string, pointer: string): PolicyViolation | null {
  const resolved = path.resolve(process.cwd(), rawValue);

  if (rawValue.includes('\u0000')) {
    return { rule: 'unconfined-path', pointer, detail: resolved };
  }
  // gallery-dl runs expanduser/expandvars AFTER this check, so the real
  // target depends on the runtime user/environment and cannot be confined
  // here — reject the escape-capable syntax outright.
  if (rawValue.startsWith('~')) {
    return { rule: 'unconfined-path', pointer, detail: resolved };
  }
  if (rawValue.includes('$') || rawValue.includes('%')) {
    return { rule: 'unconfined-path', pointer, detail: resolved };
  }

  if (!isInsideRoots(resolved)) {
    return { rule: 'unconfined-path', pointer, detail: resolved };
  }
  return null;
}

function isInsideRoots(resolved: string): boolean {
  return getAllowedPathRoots().some(
    (root) => resolved === root || resolved.startsWith(root + path.sep),
  );
}

function climbsOut(value: string): boolean {
  return value.split(/[\\/]/).includes('..');
}

function unconfined(value: string, pointer: string): PolicyViolation {
  return { rule: 'unconfined-path', pointer, detail: path.resolve(process.cwd(), value) };
}

function present<T>(value: T | null): T[] {
  return value === null ? [] : [value];
}

// The first part picks the starting folder, gallery-dl swaps slashes out of the rest
function checkPathParts(parts: unknown[], pointer: string): PolicyViolation[] {
  const [first, ...rest] = parts.map(String);
  if (first === undefined) {
    return [];
  }
  if (rest.some(climbsOut)) {
    return [unconfined(parts.join('/'), pointer)];
  }
  if (first.startsWith(':')) {
    const isDownloadFolder = ':basedirectory'.startsWith(first) || ':directory'.startsWith(first);
    return isDownloadFolder ? [] : [unconfined(first, pointer)];
  }
  if (first.startsWith('/')) {
    return present(checkPathValue(first, pointer));
  }
  const joined = parts.join('/');
  return isInsideRoots(path.resolve(process.cwd(), joined)) ? [] : [unconfined(joined, pointer)];
}

function checkPath(value: unknown, pointer: string): PolicyViolation[] {
  if (typeof value === 'string') {
    return present(checkPathValue(value, pointer));
  }
  return Array.isArray(value) ? checkPathParts(value, pointer) : [];
}

// For values that might be a path but usually aren't, like tags or a browser profile name
function checkLoosePath(value: unknown, pointer: string): PolicyViolation[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => checkLoosePath(item, `${pointer}[${index}]`));
  }
  if (typeof value !== 'string') {
    return [];
  }
  const expands = value.includes('/') && (value.startsWith('~') || value.includes('$'));
  const looksLikePath = value.startsWith('/') || climbsOut(value) || expands;
  return looksLikePath ? present(checkPathValue(value, pointer)) : [];
}

function checkCookies(value: unknown, pointer: string): PolicyViolation[] {
  if (typeof value === 'string') {
    return present(checkPathValue(value, pointer));
  }
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item, index) =>
    Array.isArray(item)
      ? checkCookies(item, `${pointer}[${index}]`)
      : checkLoosePath(item, `${pointer}[${index}]`),
  );
}

function checkSegments(value: unknown, pointer: string): PolicyViolation[] {
  const values = Array.isArray(value) ? value : [value];
  return values
    .filter((item): item is string => typeof item === 'string' && climbsOut(item))
    .slice(0, 1)
    .map((item) => unconfined(item, pointer));
}

function checkFolder(value: unknown, pointer: string): PolicyViolation[] {
  if (typeof value === 'string' && /^[/~]|\$/.test(value)) {
    return present(checkPathValue(value, pointer));
  }
  return checkSegments(value, pointer);
}

// Leaves math like "iw/2" alone, but catches a real path anywhere in the argument
function checkRawArgs(value: unknown, pointer: string): PolicyViolation[] {
  return (Array.isArray(value) ? value : [value])
    .filter(
      (item): item is string =>
        typeof item === 'string' && (/(^|[^\w)])\//.test(item) || climbsOut(item)),
    )
    .slice(0, 1)
    .map((item) => unconfined(item, pointer));
}

const PATH_CHECKS: Partial<
  Record<ConfigKeyRule, (value: unknown, pointer: string) => PolicyViolation[]>
> = {
  path: checkPath,
  'optional-path': (value, pointer) => (value === '' ? [] : checkPath(value, pointer)),
  'loose-path': checkLoosePath,
  cookies: checkCookies,
  folder: checkFolder,
  segments: checkSegments,
  'segment-keys': (value, pointer) =>
    isPlainObject(value) ? checkSegments(Object.keys(value), pointer) : [],
  'raw-args': checkRawArgs,
};

const EXEC_ACTION = /^\s*exec(\s|$)/i;

function hasExecAction(value: unknown): boolean {
  if (typeof value === 'string') {
    return EXEC_ACTION.test(value);
  }
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return Object.values(value).some(hasExecAction);
}

// gallery-dl also takes names like "exec@post" and "actions/exec some-command"
function isProhibitedPostprocessor(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const [name, ...rest] = value.split(/[/@]/);
  return PROHIBITED_POSTPROCESSOR_NAMES.has(normalizeName(name)) || rest.some(hasExecAction);
}

function isExpression(value: unknown): boolean {
  // Some sites have a filter option that's just an ID number
  if (typeof value === 'string') {
    return value.trim() !== '' && !/^\d+$/.test(value.trim());
  }
  return typeof value === 'object' && isSet(value);
}

function hasConditions(value: unknown): boolean {
  return isPlainObject(value) && Object.keys(value).some((key) => key !== '');
}

function launchesProgram(userAgent: unknown): boolean {
  return typeof userAgent === 'string' && userAgent.startsWith('@');
}

const EXEC_CHECKS: Partial<
  Record<ConfigKeyRule, { rule: PolicyRule; isBlocked: (value: unknown) => boolean }>
> = {
  command: { rule: 'command-bearing-key', isBlocked: () => true },
  code: { rule: 'code-loading', isBlocked: isSet },
  module: {
    rule: 'code-loading',
    isBlocked: (value) => isSet(value) && !YTDL_MODULES.has(String(value)),
  },
  'module-sources': {
    rule: 'code-loading',
    isBlocked: (value) => (Array.isArray(value) ? value.some(isSet) : isSet(value)),
  },
  expression: { rule: 'python-expression', isBlocked: isExpression },
  conditional: { rule: 'python-expression', isBlocked: hasConditions },
  actions: { rule: 'exec-action', isBlocked: hasExecAction },
  'user-agent': { rule: 'program-launch', isBlocked: launchesProgram },
};

interface WalkOptions {
  checkExec: boolean;
  checkPath: boolean;
}

function rulesFor(key: string, fullPath: string): readonly ConfigKeyRule[] {
  for (const name of [fullPath, key]) {
    if (Object.hasOwn(CONFIG_KEY_RULES, name)) {
      return CONFIG_KEY_RULES[name];
    }
  }
  return [];
}

function checkEntry(
  key: string,
  value: unknown,
  pointer: string,
  options: WalkOptions,
): PolicyViolation[] {
  const violations: PolicyViolation[] = [];

  const rules = rulesFor(key, stripArrayIndices(pointer));

  for (const rule of rules) {
    const execCheck = options.checkExec ? EXEC_CHECKS[rule] : undefined;
    if (execCheck?.isBlocked(value)) {
      violations.push({ rule: execCheck.rule, pointer });
    }

    if (options.checkExec && rule === 'postprocessor') {
      if (isProhibitedPostprocessor(value)) {
        violations.push({ rule: 'prohibited-postprocessor', pointer });
      } else if (Array.isArray(value)) {
        value.forEach((element, index) => {
          if (isProhibitedPostprocessor(element)) {
            violations.push({
              rule: 'prohibited-postprocessor',
              pointer: `${pointer}[${index}]`,
            });
          }
        });
      }
    }

    const pathCheck = options.checkPath ? PATH_CHECKS[rule] : undefined;
    if (pathCheck) {
      const isConditional = isPlainObject(value) && rules.includes('conditional');
      const candidates = isConditional ? Object.values(value) : [value];
      violations.push(...candidates.flatMap((candidate) => pathCheck(candidate, pointer)));
    }
  }

  return violations;
}

function walkConfig(root: unknown, options: WalkOptions): PolicyViolation[] {
  const violations: PolicyViolation[] = [];
  let aborted = false;

  function visit(node: unknown, pointer: string, depth: number, isCookieData: boolean): void {
    if (aborted) {
      return;
    }
    if (depth > MAX_DEPTH) {
      violations.push({ rule: 'max-depth-exceeded', pointer });
      aborted = true;
      return;
    }

    if (typeof node === 'string') {
      if (options.checkExec && !isCookieData && node.startsWith('\f')) {
        violations.push({ rule: 'special-format', pointer });
      }
      return;
    }

    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        visit(item, `${pointer}[${index}]`, depth + 1, isCookieData);
      });
      return;
    }

    if (!isPlainObject(node)) {
      return;
    }

    if (
      options.checkExec &&
      !isCookieData &&
      [node.name, node.type].some(isProhibitedPostprocessor)
    ) {
      violations.push({ rule: 'prohibited-postprocessor', pointer });
    }

    // Under the top level "postprocessor" the keys are names people made up
    const keysAreOptions = !isCookieData && pointer !== 'postprocessor';
    for (const [key, value] of Object.entries(node)) {
      const keyPointer = joinPointer(pointer, key);
      if (keysAreOptions) {
        violations.push(...checkEntry(key, value, keyPointer, options));
      }
      visit(value, keyPointer, depth + 1, isCookieData || (keysAreOptions && key === 'cookies'));
      if (aborted) {
        return;
      }
    }
  }

  visit(root, '', 0, false);
  return violations;
}

export function findCommandExecutionViolations(config: unknown): PolicyViolation[] {
  return walkConfig(config, { checkExec: true, checkPath: false });
}

export function findPathViolations(config: unknown): PolicyViolation[] {
  return walkConfig(config, { checkExec: false, checkPath: true });
}

export function findConfigViolations(config: unknown): PolicyViolation[] {
  return walkConfig(config, { checkExec: true, checkPath: true });
}

function filterEnforcedViolations(violations: PolicyViolation[]): PolicyViolation[] {
  if (GALLERY_DL_MODE === 'restricted') {
    return violations;
  }
  return violations.filter((violation) => ALWAYS_ENFORCED_RULES.has(violation.rule));
}

export function assertCommandExecutionAbsent(config: unknown): void {
  const violations = filterEnforcedViolations(findCommandExecutionViolations(config));
  if (violations.length > 0) {
    throw prohibitedConfig(CLIENT_MESSAGE_PROHIBITED_SETTING, violations);
  }
}

export function assertPathsConfined(config: unknown): void {
  const violations = filterEnforcedViolations(findPathViolations(config));
  if (violations.length > 0) {
    throw prohibitedConfig(CLIENT_MESSAGE_PATH_ESCAPE, violations);
  }
}

export function assertConfigObjectAllowed(config: unknown): void {
  const violations = filterEnforcedViolations(findConfigViolations(config));
  if (violations.length > 0) {
    throw prohibitedConfig(CLIENT_MESSAGE_PROHIBITED_SETTING, violations);
  }
}

export function isProhibitedOptionId(optionId: string): boolean {
  return PROHIBITED_OPTION_IDS.has(optionId);
}

export function assertOptionIdsAllowed(optionIds: Iterable<string>): void {
  if (GALLERY_DL_MODE === 'unrestricted') {
    return;
  }
  const prohibited = Array.from(new Set(Array.from(optionIds).filter(isProhibitedOptionId)));
  if (prohibited.length > 0) {
    throw new ProhibitedOptionError(prohibited);
  }
}

export function isOptionValueBlocked(optionId: string, value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  switch (Object.hasOwn(OPTION_RULES, optionId) ? OPTION_RULES[optionId] : 'allowed') {
    case 'path':
      return checkPathValue(value, optionId) !== null;
    case 'format':
      // The command line turns a typed out \f into the real character
      return value.startsWith('\f') || value.startsWith('\\f') || climbsOut(value);
    case 'user-agent':
      return launchesProgram(value);
    default:
      return false;
  }
}

export function assertOptionValueAllowed(optionId: string, value: string): void {
  if (GALLERY_DL_MODE === 'restricted' && isOptionValueBlocked(optionId, value)) {
    throw new ProhibitedOptionError([optionId]);
  }
}
