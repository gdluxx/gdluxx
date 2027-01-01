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
  import { Modal, Button, FileDropzone, Info } from '$lib/components/ui';
  import { toastStore } from '$lib/stores/toast';
  import { describeImportFailure } from './extension-profiles-import';

  interface Props {
    apiKeyId: string;
    apiKeyName: string;
    onClose: () => void;
    onImported: () => void;
  }

  const { apiKeyId, apiKeyName, onClose, onImported }: Props = $props();

  let pastedJson = $state('');
  let errorMessage = $state('');
  let submitting = $state(false);
  let loadedFileName = $state('');
  let selectedFile = $state<File | null>(null);

  function handleFileSelect(file: File): void {
    file
      .text()
      .then((text) => {
        pastedJson = text;
        loadedFileName = file.name;
        errorMessage = '';
      })
      .catch(() => {
        errorMessage = 'Could not read the selected file.';
      });
  }

  function clearLoadedFile(): void {
    pastedJson = '';
    loadedFileName = '';
    selectedFile = null;
  }

  function handleTextareaInput(): void {
    loadedFileName = '';
    selectedFile = null;
  }

  async function handleSubmit(): Promise<void> {
    errorMessage = '';

    let parsed: unknown;
    try {
      parsed = JSON.parse(pastedJson);
    } catch {
      errorMessage = 'Not valid JSON.';
      return;
    }

    submitting = true;
    try {
      const response = await fetch(
        `/api/settings/extension-profiles/${encodeURIComponent(apiKeyId)}/import`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed),
        },
      );

      const payload = await response.json().catch(() => null);

      if (!response.ok || !payload?.success) {
        errorMessage = describeImportFailure(response.status, payload);
        return;
      }

      const { selectors, subs, extraction } = payload.data as {
        selectors: { added: number; updated: number; total: number };
        subs: { added: number; updated: number; total: number };
        extraction: { added: number; updated: number; total: number };
      };

      const parts = [
        `${selectors.added + selectors.updated} selector profile(s) (${selectors.added} new, ${selectors.updated} updated)`,
        `${subs.added + subs.updated} substitution profile(s) (${subs.added} new, ${subs.updated} updated)`,
        `${extraction.added + extraction.updated} extraction profile(s) (${extraction.added} new, ${extraction.updated} updated)`,
      ];
      toastStore.success('Import complete', `Imported ${parts.join(', ')}.`);
      onImported();
    } catch {
      errorMessage = 'Import failed. Check that gdluxx is still running and try again.';
    } finally {
      submitting = false;
    }
  }
</script>

<Modal
  show={true}
  size="lg"
  {onClose}
>
  {#snippet header()}
    <div class="border-b-strong px-6 py-4 pr-14">
      <h2 class="text-xl font-semibold text-accent-foreground">Import profiles</h2>
      <p class="mt-1 text-sm text-muted-foreground">
        Importing into key: <span class="font-medium text-foreground">{apiKeyName}</span>. Existing
        profiles with the same id will be overwritten; others are preserved.
      </p>
    </div>
  {/snippet}

  <div class="p-6">
    <div class="space-y-4">
      <div>
        <span class="mb-1 block text-sm font-medium text-muted-foreground"> Choose a file </span>
        <FileDropzone
          bind:selectedFile
          accept="application/json,.json"
          prompt="Click to upload or drag and drop an export"
          ariaLabel="Select an exported profiles JSON file"
          onSelect={handleFileSelect}
        />
        {#if loadedFileName}
          <p class="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
            <span>Loaded {loadedFileName} — editing below replaces its contents.</span>
            <Button
              variant="default"
              size="sm"
              onclick={clearLoadedFile}
            >
              Clear
            </Button>
          </p>
        {/if}
      </div>

      <div>
        <label
          class="mb-1 block text-sm font-medium text-muted-foreground"
          for="import-textarea"
        >
          Or paste JSON
        </label>
        <textarea
          id="import-textarea"
          bind:value={pastedJson}
          rows={14}
          class="form-textarea font-mono text-xs"
          placeholder="Paste exported JSON here…"
          spellcheck="false"
          oninput={handleTextareaInput}></textarea>
      </div>

      {#if errorMessage}
        <Info variant="error">
          <p class="text-sm whitespace-pre-wrap">{errorMessage}</p>
        </Info>
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <div class="flex items-center justify-end gap-3 border-t-strong px-6 py-4">
      <Button
        variant="default"
        onclick={onClose}
        disabled={submitting}
      >
        Cancel
      </Button>
      <Button
        variant="primary"
        onclick={handleSubmit}
        disabled={submitting || !pastedJson.trim()}
      >
        {submitting ? 'Importing…' : 'Import'}
      </Button>
    </div>
  {/snippet}
</Modal>
