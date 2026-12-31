/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import type {
  ActiveExtractionConfig,
  ContainerSource,
  DirectorySource,
  ExtractionBundle,
  ExtractionConfig,
  ExtractionProfile,
  GalleryDisplayConfig,
  ImageSource,
  SubRule,
  TargetedExtractionConfig,
} from '#src/content/types';
import {
  OPTIONAL_PROFILE_FIELDS,
  type OptionalProfileField,
} from '#src/shared/extractionProfileFields';

export type ProfileScope = 'host' | 'origin' | 'path';

export interface SaveExtractionProfileInput {
  scope: ProfileScope;
  host: string;
  origin?: string;
  path?: string;
  extraction: ExtractionConfig;
  rules: SubRule[];
  applyToPreview: boolean;
  autoApply?: boolean;
  name?: string;
  gallery?: GalleryDisplayConfig;
  directorySource?: DirectorySource | null;
  accumulate?: boolean | null;
}

export interface ExtractionProfileLookupResult {
  id: string;
  profile: ExtractionProfile;
}

export interface ResolveScopeResult {
  scope: ProfileScope;
  host: string;
  origin: string;
  path: string;
}

export const BUNDLE_VERSION = 1 as const;
const MAX_TOTAL_PROFILES = 1000;
const MAX_PROFILES_PER_HOST = 50;
export const MAX_DRAFT_HOSTS = 50;
export const MAX_RULES_PER_PROFILE = 500;
export const COMBINED_BUNDLE_KIND = 'gdluxx.extension-profiles.bundle';
export const COMBINED_ENVELOPE_VERSION = 1;

export const DEFAULT_EXTRACTION_CONFIG: ExtractionConfig = {
  mode: 'range',
  startSelector: '',
  endSelector: '',
};

export const DEFAULT_IMAGE_SOURCE: ImageSource = {
  via: 'selector',
  selector: 'img',
  attr: 'src',
};

export const DEFAULT_GALLERY_CONFIG: GalleryDisplayConfig = {
  thumbSizes: [150, 200, 300],
  gap: 12,
  border: 30,
  buttonCorner: 'bottom-right',
};

