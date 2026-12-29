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
  import { onMount } from 'svelte';
  import browser from 'webextension-polyfill';
  import { Button, Info } from '#components/ui';
  import { openConnectionSettings } from '#utils/messaging';
  import { toastStore } from '#stores/toast';
  import {
    EXTENSION_KNOWN_PROTOCOL_VERSION,
    getServerCompat,
    SERVER_COMPAT_STORAGE_KEY,
    type ServerCompat,
  } from '#src/shared/serverCompat';

  const { isConfigured }: { isConfigured: boolean } = $props();
  let serverCompat = $state<ServerCompat | null>(null);

  const showProtocolUpdateBanner = $derived(
    typeof serverCompat?.protocolVersion === 'number' &&
      serverCompat.protocolVersion > EXTENSION_KNOWN_PROTOCOL_VERSION,
  );

  async function refreshServerCompat(): Promise<void> {
    try {
      serverCompat = await getServerCompat();
    } catch (error) {
      console.error('Failed to load server compatibility record', error);
    }
  }

  async function handleOpenSettings(): Promise<void> {
    const res = await openConnectionSettings();
    if (!res.success) toastStore.error(res.error ?? 'Failed to open the connection settings.');
  }

  onMount(() => {
    void refreshServerCompat();

    const handleStorageChange: Parameters<typeof browser.storage.onChanged.addListener>[0] = (
      changes,
      area,
    ) => {
      if (area !== 'local') return;
      if (SERVER_COMPAT_STORAGE_KEY in changes) {
        void refreshServerCompat();
      }
    };

    browser.storage.onChanged.addListener(handleStorageChange);

    return () => {
      browser.storage.onChanged.removeListener(handleStorageChange);
    };
  });
</script>

<div class="mx-2 my-4 max-w-[640px]">
  {#if showProtocolUpdateBanner}
    <Info
      variant="warning"
      soft
      class="mb-4"
    >
      The gdluxx server is running a newer protocol (v{serverCompat?.protocolVersion}) than this
      extension supports (v{EXTENSION_KNOWN_PROTOCOL_VERSION}). Update the gdluxx browser extension
      to get the latest features.
    </Info>
  {/if}
  <div class="card bg-base-200 mb-4 shadow-xl">
    <div class="card-body">
      <div class="card-title">gdluxx Connection</div>
      <p class="text-base-content/70 text-sm">
        {isConfigured
          ? 'You already have a URL and API key saved.'
          : 'Add your gdluxx server URL and API key to start sending to gdluxx.'}
        They're edited on the extension's own page so websites can't read them.
      </p>
      <div class="card-actions justify-end">
        <Button
          variant="primary"
          onclick={handleOpenSettings}
        >
          {isConfigured ? 'Change connection' : 'Set up connection'}
        </Button>
      </div>
    </div>
  </div>
</div>
