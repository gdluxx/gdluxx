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
  import { onMount, untrack } from 'svelte';
  import { themeStore } from '$lib/themes/themeStore';
  import { deserialize } from '$app/forms';
  import { resolve } from '$app/paths';
  import type { ActionResult } from '@sveltejs/kit';
  import { ConfigEditor, Icon } from '$lib/components';
  import { Info, PageLayout } from '$lib/components/ui';
  import { isConfigSaveSuccess, isFormFailure } from '$lib/types/form-results';
  import { clientLogger as logger } from '$lib/client/logger';

  const { data } = $props();

  let theme = $state<'light' | 'dark'>('light');
  // The editor grabs its starting text on mount, before the effect below runs
  let jsonContent = $state(untrack(() => (data.success ? data.content : '{}')));
  let lastSavedISO = $state<string | undefined>(
    untrack(() => (data.success ? data.mtimeISO : undefined)),
  );
  let saveError = $state<string | null>(null);

  // React to data changes from invalidation
  const loadMessage = $derived(data.message ?? '');
  const loadError = $derived(data.success ? '' : (data.error ?? 'Failed to load configuration'));

  // Update jsonContent and lastSavedISO when changes
  $effect(() => {
    jsonContent = data.success ? data.content : '{}';
    lastSavedISO = data.success ? data.mtimeISO : undefined;
  });

  async function saveJsonFile(content: string) {
    saveError = null;

    try {
      const response = await fetch(resolve('/config'), {
        method: 'POST',
        headers: { accept: 'application/json', 'x-sveltekit-action': 'true' },
        // FormData would switch every line ending to the Windows kind
        body: new URLSearchParams({ content }),
      });
      const result: ActionResult = deserialize(await response.text());

      if (result.type === 'failure' && isFormFailure(result.data)) {
        throw new Error(result.data.error ?? 'Failed to save configuration');
      }
      if (result.type !== 'success' || !isConfigSaveSuccess(result.data)) {
        throw new Error('Failed to save configuration');
      }

      lastSavedISO = new Date().toISOString();
      return {
        message: result.data.message ?? 'Saved successfully!',
        content: result.data.content,
      };
    } catch (error) {
      saveError = error instanceof Error ? error.message : 'Failed to save configuration';
      throw error;
    }
  }

  onMount(() => {
    return themeStore.isDark.subscribe((dark) => {
      theme = dark ? 'dark' : 'light';
    });
  });

  function handleUploadSuccess(file: File) {
    logger.info('Config uploaded successfully', { filename: file.name });
  }

  function handleReloadSuccess(content: string) {
    logger.info('Config reloaded successfully');
    // Update page to the reloaded content
    jsonContent = content;
  }

  function handleReloadError(error: Error) {
    logger.error('Config reload failed:', error);
  }

  function handleRestoreSuccess(content: string) {
    logger.info('Default configuration restored successfully');
    // Update page to the restored content
    jsonContent = content;
  }

  function handleRestoreError(error: Error) {
    logger.error('Restore defaults failed:', error);
  }

  function handleLastSavedChange(newLastSaved: string | undefined) {
    lastSavedISO = newLastSaved;
  }
</script>

<PageLayout title="Configuration">
  {#snippet icon()}
    <Icon
      iconName="json"
      size={32}
    />
  {/snippet}

  {#if loadError}
    <Info
      variant="warning"
      size="lg"
    >
      {loadError}
    </Info>
  {:else}
    {#if loadMessage}
      <Info
        variant="warning"
        size="lg"
        class="my-8"
      >
        {loadMessage}
      </Info>
    {/if}

    {#if saveError}
      <Info
        variant="warning"
        title="Error"
        dismissible
        onDismiss={() => (saveError = null)}
        class="my-8"
      >
        {saveError}
      </Info>
    {/if}

    <ConfigEditor
      bind:value={jsonContent}
      {theme}
      onSave={saveJsonFile}
      height="75vh"
      enableUpload
      enableReload
      enableSourceBadge
      enableRestoreDefaults
      source={data.success ? data.source : 'example'}
      {lastSavedISO}
      onUploadSuccess={handleUploadSuccess}
      onReloadSuccess={handleReloadSuccess}
      onReloadError={handleReloadError}
      onRestoreSuccess={handleRestoreSuccess}
      onRestoreError={handleRestoreError}
      onLastSavedChange={handleLastSavedChange}
    />
  {/if}
</PageLayout>