export function emptyBundle(): ExtractionBundle {
  return { version: BUNDLE_VERSION, profiles: {} };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normaliseString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normaliseHost(host: string): string {
  return host.trim().toLowerCase();
}

function normalisePath(path?: string): string | undefined {
  if (!path) return undefined;
  if (path === '/') return '/';
  return path.startsWith('/') ? path : `/${path}`;
}

function normaliseOrigin(origin?: string): string | undefined {
  return origin?.trim();
}

function cloneContainerSource(source: ContainerSource): ContainerSource {
  if (source.via === 'selector') {
    return { via: 'selector', selector: normaliseString(source.selector) };
  }
  if (source.via === 'string') {
    return {
      via: 'string',
      begin: normaliseString(source.begin),
      end: normaliseString(source.end),
    };
  }
  return { via: 'body' };
}

function cloneImageSource(source: ImageSource): ImageSource {
  if (source.via === 'string') {
    return {
      via: 'string',
      begin: normaliseString(source.begin),
      end: normaliseString(source.end),
    };
  }
  return {
    via: 'selector',
    selector: normaliseString(source.selector),
    attr: normaliseString(source.attr) || 'src',
  };
}

function cloneExtractionConfig(config: ExtractionConfig): ExtractionConfig {
  if (config.mode === 'targeted') {
    return {
      mode: 'targeted',
      container: cloneContainerSource(config.container),
      images: cloneImageSource(config.images),
    };
  }
  return {
    mode: 'range',
    startSelector: normaliseString(config.startSelector),
    endSelector: normaliseString(config.endSelector),
  };
}

function cloneRule(rule: SubRule, order: number): SubRule {
  return {
    id: normaliseString(rule.id) || `rule_${Date.now()}_${order}`,
    pattern: normaliseString(rule.pattern).trim(),
    replacement: normaliseString(rule.replacement),
    flags: normaliseString(rule.flags) || 'g',
    enabled: rule.enabled !== false,
    order,
  };
}

function cloneRules(rules: SubRule[] | undefined): SubRule[] {
  if (!Array.isArray(rules)) return [];
  return rules.map((rule, index) => cloneRule(rule, index));
}

export function areThumbSizesUsable(sizes: readonly unknown[]): boolean {
  return (
    sizes.length === 3 &&
    new Set(sizes).size === 3 &&
    sizes.every((size) => Number.isInteger(size) && Number(size) > 0)
  );
}

function normaliseThumbSizes(value: unknown): GalleryDisplayConfig['thumbSizes'] {
  const sizes: unknown[] = Array.isArray(value) ? value.slice(0, 3) : [];
  if (areThumbSizesUsable(sizes)) return sizes as GalleryDisplayConfig['thumbSizes'];

  const usable = sizes.filter((size): size is number => Number.isInteger(size) && Number(size) > 0);
  const [small, medium, large] = [
    ...new Set([...usable, ...DEFAULT_GALLERY_CONFIG.thumbSizes]),
  ].slice(0, 3);
  return [small, medium, large].sort((a, b) => a - b) as GalleryDisplayConfig['thumbSizes'];
}

export function cloneGalleryConfig(
  config: GalleryDisplayConfig | undefined,
): GalleryDisplayConfig | undefined {
  if (!config) return undefined;
  return {
    thumbSizes: normaliseThumbSizes(config.thumbSizes),
    gap: config.gap,
    border: config.border,
    buttonCorner: config.buttonCorner,
  };
}

type OptionalProfileFieldValues = Pick<ExtractionProfile, OptionalProfileField>;

// An empty selector means "no source", the UI can toggle the section on
// before anything is typed, and that should never round trip to storage
function cloneDirectorySource(
  source: DirectorySource | null | undefined,
): DirectorySource | null | undefined {
  if (source === null) return null;
  if (!source) return undefined;
  const selector = normaliseString(source.selector).trim();
  if (!selector) return undefined;
  const attr = normaliseString(source.attr).trim();
  const pattern = normaliseString(source.transform?.pattern).trim();
  return {
    via: 'selector',
    selector,
    attr: attr || undefined,
    transform: pattern
      ? {
          pattern,
          replacement: normaliseString(source.transform?.replacement),
          flags: normaliseString(source.transform?.flags) || undefined,
        }
      : undefined,
  };
}

function cloneAccumulate(value: boolean | null | undefined): boolean | null | undefined {
  if (value === null) return null;
  return typeof value === 'boolean' ? value : undefined;
}

const OPTIONAL_FIELD_NORMALISERS: {
  [K in OptionalProfileField]: (value: ExtractionProfile[K]) => ExtractionProfile[K];
} = {
  directorySource: cloneDirectorySource,
  accumulate: cloneAccumulate,
};

function normaliseOptionalFields(
  source: Partial<OptionalProfileFieldValues>,
): OptionalProfileFieldValues {
  const result: Record<string, unknown> = {};
  for (const field of OPTIONAL_PROFILE_FIELDS) {
    const normalise = OPTIONAL_FIELD_NORMALISERS[field] as (value: unknown) => unknown;
    result[field] = normalise(source[field]);
  }
  return result as OptionalProfileFieldValues;
}

export interface OptionalFieldMergeResult {
  profile: ExtractionProfile;
  mergedFields: OptionalProfileField[];
}

export function mergeOptionalProfileFields(
  incoming: ExtractionProfile,
  local: ExtractionProfile | undefined,
): OptionalFieldMergeResult {
  if (!local) return { profile: incoming, mergedFields: [] };

  const mergedFields: OptionalProfileField[] = [];
  const merged: ExtractionProfile = { ...incoming };
  for (const field of OPTIONAL_PROFILE_FIELDS) {
    if (incoming[field] !== undefined) continue; // a value, or an explicit null, wins
    if (local[field] === undefined) continue; // nothing local worth keeping
    (merged as unknown as Record<string, unknown>)[field] = local[field];
    mergedFields.push(field);
  }

  return mergedFields.length > 0
    ? { profile: merged, mergedFields }
    : { profile: incoming, mergedFields };
}

const KNOWN_PROFILE_KEYS: ReadonlySet<string> = new Set<string>([
  'id',
  'scope',
  'host',
  'origin',
  'path',
  'extraction',
  'rules',
  'applyToPreview',
  'autoApply',
  'name',
  'gallery',
  ...OPTIONAL_PROFILE_FIELDS,
  'createdAt',
  'updatedAt',
  'lastUsed',
]);

const KNOWN_BUNDLE_KEYS: ReadonlySet<string> = new Set<string>(['version', 'profiles']);

function cloneUnknownValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value)) as unknown;
    } catch {
      return undefined;
    }
  }
}

