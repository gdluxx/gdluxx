/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { SvelteDate, SvelteMap, SvelteSet } from 'svelte/reactivity';
import { toastStore } from '#stores/toast';
import type {
  ActiveExtractionConfig,
  DirectorySource,
  ExtractionConfig,
  ExtractionProfile,
  GalleryDisplayConfig,
  RangeExtractionConfig,
  TargetedExtractionConfig,
} from '#src/content/types';
import {
  applyExtractionImportPlan,
  buildProfileId,
  clearDraftConfig,
  clearExtractionProfiles,
  COMBINED_BUNDLE_KIND,
  COMBINED_ENVELOPE_VERSION,
  DEFAULT_EXTRACTION_CONFIG,
  DEFAULT_GALLERY_CONFIG,
  deleteExtractionProfile,
  exportExtractionProfiles,
  getExtractionStorageStatus,
  getPreferredScope,
  getProfileForUrl,
  getProfilesForHost,
  hasExtractionContent,
  importExtractionProfiles,
  isTargetedConfigValid,
  normaliseExtractionConfig,
  normaliseImportPayload,
  planExtractionImport,
  ProfileError,
  type ExtractionImportApplyResult,
  type ExtractionImportPlan,
  loadDraftConfig,
  loadExtractionProfiles,
  loadGalleryDefaults,
  MAX_RULES_PER_PROFILE,
  persistDraftConfig,
  renameExtractionProfile,
  resetExtractionProfiles,
  resolveScopeParts,
  saveExtractionProfile,
  saveGalleryDefaults,
  setPreferredScope,
  type ProfileScope,
  type SaveExtractionProfileInput,
} from '#utils/storageExtractionProfiles';
import { applySubRules, createSubRule, type SubResult, type SubRule } from '#utils/substitution';
import {
  readIgnoredExtractionProfileIds,
  persistIgnoredExtractionProfileIds,
} from '#utils/persistence';
import {
  deleteExtractionBackup,
  fetchExtractionBackup,
  saveExtractionBackup,
  type ExtractionBackupPayload,
} from '#utils/messaging';
import {
  createSyncId,
  nextRevision,
  publishExtractionConfigChange,
  subscribeExtractionConfigChange,
} from '#utils/extractionProfileSync';
import type { RemoteBackupMeta } from '#src/content/types';
import { getServerCompat, isBlocked } from '#src/shared/serverCompat';
import {
  fieldsStrippedMessage,
  fieldsUnsupportedMessage,
  OPTIONAL_PROFILE_FIELDS,
  OPTIONAL_PROFILE_FIELD_CAPABILITIES,
  type OptionalProfileField,
} from '#src/shared/extractionProfileFields';

export interface ApplyResult {
  links: string[];
  images: string[];
  linkCounts: Record<string, number>;
  imageCounts: Record<string, number>;
  newSelection: Set<string>;
  modifiedCount: number;
}

export interface ResetResult {
  links: string[];
  images: string[];
  linkCounts: Record<string, number>;
  imageCounts: Record<string, number>;
  newSelection: Set<string>;
}

interface ApplySubstitutionOptions {
  notify?: boolean;
}

