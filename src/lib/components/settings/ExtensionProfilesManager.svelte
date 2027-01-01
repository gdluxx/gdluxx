<!--
  - Copyright (C) 2025 jsouthgb
  -
  - This file is part of gdluxx.
  -
  - gdluxx is free software; you can redistribute it and/or modify
  - it under the terms of the GNU General Public License version 2 (GPL-2.0),
  - as published by the Free Software Foundation.
  -->

<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { Button, ConfirmModal, Info } from '$lib/components/ui';
  import ExtensionProfilesImportModal from './ExtensionProfilesImportModal.svelte';
  import ExtractionProfileEditor from './ExtractionProfileEditor.svelte';
  import LegacyBackupsPanel from './LegacyBackupsPanel.svelte';
  import type {
    ExtractionBackupView,
    ExtractionProfile,
    ExtensionProfilesPageData,
    SelectorProfile,
    SubProfile,
  } from '$lib/extensionProfiles/types';
  import { toastStore } from '$lib/stores/toast';

  interface InitialData extends Partial<ExtensionProfilesPageData> {
    success: boolean;
    error?: string;
  }

  const { initialData }: { initialData: InitialData } = $props();

  const apiKeys = $derived(initialData.apiKeys ?? []);
  const selectorBackups = $derived(initialData.selectorBackups ?? {});
  const subBackups = $derived(initialData.subBackups ?? {});
  const extractionBackups = $derived(initialData.extractionBackups ?? {});

  let selectedKeyId = $state<string | null>(null);
  let exportBusy = $state(false);
  let importOpen = $state(false);
  let extractionDeleteBusy = $state(false);
  let extractionDeleteOpen = $state(false);
  let extractionEditorOpen = $state(false);
  let extractionEditorProfile = $state<ExtractionProfile | null>(null);
  let extractionProfileDeleteId = $state<string | null>(null);
  let extractionProfileDeleteBusy = $state(false);

  $effect(() => {
    if (apiKeys.length === 0) {
      selectedKeyId = null;
      return;
    }
    if (!selectedKeyId || !apiKeys.some((k) => k.id === selectedKeyId)) {
      selectedKeyId = apiKeys[0].id;
    }
  });

  const selectedKeyName = $derived(
    apiKeys.find((k) => k.id === selectedKeyId)?.name ?? 'Unnamed Key',
  );
  const selectedSelectorView = $derived(selectedKeyId ? selectorBackups[selectedKeyId] : undefined);
  const selectedSubView = $derived(selectedKeyId ? subBackups[selectedKeyId] : undefined);
  const selectedExtractionView = $derived<ExtractionBackupView | undefined>(
    selectedKeyId
      ? (extractionBackups[selectedKeyId] as ExtractionBackupView | undefined)
      : undefined,
  );

  const selectorProfiles = $derived<SelectorProfile[]>(
    selectedSelectorView ? Object.values(selectedSelectorView.bundle.profiles) : [],
  );
  const subProfiles = $derived<SubProfile[]>(
    selectedSubView ? Object.values(selectedSubView.bundle.profiles) : [],
  );
  const extractionProfiles = $derived<ExtractionProfile[]>(
    selectedExtractionView ? Object.values(selectedExtractionView.bundle.profiles) : [],
  );
  const hasLegacyData = $derived(selectorProfiles.length > 0 || subProfiles.length > 0);

  async function handleExport(): Promise<void> {
    if (!selectedKeyId) {
      return;
    }
    exportBusy = true;
    try {
      const response = await fetch(
        `/api/settings/extension-profiles/${encodeURIComponent(selectedKeyId)}/export`,
      );
      if (!response.ok) {
        const err = await response.json().catch(() => null);
        toastStore.error('Export failed', err?.error ?? `Server error: ${response.status}`);
        return;
      }
      const blob = await response.blob();
      const cd = response.headers.get('Content-Disposition') ?? '';
      const match = cd.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `gdluxx-profiles-server-${Date.now()}.json`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      toastStore.success('Export complete');
    } catch (err) {
      toastStore.error('Export failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      exportBusy = false;
    }
  }

  function pluralize(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
  }

  function formatTimestamp(value: number | null | undefined): string {
    if (!value) {
      return '—';
    }
    return new Date(value).toLocaleString();
  }

  function describeScope(profile: SelectorProfile | SubProfile | ExtractionProfile): string {
    if (profile.scope === 'path') {
      return `Path • ${profile.host}${profile.path ?? ''}`;
    }
    if (profile.scope === 'origin' && profile.origin) {
      return `Origin • ${profile.origin}`;
    }
    return `Host • ${profile.host}`;
  }

  async function confirmDeleteExtractionBackup(): Promise<void> {
    if (!selectedKeyId) {
      return;
    }
    extractionDeleteBusy = true;
    try {
      const response = await fetch(
        `/api/settings/extension-profiles/${encodeURIComponent(selectedKeyId)}/extraction`,
        { method: 'DELETE' },
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        toastStore.error('Delete failed', payload?.error ?? `Server error: ${response.status}`);
        return;
      }
      extractionDeleteOpen = false;
      toastStore.success('Extraction backup deleted');
      await invalidateAll();
    } catch (err) {
      toastStore.error('Delete failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      extractionDeleteBusy = false;
    }
  }

  function openExtractionEditor(profile: ExtractionProfile | null): void {
    extractionEditorProfile = profile;
    extractionEditorOpen = true;
  }

  async function confirmDeleteExtractionProfile(): Promise<void> {
    if (!selectedKeyId || !extractionProfileDeleteId) {
      return;
    }
    extractionProfileDeleteBusy = true;
    try {
      const response = await fetch(
        `/api/settings/extension-profiles/${encodeURIComponent(selectedKeyId)}/extraction/${encodeURIComponent(extractionProfileDeleteId)}`,
        { method: 'DELETE' },
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        toastStore.error('Delete failed', payload?.error ?? `Server error: ${response.status}`);
        return;
      }
      extractionProfileDeleteId = null;
      await invalidateAll();
    } catch (err) {
      toastStore.error('Delete failed', err instanceof Error ? err.message : 'Unknown error');
    } finally {
      extractionProfileDeleteBusy = false;
    }
  }

  function describeExtractionMode(profile: ExtractionProfile): string {
    if (profile.extraction.mode === 'range') {
      return 'Range';
    }
    const via = profile.extraction.container.via;
    if (via === 'body') {
      return 'Targeted · body';
    }
    if (via === 'selector') {
      return 'Targeted · selector';
    }
    return 'Targeted · string markers';
  }
</script>

{#if !initialData.success && initialData.error}
  <Info variant="error">
    <p class="text-sm">{initialData.error}</p>
  </Info>
{:else if apiKeys.length === 0}
  <Info
    variant="info"
    title="No API keys yet."
  >
    <p class="text-sm">
      Create an API key in <a
        class="text-primary hover:underline"
        href={resolve('/settings/apikey')}>API Keys</a
      > to enable extension profile syncing.
    </p>
  </Info>
{:else}
  <div class="space-y-6">
    <div class="content-panel">
      <h2>API Key</h2>
      <label
        class="mb-1 block text-sm font-medium text-muted-foreground"
        for="extension-profiles-api-key"
      >
        Select an API key to view its synced extraction profile backup.
      </label>
      <select
        id="extension-profiles-api-key"
        class="form-select max-w-md"
        bind:value={selectedKeyId}
      >
        {#each apiKeys as key (key.id)}
          <option value={key.id}>{key.name}</option>
        {/each}
      </select>

      <div class="mt-3 flex gap-2">
        <Button
          variant="outline-primary"
          disabled={!selectedKeyId || exportBusy}
          onclick={handleExport}
        >
          {exportBusy ? 'Exporting…' : 'Export profiles'}
        </Button>
        <Button
          variant="outline-primary"
          disabled={!selectedKeyId}
          onclick={() => (importOpen = true)}
        >
          Import profiles
        </Button>
      </div>

      {#if importOpen && selectedKeyId}
        <ExtensionProfilesImportModal
          apiKeyId={selectedKeyId}
          apiKeyName={selectedKeyName}
          onClose={() => (importOpen = false)}
          onImported={async () => {
            await invalidateAll();
            importOpen = false;
          }}
        />
      {/if}
    </div>

    <section class="data-list">
      <header class="data-list-header flex items-center justify-between gap-2">
        <h2 class="!mb-0">Extraction Profiles ({extractionProfiles.length})</h2>
        <div class="flex items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            disabled={!selectedKeyId}
            onclick={() => openExtractionEditor(null)}
          >
            New profile
          </Button>
        </div>
      </header>

      {#if selectedExtractionView?.hasBackup}
        <div
          class="flex items-center justify-between gap-2 px-4 py-2 text-xs text-muted-foreground"
        >
          <span>
            {pluralize(selectedExtractionView.profileCount, 'profile')} · last sync
            {formatTimestamp(selectedExtractionView.updatedAt)}
            {#if selectedExtractionView.syncedBy}
              · by {selectedExtractionView.syncedBy}
            {/if}
          </span>
          <Button
            variant="outline-danger"
            size="sm"
            disabled={extractionDeleteBusy}
            onclick={() => (extractionDeleteOpen = true)}
          >
            Delete backup
          </Button>
        </div>
      {/if}

      {#if extractionProfiles.length === 0}
        <div class="p-4">
          <Info
            variant="info"
            title="No extraction backup for this API key."
          >
            <p class="text-sm">
              Use "Save to gdluxx" in the extension's Extraction Profiles settings to sync your
              profiles, or create one here with "New profile".
            </p>
          </Info>
        </div>
      {:else}
        {#each extractionProfiles as profile (profile.id)}
          <article class="data-list-item">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div class="text-sm font-semibold text-accent-foreground">
                  {profile.name ?? profile.id}
                </div>
                <div class="text-xs text-muted-foreground">
                  {describeScope(profile)} · {describeExtractionMode(profile)}
                  {#if profile.rules.length > 0}
                    · {profile.rules.length}
                    {profile.rules.length === 1 ? 'rule' : 'rules'}
                  {/if}
                </div>
              </div>
              <div class="flex gap-2">
                <Button
                  variant="default"
                  size="sm"
                  onclick={() => openExtractionEditor(profile)}
                >
                  Edit
                </Button>
                <Button
                  variant="outline-danger"
                  size="sm"
                  onclick={() => (extractionProfileDeleteId = profile.id)}
                >
                  Delete
                </Button>
              </div>
            </div>
            <div class="mt-1 text-xs text-muted-foreground">
              Updated: {formatTimestamp(profile.updatedAt)}
              {#if profile.lastUsed}
                · Last used: {formatTimestamp(profile.lastUsed)}
              {/if}
            </div>
          </article>
        {/each}
      {/if}
    </section>

    {#if hasLegacyData}
      <LegacyBackupsPanel
        {selectorProfiles}
        {subProfiles}
        {selectedSelectorView}
        {selectedSubView}
        {selectedKeyId}
      />
    {/if}
  </div>

  {#if selectedKeyId}
    <ExtractionProfileEditor
      show={extractionEditorOpen}
      apiKeyId={selectedKeyId}
      profile={extractionEditorProfile}
      onClose={() => (extractionEditorOpen = false)}
      onSaved={async () => {
        await invalidateAll();
        extractionEditorOpen = false;
      }}
    />
  {/if}

  <ConfirmModal
    show={extractionDeleteOpen}
    title="Delete extraction backup?"
    message={`This removes ${pluralize(extractionProfiles.length, 'extraction profile')} saved for "${selectedKeyName}". They will not be removed from extensions that already restored them.`}
    confirmText="Delete backup"
    confirmVariant="danger"
    confirmLoading={extractionDeleteBusy}
    onCancel={() => (extractionDeleteOpen = false)}
    onConfirm={confirmDeleteExtractionBackup}
  />

  <ConfirmModal
    show={extractionProfileDeleteId !== null}
    title="Delete extraction profile?"
    message="This removes the profile from the gdluxx backup. It will not be removed from extensions that already restored it."
    confirmText={extractionProfileDeleteBusy ? 'Deleting…' : 'Delete'}
    confirmVariant="danger"
    onCancel={() => (extractionProfileDeleteId = null)}
    onConfirm={confirmDeleteExtractionProfile}
  />
{/if}