function preservedUnknownKeys(
  source: unknown,
  known: ReadonlySet<string>,
): Record<string, unknown> {
  if (!source || typeof source !== 'object') return {};
  const preserved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (known.has(key)) continue;
    if (key === '__proto__') continue;
    const cloned = cloneUnknownValue(value);
    if (cloned !== undefined) preserved[key] = cloned;
  }
  return preserved;
}

export function cloneExtractionProfile(profile: ExtractionProfile): ExtractionProfile {
  return {
    ...preservedUnknownKeys(profile, KNOWN_PROFILE_KEYS),
    id: normaliseString(profile.id),
    scope: profile.scope,
    host: normaliseHost(profile.host),
    origin: normaliseOrigin(profile.origin),
    path: normalisePath(profile.path),
    extraction: cloneExtractionConfig(profile.extraction),
    rules: cloneRules(profile.rules),
    applyToPreview: profile.applyToPreview === true,
    autoApply: profile.autoApply !== false,
    name: profile.name?.trim() || undefined,
    gallery: cloneGalleryConfig(profile.gallery),
    ...normaliseOptionalFields(profile),
    createdAt: typeof profile.createdAt === 'number' ? profile.createdAt : Date.now(),
    updatedAt: typeof profile.updatedAt === 'number' ? profile.updatedAt : Date.now(),
    lastUsed: typeof profile.lastUsed === 'number' ? profile.lastUsed : undefined,
  };
}

export function cloneExtractionBundle(bundle: ExtractionBundle): ExtractionBundle {
  const profiles: Record<string, ExtractionProfile> = {};
  for (const [id, profile] of Object.entries(bundle.profiles ?? {})) {
    if (id === '__proto__') continue;
    profiles[id] = cloneExtractionProfile(profile);
  }
  return {
    ...preservedUnknownKeys(bundle, KNOWN_BUNDLE_KEYS),
    version: BUNDLE_VERSION,
    profiles,
  };
}

export function cloneActiveConfig(config: ActiveExtractionConfig): ActiveExtractionConfig {
  return {
    extraction: cloneExtractionConfig(config.extraction),
    rules: cloneRules(config.rules),
    applyToPreview: config.applyToPreview === true,
    ...normaliseOptionalFields(config),
  };
}

export function buildProfileId(
  scope: ProfileScope,
  host: string,
  origin?: string,
  path?: string,
): string {
  const safeHost = normaliseHost(host);
  if (scope === 'path') {
    return `${scope}::${safeHost}::${normalisePath(path) ?? '/'}`;
  }
  if (scope === 'origin') {
    return `${scope}::${safeHost}::${normaliseOrigin(origin) ?? safeHost}`;
  }
  return `${scope}::${safeHost}`;
}

export function resolveScopeParts(urlString: string): ResolveScopeResult | null {
  try {
    const parsed = new URL(urlString);
    return {
      scope: 'host',
      host: normaliseHost(parsed.hostname),
      origin: parsed.origin,
      path: normalisePath(parsed.pathname) ?? '/',
    };
  } catch {
    return null;
  }
}