export function createExtractionProfileStore() {
  const syncId = createSyncId();
  let lastPersistedJson: string | null = null;
  let lastRevision = 0;

  // Active config state
  let extraction = $state<ExtractionConfig>({ ...DEFAULT_EXTRACTION_CONFIG });
  let rules = $state<SubRule[]>([]);
  let applyToPreview = $state(false);
  let scope = $state<ProfileScope>('host');
  let directorySource = $state<DirectorySource | null | undefined>(undefined);
  let accumulate = $state(false);

  // Profile management
  let activeProfileId = $state<string | null>(null);
  let activeProfile = $state<ExtractionProfile | null>(null);
  let autoAppliedProfile = $state(false);
  const ignoredProfileIds = new SvelteSet<string>();
  let hostProfiles = $state<ExtractionProfile[]>([]);
  let allProfiles = $state<ExtractionProfile[]>([]);

  // URL modification tracking (from substitution pattern)
  const urlModifications = new SvelteMap<string, SubResult>();
  const modifiedUrls = new SvelteSet<string>();

  // Remote backup
  let remoteBackupMeta = $state<RemoteBackupMeta | null>(null);
  let backupLoading = $state(false);
  let backupStatusMessage = $state('');
  let pendingRestore = $state<{ plan: ExtractionImportPlan } | null>(null);
  let fieldSupportWarning = $state<string | null>(null);

  // UI state
  let profileSearch = $state('');
  let profileNameDrafts = $state<Record<string, string>>({});
  let statusMessage = $state<string | null>(null);
  let storageWarning = $state<string | null>(null);
  let storageResettable = $state(false);

  // Import/export state
  let importText = $state('');
  let importError = $state<string | null>(null);
  let isImporting = $state(false);
  let isClearing = $state(false);
  let isExporting = $state(false);
  let isSaving = $state(false);

  // Gallery defaults
  let galleryDefaults = $state<GalleryDisplayConfig>({ ...DEFAULT_GALLERY_CONFIG });

  // Lifecycle
  let initialized = $state(false);
  let currentUrl = $state('');
  let configLoaded = $state(false);
  let draftHost = $state('');

  // Derived

  const hasActiveFilters = $derived(() => {
    if (extraction.mode === 'range') {
      return !!(extraction.startSelector.trim() || extraction.endSelector.trim());
    }
    return isTargetedConfigValid(extraction as TargetedExtractionConfig);
  });

  const hasActiveRules = $derived(() =>
    rules.some((r) => r.enabled && r.pattern.trim().length > 0),
  );

  const hasDirectorySource = $derived(() => !!directorySource?.selector.trim());

  const activeProfileDiffers = $derived(() => {
    if (!activeProfile) return false;
    if (activeProfile.applyToPreview !== applyToPreview) return true;
    if (!extractionConfigsEqual(activeProfile.extraction, extraction)) return true;
    if (
      JSON.stringify(activeProfile.directorySource ?? null) !==
      JSON.stringify(directorySource ?? null)
    ) {
      return true;
    }
    if ((activeProfile.accumulate === true) !== accumulate) return true;
    return rulesDiffer(activeProfile.rules, rules);
  });

  const filteredProfiles = $derived(() => {
    if (!profileSearch.trim()) return allProfiles;
    const query = profileSearch.trim().toLowerCase();
    return allProfiles.filter((profile) => {
      const parts = [
        profile.host,
        profile.origin ?? '',
        profile.path ?? '',
        profile.name ?? '',
        profile.scope,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return parts.includes(query);
    });
  });

  // Helpers

  function extractionConfigsEqual(a: ExtractionConfig, b: ExtractionConfig): boolean {
    if (a.mode !== b.mode) return false;
    if (a.mode === 'range' && b.mode === 'range') {
      return a.startSelector === b.startSelector && a.endSelector === b.endSelector;
    }
    if (a.mode === 'targeted' && b.mode === 'targeted') {
      return JSON.stringify(a) === JSON.stringify(b);
    }
    return false;
  }

  function rulesDiffer(profileRules: SubRule[], currentRules: SubRule[]): boolean {
    if (profileRules.length !== currentRules.length) return true;
    for (let index = 0; index < profileRules.length; index += 1) {
      const a = profileRules[index];
      const b = currentRules[index];
      if (
        a.pattern !== b.pattern ||
        a.replacement !== b.replacement ||
        a.flags !== b.flags ||
        a.enabled !== b.enabled ||
        index !== (b.order ?? index)
      ) {
        return true;
      }
    }
    return false;
  }

  function buildProfileMessage(profile: ExtractionProfile): string {
    if (profile.name?.trim()) return profile.name.trim();
    if (profile.scope === 'path' && profile.path) return `${profile.host}${profile.path}`;
    if (profile.scope === 'origin' && profile.origin) return profile.origin;
    return profile.host;
  }

  function userMessage(error: unknown, fallback: string): string {
    return error instanceof ProfileError ? error.message : fallback;
  }

  function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
  }

  function describeImportSkips(result: ExtractionImportApplyResult): string {
    const parts: string[] = [];
    if (result.skippedInvalid > 0) {
      parts.push(`${plural(result.skippedInvalid, 'profile')} could not be read`);
    }
    if (result.skippedOlder > 0) {
      parts.push(`${plural(result.skippedOlder, 'profile')} already up to date`);
    }
    if (result.skippedDuplicate > 0) {
      parts.push(`${plural(result.skippedDuplicate, 'duplicate')} skipped`);
    }
    return parts.length > 0 ? `${parts.join(', ')}.` : 'The file contained no usable profiles.';
  }

  function summariseImport(result: ExtractionImportApplyResult): string {
    const parts = [`${result.added} added`, `${result.overwritten} updated`];
    if (result.skippedInvalid > 0) parts.push(`${result.skippedInvalid} skipped as invalid`);
    if (result.skippedOlder > 0) parts.push(`${result.skippedOlder} already up to date`);
    if (result.skippedDuplicate > 0) {
      parts.push(`${plural(result.skippedDuplicate, 'duplicate')} skipped`);
    }
    if (result.mergedFields > 0) {
      parts.push(`${plural(result.mergedFields, 'local field value')} kept`);
    }
    return `Imported extraction profiles: ${parts.join(', ')}.`;
  }

  function setIgnored(next: ReadonlySet<string>) {
    ignoredProfileIds.clear();
    for (const value of next) {
      ignoredProfileIds.add(value);
    }
  }

  async function refreshFieldSupportWarning(): Promise<void> {
    try {
      const compat = await getServerCompat();
      const blocked = OPTIONAL_PROFILE_FIELDS.filter((field) =>
        isBlocked(compat, OPTIONAL_PROFILE_FIELD_CAPABILITIES[field]),
      );
      fieldSupportWarning = blocked.length > 0 ? fieldsUnsupportedMessage(blocked) : null;
    } catch {
      fieldSupportWarning = null;
    }
  }

  function noteStrippedFields(fields: OptionalProfileField[] | undefined): void {
    if (!fields || fields.length === 0) return;
    fieldSupportWarning = fieldsStrippedMessage(fields);
    toastStore.warning(fieldSupportWarning);
  }

  function noteSkippedProfiles(skipped: ExtractionBackupPayload['skipped']): void {
    if (!skipped || skipped.count === 0) return;
    const ids = skipped.profiles.map((profile) => profile.id).join(', ') || 'unknown';
    const message = `${skipped.count} profile(s) could not be stored by the server and are missing from this backup: ${ids}`;
    fieldSupportWarning = message;
    toastStore.warning(message);
  }

  function setRemoteMeta(payload: ExtractionBackupPayload | null) {
    if (!payload) {
      remoteBackupMeta = null;
      return;
    }
    remoteBackupMeta = {
      hasBackup: payload.hasBackup,
      profileCount: payload.profileCount,
      syncedBy: payload.syncedBy,
      updatedAt: payload.updatedAt,
    };
  }

  function getCurrentScopeInput(scopeOverride?: ProfileScope): SaveExtractionProfileInput {
    const scopeToUse = scopeOverride ?? scope;
    if (typeof window === 'undefined') {
      return {
        scope: scopeToUse,
        host: '',
        origin: '',
        path: '/',
        extraction,
        rules,
        applyToPreview,
        directorySource,
        accumulate,
      };
    }
    const resolved = resolveScopeParts(currentUrl);
    return {
      scope: scopeToUse,
      host: resolved?.host ?? '',
      origin: resolved?.origin,
      path: resolved?.path,
      extraction,
      rules,
      applyToPreview,
      directorySource,
      accumulate,
    };
  }

  function updateModificationTracking(url: string, result: SubResult | null) {
    if (result === null) {
      urlModifications.delete(url);
      modifiedUrls.delete(url);
      return;
    }
    urlModifications.set(url, result);
    modifiedUrls.add(url);
  }

  // Config setters

  function setExtractionMode(mode: 'range' | 'targeted') {
    if (mode === 'range') {
      extraction = { mode: 'range', startSelector: '', endSelector: '' };
    } else {
      extraction = {
        mode: 'targeted',
        container: { via: 'body' },
        images: { via: 'selector', selector: 'img', attr: 'src' },
      };
    }
  }

  function setStartSelector(value: string) {
    if (extraction.mode !== 'range') return;
    extraction = { ...extraction, startSelector: value } as RangeExtractionConfig;
  }

  function setEndSelector(value: string) {
    if (extraction.mode !== 'range') return;
    extraction = { ...extraction, endSelector: value } as RangeExtractionConfig;
  }

  function setContainerSource(container: TargetedExtractionConfig['container']) {
    if (extraction.mode !== 'targeted') return;
    extraction = { ...extraction, container } as TargetedExtractionConfig;
  }

  function setImageSource(images: TargetedExtractionConfig['images']) {
    if (extraction.mode !== 'targeted') return;
    extraction = { ...extraction, images } as TargetedExtractionConfig;
  }

  function setScope(value: ProfileScope) {
    scope = value;
  }

  function setApplyToPreview(value: boolean) {
    applyToPreview = value;
  }

  function setAccumulate(value: boolean) {
    accumulate = value;
  }

  function setDirectorySource(source: DirectorySource | null | undefined) {
    directorySource = source;
  }

  function setProfileSearch(value: string) {
    profileSearch = value;
  }

  function setImportText(value: string) {
    importText = value;
    importError = null;
  }

  function updateNameDraft(id: string, value: string) {
    profileNameDrafts[id] = value;
  }

  // Rule management

  function addRule() {
    rules = [...rules, createSubRule('', '', 'g', rules.length)];
  }

  function updateRule(id: string, updates: Partial<SubRule>) {
    rules = rules.map((rule) => (rule.id === id ? { ...rule, ...updates } : rule));
  }

  function deleteRule(id: string) {
    rules = rules.filter((rule) => rule.id !== id).map((r, i) => ({ ...r, order: i }));
  }

  function reorderRules(newOrder: SubRule[]) {
    rules = newOrder.map((rule, index) => ({ ...rule, order: index }));
  }

  // Profile CRUD

  async function saveProfile(scopeOverride?: ProfileScope): Promise<void> {
    extraction = normaliseExtractionConfig(extraction);

    if (rules.length > MAX_RULES_PER_PROFILE) {
      toastStore.warning(
        `A profile can hold at most ${MAX_RULES_PER_PROFILE} rules; remove some before saving.`,
      );
      return;
    }

    const scopeToUse = scopeOverride ?? scope;
    const resolved = resolveScopeParts(currentUrl);
    const host = resolved?.host ?? '';
    if (!host) {
      toastStore.warning(
        "This page has no hostname (local files, blank pages), so an extraction profile can't be saved for it.",
      );
      return;
    }
    const origin = resolved?.origin;
    const path = resolved?.path;
    const id = buildProfileId(scopeToUse, host, origin, path);
    const now = Date.now();

    const candidate: ExtractionProfile = {
      id,
      scope: scopeToUse,
      host,
      origin: scopeToUse === 'host' ? undefined : origin,
      path: scopeToUse === 'path' ? (path ?? '/') : undefined,
      extraction,
      rules,
      applyToPreview,
      autoApply: true,
      directorySource,
      accumulate,
      createdAt: now,
      updatedAt: now,
    };

    if (!hasExtractionContent(candidate)) {
      toastStore.warning(
        'Add selectors, rules, a directory source, or gallery settings before saving.',
      );
      return;
    }

    if (isSaving) return;
    isSaving = true;

    try {
      const payload = getCurrentScopeInput(scopeToUse);
      const { profile, id: savedId } = await saveExtractionProfile(payload);
      activeProfileId = savedId;
      activeProfile = profile;
      scope = scopeToUse;
      statusMessage = buildProfileMessage(profile);
      autoAppliedProfile = false;

      const nextIgnored = new SvelteSet(ignoredProfileIds);
      if (nextIgnored.has(savedId)) {
        nextIgnored.delete(savedId);
        setIgnored(nextIgnored);
        persistIgnoredExtractionProfileIds(nextIgnored);
      }

      await setPreferredScope(scopeToUse);
      await refreshHostProfiles(currentUrl);
      await loadAllProfilesInternal();
      toastStore.success('Saved extraction profile for this site.');
    } catch (error) {
      console.error('Failed to save extraction profile', error);
      toastStore.error(userMessage(error, 'Failed to save extraction profile.'));
    } finally {
      isSaving = false;
    }
  }

  async function deleteProfile(): Promise<void> {
    if (!activeProfileId) return;
    if (!confirm('Remove the saved extraction profile for this site?')) return;

    try {
      await deleteExtractionProfile(activeProfileId);
      const nextIgnored = new SvelteSet(ignoredProfileIds);
      nextIgnored.delete(activeProfileId);
      setIgnored(nextIgnored);
      persistIgnoredExtractionProfileIds(nextIgnored);

      activeProfileId = null;
      activeProfile = null;
      statusMessage = null;
      autoAppliedProfile = false;

      toastStore.success('Extraction profile removed.');
      await refreshHostProfiles(currentUrl);
      await loadAllProfilesInternal();
    } catch (error) {
      console.error('Failed to delete extraction profile', error);
      toastStore.error(userMessage(error, 'Failed to delete extraction profile.'));
    }
  }

  async function deleteProfileById(id: string): Promise<void> {
    if (!confirm('Delete this saved extraction profile?')) return;
    try {
      await deleteExtractionProfile(id);
      if (activeProfileId === id) {
        activeProfileId = null;
        activeProfile = null;
        statusMessage = null;
        autoAppliedProfile = false;
      }
      const next = new SvelteSet(ignoredProfileIds);
      if (next.delete(id)) {
        setIgnored(next);
        persistIgnoredExtractionProfileIds(next);
      }
      toastStore.success('Deleted extraction profile.');
      await refreshHostProfiles(currentUrl);
      await loadAllProfilesInternal();
    } catch (error) {
      console.error('Failed to delete extraction profile by id', error);
      toastStore.error(userMessage(error, 'Failed to delete extraction profile.'));
    }
  }

  async function applyProfile(id: string): Promise<void> {
    await refreshHostProfiles(currentUrl);
    await loadAllProfilesInternal();

    const profile = hostProfiles.find((p) => p.id === id) ?? allProfiles.find((p) => p.id === id);
    if (!profile) return;

    extraction = profile.extraction;
    rules = profile.rules.slice().sort((a, b) => a.order - b.order);
    applyToPreview = profile.applyToPreview;
    directorySource = profile.directorySource;
    accumulate = profile.accumulate === true;
    activeProfileId = profile.id;
    activeProfile = profile;
    scope = profile.scope;
    statusMessage = buildProfileMessage(profile);
    autoAppliedProfile = false;

    const next = new SvelteSet(ignoredProfileIds);
    if (next.has(profile.id)) {
      next.delete(profile.id);
      setIgnored(next);
      persistIgnoredExtractionProfileIds(next);
    }

    toastStore.success('Applied extraction profile.');
  }

  async function renameProfile(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    const existing = allProfiles.find((p) => p.id === id);
    if (existing && (existing.name ?? '') === trimmed) return;

    try {
      await renameExtractionProfile(id, trimmed);
      await refreshHostProfiles(currentUrl);
      await loadAllProfilesInternal();
    } catch (error) {
      console.error('Failed to rename extraction profile', error);
      toastStore.error(userMessage(error, 'Failed to rename extraction profile.'));
    }
  }

  function ignoreProfile(): void {
    if (!activeProfileId) return;
    const next = new SvelteSet(ignoredProfileIds);
    next.add(activeProfileId);
    setIgnored(next);
    persistIgnoredExtractionProfileIds(next);
    statusMessage = 'Saved extraction profile ignored for this session.';
    activeProfileId = null;
    activeProfile = null;
    autoAppliedProfile = false;
    toastStore.info('Saved extraction profile will be ignored until you reload the page.');
  }

  // Import/export

  async function exportProfiles(): Promise<void> {
    if (isExporting) return;
    isExporting = true;
    try {
      const bundle = await exportExtractionProfiles();
      const envelope = {
        kind: COMBINED_BUNDLE_KIND,
        version: COMBINED_ENVELOPE_VERSION,
        exportedAt: Date.now(),
        extraction: bundle,
      };
      const json = JSON.stringify(envelope, null, 2);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const stamp = new SvelteDate().toISOString().slice(0, 10);
      a.download = `gdluxx-profiles-extension-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toastStore.success('Exported extraction profiles.');
    } catch (error) {
      console.error('Failed to export extraction profiles', error);
      toastStore.error(userMessage(error, 'Failed to export extraction profiles.'));
    } finally {
      isExporting = false;
    }
  }

  async function importProfiles(): Promise<void> {
    if (!importText.trim()) {
      importError = 'Paste exported JSON before importing.';
      return;
    }
    if (isImporting) return;
    isImporting = true;
    importError = null;
    try {
      const payload = normaliseImportPayload(JSON.parse(importText));
      const result = await importExtractionProfiles(payload);

      if (result.added + result.overwritten === 0) {
        toastStore.warning(`No profiles imported. ${describeImportSkips(result)}`);
      } else {
        toastStore.success(summariseImport(result));
        importText = '';
      }

      await refreshHostProfiles(currentUrl);
      await loadAllProfilesInternal();
    } catch (error) {
      console.error('Failed to import extraction profiles', error);
      importError =
        error instanceof Error ? error.message : 'Unknown error while importing profiles';
      toastStore.error(userMessage(error, 'Failed to import extraction profiles.'));
    } finally {
      isImporting = false;
    }
  }

  async function emptyLocalProfiles(
    question: string,
    empty: () => Promise<void>,
    messages: { done: string; failed: string },
  ): Promise<void> {
    if (isClearing) return;
    if (!confirm(question)) return;
    isClearing = true;
    try {
      await empty();
      activeProfileId = null;
      activeProfile = null;
      statusMessage = null;
      autoAppliedProfile = false;
      const cleared = new SvelteSet<string>();
      setIgnored(cleared);
      persistIgnoredExtractionProfileIds(cleared);
      toastStore.success(messages.done);
    } catch (error) {
      console.error(messages.failed, error);
      toastStore.error(userMessage(error, messages.failed));
    } finally {
      isClearing = false;
    }
    await refreshAllProfiles();
  }

  function clearProfiles(): Promise<void> {
    return emptyLocalProfiles('Clear all saved extraction profiles?', clearExtractionProfiles, {
      done: 'Cleared all saved extraction profiles.',
      failed: 'Failed to clear extraction profiles.',
    });
  }

  function resetProfiles(): Promise<void> {
    return emptyLocalProfiles(
      'Reset local extraction profiles? The unreadable data will be erased and cannot be recovered.',
      resetExtractionProfiles,
      {
        done: 'Reset local extraction profiles.',
        failed: 'Failed to reset extraction profiles.',
      },
    );
  }

  // URL modification (substitution)

  function applyToSelected(
    selectedUrls: string[],
    links: string[],
    images: string[],
    linkCounts: Record<string, number>,
    imageCounts: Record<string, number>,
  ): ApplyResult {
    if (!hasActiveRules()) {
      toastStore.info('Add an active substitution rule before applying.');
      return {
        links,
        images,
        linkCounts,
        imageCounts,
        newSelection: new SvelteSet(selectedUrls),
        modifiedCount: 0,
      };
    }
    if (!selectedUrls.length) {
      toastStore.warning('No items selected. Please select URLs/images to apply substitutions.');
      return {
        links,
        images,
        linkCounts,
        imageCounts,
        newSelection: new SvelteSet(selectedUrls),
        modifiedCount: 0,
      };
    }

    const result = applySubstitutions(selectedUrls, links, images, linkCounts, imageCounts);

    if (result.modifiedCount === 0) {
      toastStore.info('No URLs were modified by the substitution rules');
      return result;
    }

    toastStore.success(
      `Applied substitutions to ${result.modifiedCount} URL${result.modifiedCount === 1 ? '' : 's'}`,
    );

    return result;
  }

  function applyToAll(
    links: string[],
    images: string[],
    linkCounts: Record<string, number>,
    imageCounts: Record<string, number>,
    options: ApplySubstitutionOptions = {},
  ): ApplyResult {
    const allUrls = Array.from(new SvelteSet([...links, ...images]));
    if (!hasActiveRules() || !allUrls.length) {
      return {
        links,
        images,
        linkCounts,
        imageCounts,
        newSelection: new SvelteSet<string>(),
        modifiedCount: 0,
      };
    }

    const result = applySubstitutions(allUrls, links, images, linkCounts, imageCounts);

    if (options.notify && result.modifiedCount > 0) {
      toastStore.success(
        `Applied substitutions to ${result.modifiedCount} URL${result.modifiedCount === 1 ? '' : 's'}`,
      );
    }

    return result;
  }

  function applySubstitutions(
    urls: string[],
    links: string[],
    images: string[],
    linkCounts: Record<string, number>,
    imageCounts: Record<string, number>,
  ): ApplyResult {
    const nextSelected = new SvelteSet(urls);
    const pendingModifications = new SvelteMap<string, SubResult>();
    const pendingModifiedUrls = new SvelteSet<string>();

    let linksChanged = false;
    let imagesChanged = false;
    let linkCountsChanged = false;
    let imageCountsChanged = false;

    const nextLinks = [...links];
    const nextImages = [...images];
    const nextLinkCounts = { ...linkCounts };
    const nextImageCounts = { ...imageCounts };

    for (const url of urls) {
      const result = applySubRules(url, rules);
      if (!result.modified) continue;

      const existingMod = urlModifications.get(url);
      if (existingMod) {
        result.initialUrl = existingMod.initialUrl;
        updateModificationTracking(url, null);
      }

      const revertedToInitial = existingMod && result.modifiedUrl === existingMod.initialUrl;

      const imageIndex = images.indexOf(url);
      if (imageIndex !== -1) {
        nextImages[imageIndex] = result.modifiedUrl;
        imagesChanged = true;
        if (nextImageCounts[url]) {
          nextImageCounts[result.modifiedUrl] = nextImageCounts[url];
          delete nextImageCounts[url];
          imageCountsChanged = true;
        }
      }

      const linkIndex = links.indexOf(url);
      if (linkIndex !== -1) {
        nextLinks[linkIndex] = result.modifiedUrl;
        linksChanged = true;
        if (nextLinkCounts[url]) {
          nextLinkCounts[result.modifiedUrl] = nextLinkCounts[url];
          delete nextLinkCounts[url];
          linkCountsChanged = true;
        }
      }

      nextSelected.delete(url);
      nextSelected.add(result.modifiedUrl);

      if (!revertedToInitial) {
        pendingModifications.set(result.modifiedUrl, result);
        pendingModifiedUrls.add(result.modifiedUrl);
      } else {
        updateModificationTracking(result.modifiedUrl, null);
      }
    }

    if (linksChanged) links = nextLinks;
    if (imagesChanged) images = nextImages;
    if (linkCountsChanged) linkCounts = nextLinkCounts;
    if (imageCountsChanged) imageCounts = nextImageCounts;

    if (!pendingModifications.size) {
      return {
        links,
        images,
        linkCounts,
        imageCounts,
        newSelection: nextSelected,
        modifiedCount: 0,
      };
    }

    for (const [key, value] of pendingModifications) {
      updateModificationTracking(key, value);
    }

    const modifiedCount = pendingModifiedUrls.size;

    return { links, images, linkCounts, imageCounts, newSelection: nextSelected, modifiedCount };
  }

  function resetModifications(
    links: string[],
    images: string[],
    linkCounts: Record<string, number>,
    imageCounts: Record<string, number>,
  ): ResetResult | null {
    if (modifiedUrls.size === 0) {
      toastStore.info('No modifications to reset');
      return null;
    }

    const nextSelected = new SvelteSet<string>();
    let linksChanged = false;
    let imagesChanged = false;
    let linkCountsChanged = false;
    let imageCountsChanged = false;

    const nextLinks = [...links];
    const nextImages = [...images];
    const nextLinkCounts = { ...linkCounts };
    const nextImageCounts = { ...imageCounts };

    for (const [currentMod, result] of urlModifications) {
      const imageIndex = images.indexOf(currentMod);
      if (imageIndex !== -1) {
        nextImages[imageIndex] = result.initialUrl;
        imagesChanged = true;
        if (nextImageCounts[currentMod]) {
          nextImageCounts[result.initialUrl] = nextImageCounts[currentMod];
          delete nextImageCounts[currentMod];
          imageCountsChanged = true;
        }
      }

      const linkIndex = links.indexOf(currentMod);
      if (linkIndex !== -1) {
        nextLinks[linkIndex] = result.initialUrl;
        linksChanged = true;
        if (nextLinkCounts[currentMod]) {
          nextLinkCounts[result.initialUrl] = nextLinkCounts[currentMod];
          delete nextLinkCounts[currentMod];
          linkCountsChanged = true;
        }
      }

      nextSelected.add(result.initialUrl);
    }

    if (linksChanged) links = nextLinks;
    if (imagesChanged) images = nextImages;
    if (linkCountsChanged) linkCounts = nextLinkCounts;
    if (imageCountsChanged) imageCounts = nextImageCounts;

    urlModifications.clear();
    modifiedUrls.clear();
    toastStore.info('All modifications reset');

    return { links, images, linkCounts, imageCounts, newSelection: nextSelected };
  }

  function clearModifications() {
    urlModifications.clear();
    modifiedUrls.clear();
  }

  // Gallery defaults

  async function loadGalleryDefaultsFromStorage(): Promise<void> {
    try {
      galleryDefaults = await loadGalleryDefaults();
    } catch {
      galleryDefaults = { ...DEFAULT_GALLERY_CONFIG };
    }
  }

  async function saveGalleryDefaultsToStorage(config: GalleryDisplayConfig): Promise<void> {
    try {
      await saveGalleryDefaults(config);
      galleryDefaults = config;
      toastStore.success('Gallery defaults saved.');
    } catch (error) {
      console.error('Failed to save gallery defaults', error);
      toastStore.error('Failed to save gallery defaults.');
    }
  }

  // ---- Remote backup ----

  async function fetchBackupMeta(showToast = false): Promise<void> {
    if (backupLoading) return;
    backupLoading = true;
    backupStatusMessage = '';
    try {
      await refreshFieldSupportWarning();
      const res = await fetchExtractionBackup();
      if (res.success && res.data) {
        setRemoteMeta(res.data);
        if (showToast && res.message) toastStore.info(res.message);
      } else {
        setRemoteMeta(null);
        if (showToast) toastStore.error(res.error ?? 'Failed to load extraction backup');
      }
    } catch (error) {
      console.error('Failed to fetch extraction backup metadata', error);
      setRemoteMeta(null);
      if (showToast) toastStore.error('Failed to reach gdluxx for extraction backup status.');
    } finally {
      backupLoading = false;
    }
  }

  async function confirmEmptyBackup(): Promise<boolean> {
    const remote = await fetchExtractionBackup();
    if (!remote.success || !remote.data) {
      toastStore.error(remote.error ?? 'Failed to check the existing backup on gdluxx.');
      return false;
    }
    const { hasBackup, profileCount } = remote.data;
    if (!hasBackup || profileCount === 0) return true;
    return confirm(
      `You have no saved extraction profiles here, but the backup on gdluxx has ${plural(profileCount, 'profile')}. Replace it with an empty backup?`,
    );
  }

  async function backupToRemote(): Promise<void> {
    if (backupLoading) {
      toastStore.warning('Remote operation already in progress');
      return;
    }
    backupLoading = true;
    backupStatusMessage = '';
    try {
      await refreshFieldSupportWarning();
      const bundle = await exportExtractionProfiles();
      if (Object.keys(bundle.profiles).length === 0 && !(await confirmEmptyBackup())) return;
      const res = await saveExtractionBackup(bundle);
      if (res.success && res.data) {
        setRemoteMeta(res.data);
        toastStore.success(res.message ?? 'Backed up extraction profiles to gdluxx.');
        noteStrippedFields(res.strippedFields);
        noteSkippedProfiles(res.data.skipped);
      } else {
        toastStore.error(res.error ?? 'Failed to backup extraction profiles to gdluxx.');
      }
    } catch (error) {
      console.error('Failed to backup extraction profiles to gdluxx', error);
      toastStore.error(userMessage(error, 'Failed to backup extraction profiles to gdluxx.'));
    } finally {
      backupLoading = false;
    }
  }

  async function restoreFromRemote(): Promise<void> {
    if (backupLoading) {
      toastStore.warning('Remote operation already in progress');
      return;
    }
    backupLoading = true;
    backupStatusMessage = '';
    try {
      await refreshFieldSupportWarning();
      const res = await fetchExtractionBackup();
      if (!res.success || !res.data) {
        toastStore.error(res.error ?? 'Failed to load extraction backup.');
        return;
      }
      setRemoteMeta(res.data);
      if (!res.data.hasBackup) {
        toastStore.info('No remote extraction backup found for this API key.');
        return;
      }
      const plan = await planExtractionImport(res.data.bundle, { newerWins: true });
      if (plan.toAdd.length + plan.toOverwrite.length === 0) {
        const skipped = plan.skippedOlder + plan.skippedInvalid + plan.skippedDuplicate;
        toastStore.info(
          `Local profiles already up to date (${skipped} remote profile${skipped === 1 ? '' : 's'} skipped).`,
        );
        return;
      }
      // The confirmation dialog takes over from here; loading state resumes on confirm.
      pendingRestore = { plan };
    } catch (error) {
      console.error('Failed to restore extraction profiles from gdluxx', error);
      toastStore.error(userMessage(error, 'Failed to restore extraction profiles from gdluxx.'));
    } finally {
      backupLoading = false;
    }
  }

  async function confirmRestoreFromRemote(): Promise<void> {
    if (!pendingRestore || backupLoading) return;
    const { plan } = pendingRestore;
    backupLoading = true;
    try {
      const applied = await applyExtractionImportPlan(plan);
      const skipped = applied.skippedOlder + applied.skippedInvalid + applied.skippedDuplicate;
      const mergedNote =
        applied.mergedFields > 0
          ? `, ${applied.mergedFields} local field value${applied.mergedFields === 1 ? '' : 's'} kept`
          : '';
      toastStore.success(
        `Restored from gdluxx: ${applied.added} added, ${applied.overwritten} updated, ${skipped} skipped${mergedNote}.`,
      );
      await refreshHostProfiles(currentUrl);
      await loadAllProfilesInternal();
    } catch (error) {
      console.error('Failed to restore extraction profiles from gdluxx', error);
      toastStore.error(userMessage(error, 'Failed to restore extraction profiles from gdluxx.'));
    } finally {
      pendingRestore = null;
      backupLoading = false;
    }
  }

  function cancelRestoreFromRemote(): void {
    pendingRestore = null;
  }

  async function deleteRemoteBackup(): Promise<void> {
    if (backupLoading) {
      toastStore.warning('Remote operation already in progress');
      return;
    }
    if (!confirm('Remove the remote extraction profile backup from gdluxx?')) return;
    backupLoading = true;
    backupStatusMessage = '';
    try {
      const res = await deleteExtractionBackup();
      if (res.success && res.data) {
        if (res.data.deleted) {
          setRemoteMeta(null);
          toastStore.success('Removed remote extraction backup.');
        } else {
          toastStore.info('No remote extraction backup to delete.');
        }
      } else {
        toastStore.error(res.error ?? 'Failed to delete remote extraction backup.');
      }
    } catch (error) {
      console.error('Failed to delete remote extraction profile backup', error);
      toastStore.error('Failed to delete remote extraction backup.');
    } finally {
      backupLoading = false;
    }
  }

  // Lifecycle

  async function refreshHostProfiles(url: string): Promise<void> {
    if (!url) {
      hostProfiles = [];
      return;
    }
    try {
      const host = new URL(url).hostname;
      hostProfiles = await getProfilesForHost(host);
    } catch {
      hostProfiles = [];
    }
  }

  async function loadAllProfilesInternal(): Promise<void> {
    try {
      const list = await loadExtractionProfiles();
      const sorted = [...list].sort((a, b) => {
        if (a.host !== b.host) return a.host.localeCompare(b.host);
        if (a.scope !== b.scope) return a.scope.localeCompare(b.scope);
        const aKey = a.path ?? a.origin ?? '';
        const bKey = b.path ?? b.origin ?? '';
        return aKey.localeCompare(bKey);
      });
      allProfiles = sorted;
      const drafts: Record<string, string> = {};
      for (const profile of sorted) {
        drafts[profile.id] = profile.name ?? '';
      }
      profileNameDrafts = drafts;
      storageWarning = null;
      storageResettable = false;
    } catch (error) {
      console.error('Failed to load extraction profiles', error);
      allProfiles = [];
      profileNameDrafts = {};
      const status = await getExtractionStorageStatus();
      storageWarning = status.error ?? null;
      storageResettable = status.resettable;
    }
  }

  function currentDraft(): ActiveExtractionConfig {
    return { extraction, rules, applyToPreview, directorySource, accumulate };
  }

  // Remembers what was loaded so the draft effect doesn't save it straight back
  function adoptDraft(draft: ActiveExtractionConfig): void {
    extraction = draft.extraction;
    rules = draft.rules.slice().sort((a, b) => a.order - b.order);
    applyToPreview = draft.applyToPreview;
    directorySource = draft.directorySource;
    accumulate = draft.accumulate === true;
    lastPersistedJson = JSON.stringify(currentDraft());
  }

  async function loadDraftForHost(host: string): Promise<void> {
    const draft = await loadDraftConfig(host);
    adoptDraft(
      draft ?? {
        extraction: { ...DEFAULT_EXTRACTION_CONFIG },
        rules: [createSubRule('', '', 'g', 0)],
        applyToPreview: false,
      },
    );
  }

  async function autoApplyMatchingProfile(): Promise<void> {
    if (!initialized || !currentUrl) return;
    if (activeProfileId && !ignoredProfileIds.has(activeProfileId)) return;

    try {
      const match = await getProfileForUrl(currentUrl);
      if (match && !ignoredProfileIds.has(match.id)) {
        extraction = match.profile.extraction;
        rules = match.profile.rules.slice().sort((a, b) => a.order - b.order);
        applyToPreview = match.profile.applyToPreview;
        directorySource = match.profile.directorySource;
        accumulate = match.profile.accumulate === true;
        activeProfileId = match.id;
        activeProfile = match.profile;
        scope = match.profile.scope;
        statusMessage = buildProfileMessage(match.profile);
        autoAppliedProfile = true;
      }
    } catch (error) {
      console.error('Failed to auto-apply extraction profile', error);
    }
  }

  let initChain: Promise<void> = Promise.resolve();

  function initialize(url: string): Promise<void> {
    const run = initChain.then(() => initializeInternal(url));
    initChain = run.catch(() => {
      // Swallow here only to keep the chain alive, callers still observe
      // the rejection via the returned `run` promise
    });
    return run;
  }

  async function initializeInternal(url: string): Promise<void> {
    const urlChanged = currentUrl !== url;
    if (initialized && !urlChanged) return;

    currentUrl = url;

    if (urlChanged) {
      // Reset profile-match state so autoApplyMatchingProfile's
      // already applied guard doesn't block auto-apply for the new host
      activeProfileId = null;
      activeProfile = null;
      statusMessage = null;
      autoAppliedProfile = false;
    }

    // Load, or reset to defaults, the draft for this host. Runs on first
    // init and on every host change - precedence is unchanged: the draft
    // loads first, then a matching profile auto apply overwrites in memory
    configLoaded = false;
    const resolved = resolveScopeParts(url);
    const nextHost = resolved?.host ?? '';
    await loadDraftForHost(nextHost);
    draftHost = nextHost;
    configLoaded = true;

    if (!initialized) {
      // Load preferred scope
      try {
        const pref = await getPreferredScope();
        if (pref) scope = pref;
      } catch {
        // keep default
      }

      // Load ignored IDs
      const ignored = readIgnoredExtractionProfileIds();
      setIgnored(ignored);

      // Load gallery defaults
      await loadGalleryDefaultsFromStorage();

      initialized = true;
    }

    await refreshHostProfiles(url);
    await loadAllProfilesInternal();
    await autoApplyMatchingProfile();
  }

  async function refreshAllProfiles(): Promise<void> {
    await refreshHostProfiles(currentUrl);
    await loadAllProfilesInternal();
  }

  // Draft persistence effect

  $effect(() => {
    if (!configLoaded || !draftHost) return;
    const config = $state.snapshot(currentDraft()) as ActiveExtractionConfig;
    const json = JSON.stringify(config);
    if (json === lastPersistedJson) return;
    const host = draftHost;
    const revision = nextRevision();
    lastPersistedJson = json;
    lastRevision = revision;
    persistDraftConfig(host, config)
      .catch((error) => {
        console.error('Failed to persist extraction draft', error);
      })
      .then(() => publishExtractionConfigChange({ sourceId: syncId, host, revision, config }));
  });

  $effect(() => {
    autoApplyMatchingProfile();
  });

  $effect(() => {
    const unsubscribe = subscribeExtractionConfigChange(({ sourceId, host, revision, config }) => {
      if (sourceId === syncId || host !== draftHost || revision <= lastRevision) return;
      lastRevision = revision;
      adoptDraft(structuredClone(config));
    });
    return unsubscribe;
  });

  return {
    // Config state
    get extraction() {
      return extraction;
    },
    get rules() {
      return rules;
    },
    set rules(value: SubRule[]) {
      rules = value;
    },
    get applyToPreview() {
      return applyToPreview;
    },
    get scope() {
      return scope;
    },
    get directorySource() {
      return directorySource;
    },
    get accumulate() {
      return accumulate;
    },

    // Profile state
    get activeProfileId() {
      return activeProfileId;
    },
    get activeProfile() {
      return activeProfile;
    },
    get autoAppliedProfile() {
      return autoAppliedProfile;
    },
    get ignoredProfileIds() {
      return ignoredProfileIds;
    },
    get hostProfiles() {
      return hostProfiles;
    },
    get allProfiles() {
      return allProfiles;
    },

    // URL modification tracking
    get urlModifications() {
      return urlModifications;
    },
    get modifiedUrls() {
      return modifiedUrls;
    },

    // Remote backup
    get remoteBackupMeta() {
      return remoteBackupMeta;
    },
    get backupLoading() {
      return backupLoading;
    },
    get pendingRestore() {
      return pendingRestore;
    },
    get fieldSupportWarning() {
      return fieldSupportWarning;
    },
    get backupStatusMessage() {
      return backupStatusMessage;
    },

    // UI state
    get profileSearch() {
      return profileSearch;
    },
    get profileNameDrafts() {
      return profileNameDrafts;
    },
    get statusMessage() {
      return statusMessage;
    },
    get storageWarning() {
      return storageWarning;
    },
    get storageResettable() {
      return storageResettable;
    },
    get importText() {
      return importText;
    },
    get importError() {
      return importError;
    },
    get isImporting() {
      return isImporting;
    },
    get isClearing() {
      return isClearing;
    },
    get isExporting() {
      return isExporting;
    },
    get isSaving() {
      return isSaving;
    },

    // Gallery
    get galleryDefaults() {
      return galleryDefaults;
    },

    // Lifecycle state
    get initialized() {
      return initialized;
    },
    get configLoaded() {
      return configLoaded;
    },

    // Derived
    get hasActiveFilters() {
      return hasActiveFilters();
    },
    get hasActiveRules() {
      return hasActiveRules();
    },
    get hasDirectorySource() {
      return hasDirectorySource();
    },
    get activeProfileDiffers() {
      return activeProfileDiffers();
    },
    get filteredProfiles() {
      return filteredProfiles();
    },

    // Config setters
    setExtractionMode,
    setStartSelector,
    setEndSelector,
    setContainerSource,
    setImageSource,
    setScope,
    setApplyToPreview,
    setDirectorySource,
    setAccumulate,

    // Rule management
    addRule,
    updateRule,
    deleteRule,
    reorderRules,

    // Profile CRUD
    saveProfile,
    deleteProfile,
    deleteProfileById,
    applyProfile,
    renameProfile,
    ignoreProfile,

    // URL modification
    applyToSelected,
    applyToAll,
    resetModifications,
    clearModifications,

    // Import/export
    exportProfiles,
    importProfiles,
    clearProfiles,
    resetProfiles,

    // Gallery defaults
    saveGalleryDefaults: saveGalleryDefaultsToStorage,
    clearDraftConfig: () => clearDraftConfig(draftHost),

    // Remote backup
    fetchBackupMeta,
    backupToRemote,
    restoreFromRemote,
    confirmRestoreFromRemote,
    cancelRestoreFromRemote,
    deleteRemoteBackup,

    // UI helpers
    setProfileSearch,
    setImportText,
    updateNameDraft,

    // Initialization
    initialize,
    refreshHostProfiles,
    refreshAllProfiles,
  };
}

export type ExtractionProfileStore = ReturnType<typeof createExtractionProfileStore>;
