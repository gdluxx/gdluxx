<!--
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
-->

<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Info } from '#components/ui';
  import { testConnection } from '#utils/messaging';
  import {
    readConnection,
    resolveConnectionInput,
    saveConnection,
    type Connection,
    type ConnectionField,
  } from '#src/shared/connection';

  type Status = { variant: 'success' | 'error'; message: string };

  let serverUrl = $state('');
  let apiKey = $state('');
  let hasSavedKey = $state(false);
  let busy = $state<'test' | 'save' | 'reset' | null>(null);
  let errorField = $state<ConnectionField | null>(null);
  let status = $state<Status | null>(null);

  const iconUrl = new URL('../../public/icon/48.png', import.meta.url).href;

  async function run(
    action: 'test' | 'save' | 'reset',
    operation: () => Promise<Status | null>,
  ): Promise<void> {
    if (busy) return;
    busy = action;
    errorField = null;
    status = null;
    try {
      status = await operation();
    } catch (error) {
      console.error(`Connection settings: ${action} failed`, error);
      status = { variant: 'error', message: 'Could not access the extension storage. Try again.' };
    } finally {
      busy = null;
    }
  }

  async function withInput(
    operation: (connection: Connection) => Promise<Status>,
  ): Promise<Status> {
    const input = await resolveConnectionInput(serverUrl, apiKey);
    if (!input.ok) {
      errorField = input.field;
      return { variant: 'error', message: input.error };
    }
    return operation(input.connection);
  }

  function handleTest(): Promise<void> {
    return run('test', () =>
      withInput(async (connection) => {
        const res = await testConnection(connection.serverUrl, connection.apiKey);
        return res.success
          ? { variant: 'success', message: res.message ?? 'Connection successful!' }
          : { variant: 'error', message: res.error ?? 'Connection test failed' };
      }),
    );
  }

  function handleSave(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    return run('save', () =>
      withInput(async (connection) => {
        await saveConnection(connection);
        serverUrl = connection.serverUrl;
        apiKey = '';
        hasSavedKey = true;
        return { variant: 'success', message: 'Connection saved.' };
      }),
    );
  }

  function handleReset(): Promise<void> {
    return run('reset', async () => {
      if (!confirm('Remove the saved server URL and API key?')) return null;
      await saveConnection({ serverUrl: '', apiKey: '' });
      serverUrl = '';
      apiKey = '';
      hasSavedKey = false;
      return { variant: 'success', message: 'Connection removed.' };
    });
  }

  onMount(async () => {
    try {
      const saved = await readConnection();
      serverUrl = saved.serverUrl;
      hasSavedKey = saved.apiKey !== '';
    } catch (error) {
      console.error('Failed to load connection settings', error);
      status = { variant: 'error', message: 'Could not load the saved connection.' };
    }
  });
</script>

<main class="bg-base-200 flex min-h-screen items-center justify-center p-6">
  <form
    class="card card-border bg-base-100 w-full max-w-xl shadow-lg"
    novalidate
    onsubmit={handleSave}
  >
    <div class="card-body gap-5">
      <header class="flex items-center gap-3">
        <img
          src={iconUrl}
          alt=""
          class="h-10 w-10"
        />
        <div>
          <h1 class="card-title">gdluxx connection</h1>
          <p class="text-base-content/70 text-sm">
            Tell the extension where your gdluxx server is and how to sign in to it.
          </p>
        </div>
      </header>

      <div>
        <label
          for="server-url"
          class="mb-1.5 block text-sm font-medium"
        >
          Server URL
        </label>
        <input
          id="server-url"
          type="url"
          class="input w-full"
          class:input-error={errorField === 'serverUrl'}
          placeholder="http://localhost:7755 or https://gdluxx.example.com"
          aria-describedby="server-url-help"
          aria-invalid={errorField === 'serverUrl'}
          disabled={busy !== null}
          bind:value={serverUrl}
        />
        <p
          id="server-url-help"
          class="text-base-content/70 mt-1 text-xs"
        >
          The full address of your gdluxx server, including the port if it has one.
        </p>
      </div>

      <div>
        <label
          for="api-key"
          class="mb-1.5 block text-sm font-medium"
        >
          API key
        </label>
        <input
          id="api-key"
          type="password"
          class="input w-full"
          class:input-error={errorField === 'apiKey'}
          placeholder={hasSavedKey ? 'Saved (leave blank to keep it)' : 'Paste your gdluxx API key'}
          autocomplete="off"
          aria-describedby="api-key-help"
          aria-invalid={errorField === 'apiKey'}
          disabled={busy !== null}
          bind:value={apiKey}
        />
        <p
          id="api-key-help"
          class="text-base-content/70 mt-1 text-xs"
        >
          {hasSavedKey
            ? 'A key is saved. Enter a new one only if you want to replace it.'
            : 'Create one in gdluxx under Settings → API Keys.'}
        </p>
      </div>

      <div aria-live="polite">
        {#if status}
          <Info variant={status.variant}>{status.message}</Info>
        {/if}
      </div>

      <div class="card-actions justify-end">
        <Button
          variant="ghost"
          onclick={handleReset}
          disabled={busy !== null}
        >
          Reset
        </Button>
        <Button
          variant="secondary"
          onclick={handleTest}
          disabled={busy !== null}
        >
          {busy === 'test' ? 'Testing...' : 'Test connection'}
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={busy !== null}
        >
          {busy === 'save' ? 'Saving...' : 'Save'}
        </Button>
      </div>
    </div>
  </form>
</main>