function isContainerSourceValid(source: ContainerSource): boolean {
  if (source.via === 'selector') return normaliseString(source.selector).trim().length > 0;
  if (source.via === 'string') return !!source.begin && !!source.end;
  return true; // `body` needs nothing
}

function isImageSourceValid(source: ImageSource): boolean {
  if (source.via === 'string') return !!source.begin && !!source.end;
  return normaliseString(source.selector).trim().length > 0;
}

export function isTargetedConfigValid(config: TargetedExtractionConfig): boolean {
  return isContainerSourceValid(config.container) && isImageSourceValid(config.images);
}

export function normaliseExtractionConfig(config: ExtractionConfig): ExtractionConfig {
  if (config.mode !== 'targeted') return config;

  const container: ContainerSource = isContainerSourceValid(config.container)
    ? config.container
    : { via: 'body' };
  const images: ImageSource = isImageSourceValid(config.images)
    ? config.images
    : { ...DEFAULT_IMAGE_SOURCE };

  if (container === config.container && images === config.images) return config;
  return { mode: 'targeted', container, images };
}

export function hasExtractionContent(profile: ExtractionProfile): boolean {
  const { extraction, rules, gallery } = profile;
  if (extraction.mode === 'range') {
    if (extraction.startSelector.trim() || extraction.endSelector.trim()) return true;
  } else {
    if (isTargetedConfigValid(extraction)) return true;
  }
  if (rules.some((r) => r.pattern.trim().length > 0)) return true;
  if (gallery !== undefined) return true;
  if (profile.directorySource?.selector.trim()) return true;
  return false;
}

export function pruneByLimits(bundle: ExtractionBundle): void {
  const entries = Object.entries(bundle.profiles);
  if (entries.length > MAX_TOTAL_PROFILES) {
    entries
      .sort(([, a], [, b]) => {
        const aLast = a.lastUsed ?? a.updatedAt;
        const bLast = b.lastUsed ?? b.updatedAt;
        return aLast - bLast;
      })
      .slice(0, entries.length - MAX_TOTAL_PROFILES)
      .forEach(([id]) => {
        delete bundle.profiles[id];
      });
  }

  const grouped = new Map<string, Array<[string, ExtractionProfile]>>();
  for (const [id, profile] of Object.entries(bundle.profiles)) {
    const list = grouped.get(profile.host) ?? [];
    list.push([id, profile]);
    grouped.set(profile.host, list);
  }

  for (const [, list] of grouped) {
    if (list.length <= MAX_PROFILES_PER_HOST) continue;
    list
      .sort(([, a], [, b]) => {
        const aLast = a.lastUsed ?? a.updatedAt;
        const bLast = b.lastUsed ?? b.updatedAt;
        return aLast - bLast;
      })
      .slice(0, list.length - MAX_PROFILES_PER_HOST)
      .forEach(([id]) => {
        delete bundle.profiles[id];
      });
  }
}

// Collapses any targeted config an older build persisted in an unusable shape
// `updatedAt` is left alone intentionally
export function repairStoredProfiles(bundle: ExtractionBundle): boolean {
  let changed = false;
  for (const [id, profile] of Object.entries(bundle.profiles)) {
    const repaired = normaliseExtractionConfig(profile.extraction);
    if (repaired !== profile.extraction) {
      bundle.profiles[id] = { ...profile, extraction: repaired };
      changed = true;
    }
  }
  return changed;
}

function matchByScope(url: URL, profile: ExtractionProfile): boolean {
  if (profile.scope === 'host') {
    return profile.host === normaliseHost(url.hostname);
  }
  if (profile.scope === 'origin') {
    return (
      profile.host === normaliseHost(url.hostname) && profile.origin === normaliseOrigin(url.origin)
    );
  }
  const candidatePath = normalisePath(url.pathname) ?? '/';
  return (
    profile.host === normaliseHost(url.hostname) &&
    profile.path === candidatePath &&
    profile.scope === 'path'
  );
}

/** Base for errors whose message is written for the user. */
export class ProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileError';
  }
}

export class ProfileRuleLimitError extends ProfileError {
  readonly ruleCount: number;

  constructor(ruleCount: number) {
    super(`A profile can hold at most ${MAX_RULES_PER_PROFILE} rules; this one has ${ruleCount}.`);
    this.name = 'ProfileRuleLimitError';
    this.ruleCount = ruleCount;
  }
}

export class ProfileCapacityError extends ProfileError {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileCapacityError';
  }
}

export class ProfileHostMissingError extends ProfileError {
  constructor() {
    super("This page has no hostname, so an extraction profile can't be saved for it.");
    this.name = 'ProfileHostMissingError';
  }
}

export const BUNDLE_TOO_NEW_MESSAGE =
  'This backup was created by a newer version of the extension — update the extension to restore it.';

export class BundleVersionTooNewError extends ProfileError {
  readonly bundleVersion: number;

  constructor(bundleVersion: number, message = BUNDLE_TOO_NEW_MESSAGE) {
    super(message);
    this.name = 'BundleVersionTooNewError';
    this.bundleVersion = bundleVersion;
  }
}

export function assertSavable({ rules, host }: SaveExtractionProfileInput): void {
  if (rules.length > MAX_RULES_PER_PROFILE) throw new ProfileRuleLimitError(rules.length);
  // An empty host yields ids like `host::`, which the server rejects on backup
  if (!normaliseHost(host)) throw new ProfileHostMissingError();
}

export function buildSavedProfile(
  input: SaveExtractionProfileInput,
  profiles: Record<string, ExtractionProfile>,
): ExtractionProfile {
  assertSavable(input);

  const now = Date.now();
  const host = normaliseHost(input.host);
  const origin = input.scope === 'host' ? undefined : normaliseOrigin(input.origin);
  const path = input.scope === 'path' ? (normalisePath(input.path) ?? '/') : undefined;
  const id = buildProfileId(input.scope, host, origin, path);
  const existing = profiles[id];

  const profile: ExtractionProfile = {
    ...preservedUnknownKeys(existing, KNOWN_PROFILE_KEYS),
    id,
    scope: input.scope,
    host,
    origin,
    path,
    extraction: normaliseExtractionConfig(cloneExtractionConfig(input.extraction)),
    rules: cloneRules(input.rules),
    applyToPreview: input.applyToPreview,
    autoApply: input.autoApply ?? existing?.autoApply ?? true,
    name: input.name ?? existing?.name,
    gallery: cloneGalleryConfig(input.gallery ?? existing?.gallery),
    ...normaliseOptionalFields(input),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastUsed: now,
  };

  if (!hasExtractionContent(profile)) {
    throw new ProfileError(
      'Profile must have selectors, a valid targeted config, rules, or gallery settings',
    );
  }
  return profile;
}

const recency = (profile: ExtractionProfile): number => profile.lastUsed ?? profile.updatedAt;

export function profilesForHost(bundle: ExtractionBundle, host: string): ExtractionProfile[] {
  const safeHost = normaliseHost(host);
  return Object.values(bundle.profiles)
    .filter((profile) => profile.host === safeHost)
    .sort((a, b) => recency(b) - recency(a));
}

const SCOPE_WEIGHT: Record<ProfileScope, number> = { path: 3, origin: 2, host: 1 };

export function findProfileForUrl(
  bundle: ExtractionBundle,
  urlString: string,
): ExtractionProfileLookupResult | null {
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }

  const [match] = Object.entries(bundle.profiles)
    .filter(([, profile]) => profile.autoApply && matchByScope(url, profile))
    .sort(
      ([, a], [, b]) => SCOPE_WEIGHT[b.scope] - SCOPE_WEIGHT[a.scope] || recency(b) - recency(a),
    );
  return match ? { id: match[0], profile: match[1] } : null;
}

const PROFILE_SCOPES: readonly unknown[] = ['host', 'origin', 'path'];

function normaliseIncomingProfile(incoming: unknown): ExtractionProfile | null {
  if (!isRecord(incoming)) return null;
  const profile = incoming as unknown as ExtractionProfile;

  const scope = profile.scope ?? 'host';
  if (!PROFILE_SCOPES.includes(scope)) return null;
  const host = normaliseHost(normaliseString(profile.host));
  if (!host) return null;
  const origin = scope === 'host' ? undefined : normaliseString(profile.origin).trim();
  if (scope === 'origin' && !origin) return null;
  const path = scope === 'path' ? (normalisePath(normaliseString(profile.path)) ?? '/') : undefined;

  if (Array.isArray(profile.rules) && profile.rules.length > MAX_RULES_PER_PROFILE) return null;

  try {
    if (profile.extraction.mode === 'targeted') {
      if (!isTargetedConfigValid(profile.extraction)) return null;
    } else if (profile.extraction.mode !== 'range') {
      return null;
    }

    const normalised = cloneExtractionProfile({
      ...profile,
      id: buildProfileId(scope, host, origin, path),
      scope,
      host,
      origin: origin || undefined,
      path,
    });
    return hasExtractionContent(normalised) ? normalised : null;
  } catch {
    return null;
  }
}

function readBundleVersion(bundle: unknown): number {
  if (!bundle || typeof bundle !== 'object') return BUNDLE_VERSION;
  const raw = (bundle as { version?: unknown }).version;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : BUNDLE_VERSION;
}

export function assertBundleReadable(bundle: unknown): void {
  const version = readBundleVersion(bundle);
  if (version > BUNDLE_VERSION) {
    throw new BundleVersionTooNewError(version);
  }
}

export const INVALID_IMPORT_MESSAGE = 'Invalid extraction profile import payload';
export const PARTIAL_CONVERSION_MESSAGE =
  'This file looks like a partially converted extension export. Profiles must be nested under "extraction".';

export function normaliseImportPayload(raw: unknown): ExtractionBundle {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(INVALID_IMPORT_MESSAGE);
  }
  const obj = raw as Record<string, unknown>;

  if ('kind' in obj) {
    if (obj.kind !== COMBINED_BUNDLE_KIND) {
      throw new Error('File is not a gdluxx extension profile bundle.');
    }

    if (obj.profiles !== undefined) {
      throw new Error(PARTIAL_CONVERSION_MESSAGE);
    }

    const version = obj.version;
    if (typeof version !== 'number' || !Number.isInteger(version)) {
      throw new Error(INVALID_IMPORT_MESSAGE);
    }
    if (version > COMBINED_ENVELOPE_VERSION) {
      throw new BundleVersionTooNewError(version);
    }

    if (version !== COMBINED_ENVELOPE_VERSION) {
      throw new Error(INVALID_IMPORT_MESSAGE);
    }

    const extraction = obj.extraction;

    if (extraction === undefined) return { version: BUNDLE_VERSION, profiles: {} };
    if (!extraction || typeof extraction !== 'object' || Array.isArray(extraction)) {
      throw new Error(INVALID_IMPORT_MESSAGE);
    }
    return extraction as ExtractionBundle;
  }

  const profiles = obj.profiles;
  if (profiles && typeof profiles === 'object' && !Array.isArray(profiles)) {
    const raw = obj.version;
    const version =
      typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : BUNDLE_VERSION;
    return { ...(obj as object), version, profiles } as ExtractionBundle;
  }

  throw new Error(INVALID_IMPORT_MESSAGE);
}

export interface ExtractionImportPlan {
  toAdd: ExtractionProfile[];
  toOverwrite: ExtractionProfile[];
  skippedOlder: number;
  skippedInvalid: number;
  skippedDuplicate: number;
  mergedFields: number;
  mergedProfiles: number;
  newerWins: boolean;
}

export interface ExtractionImportApplyResult {
  added: number;
  overwritten: number;
  skippedOlder: number;
  skippedInvalid: number;
  skippedDuplicate: number;
  mergedFields: number;
  mergedProfiles: number;
}

export function planImport(
  bundle: ExtractionBundle,
  current: ExtractionBundle,
  newerWins: boolean,
): ExtractionImportPlan {
  if (!isRecord(bundle) || !isRecord(bundle.profiles)) {
    throw new Error(INVALID_IMPORT_MESSAGE);
  }

  assertBundleReadable(bundle);

  const plan: ExtractionImportPlan = {
    toAdd: [],
    toOverwrite: [],
    skippedOlder: 0,
    skippedInvalid: 0,
    skippedDuplicate: 0,
    mergedFields: 0,
    mergedProfiles: 0,
    newerWins,
  };

  const incomingById = new Map<string, ExtractionProfile>();
  for (const incoming of Object.values(bundle.profiles)) {
    const normalised = normaliseIncomingProfile(incoming);
    if (!normalised) {
      plan.skippedInvalid += 1;
      continue;
    }
    const previous = incomingById.get(normalised.id);
    if (previous) plan.skippedDuplicate += 1;
    if (!previous || normalised.updatedAt > previous.updatedAt) {
      incomingById.set(normalised.id, normalised);
    }
  }

  for (const incoming of incomingById.values()) {
    const local = current.profiles[incoming.id];
    if (!local) {
      plan.toAdd.push(incoming);
      continue;
    }
    // Equal timestamps mean the same sync generation — treat as up to date.
    if (newerWins && incoming.updatedAt <= local.updatedAt) {
      plan.skippedOlder += 1;
      continue;
    }
    const { mergedFields } = mergeOptionalProfileFields(incoming, local);
    if (mergedFields.length > 0) {
      plan.mergedFields += mergedFields.length;
      plan.mergedProfiles += 1;
    }
    plan.toOverwrite.push(incoming);
  }

  return plan;
}

function collectImportCapViolations(profiles: Record<string, ExtractionProfile>): string[] {
  const violations: string[] = [];
  const entries = Object.values(profiles);

  if (entries.length > MAX_TOTAL_PROFILES) {
    violations.push(
      `Importing would leave ${entries.length} profiles; the extension holds at most ${MAX_TOTAL_PROFILES}.`,
    );
  }

  const perHost = new Map<string, number>();
  for (const profile of entries) {
    perHost.set(profile.host, (perHost.get(profile.host) ?? 0) + 1);
  }
  for (const [host, count] of perHost) {
    if (count > MAX_PROFILES_PER_HOST) {
      violations.push(
        `Host "${host}" would have ${count} profiles; max allowed is ${MAX_PROFILES_PER_HOST}.`,
      );
    }
  }

  return violations;
}

export function applyImportPlan(
  plan: ExtractionImportPlan,
  current: ExtractionBundle,
): { bundle: ExtractionBundle; applied: ExtractionImportApplyResult } {
  const profiles = { ...current.profiles };
  const applied: ExtractionImportApplyResult = {
    added: 0,
    overwritten: 0,
    skippedOlder: plan.skippedOlder,
    skippedInvalid: plan.skippedInvalid,
    skippedDuplicate: plan.skippedDuplicate,
    mergedFields: 0,
    mergedProfiles: 0,
  };

  for (const incoming of [...plan.toAdd, ...plan.toOverwrite]) {
    // Local profiles may have changed while the confirmation dialog was open
    const local = profiles[incoming.id];
    if (plan.newerWins && local && local.updatedAt > incoming.updatedAt) {
      applied.skippedOlder += 1;
      continue;
    }
    const { profile, mergedFields } = mergeOptionalProfileFields(incoming, local);
    if (mergedFields.length > 0) {
      applied.mergedFields += mergedFields.length;
      applied.mergedProfiles += 1;
    }
    profiles[incoming.id] = cloneExtractionProfile(profile);
    if (local) applied.overwritten += 1;
    else applied.added += 1;
  }

  const violations = collectImportCapViolations(profiles);
  if (violations.length > 0) {
    throw new ProfileCapacityError(violations.join('\n'));
  }

  return { bundle: { ...current, version: BUNDLE_VERSION, profiles }, applied };
}
