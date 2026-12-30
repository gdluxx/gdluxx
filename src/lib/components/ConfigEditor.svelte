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
  import { onMount, onDestroy } from 'svelte';
  import { hasJsonLintErrors } from '$lib/stores/lint';
  import { EditorView } from '@codemirror/view';
  import { EditorState, StateEffect } from '@codemirror/state';
  import { buildJsonEditorExtensions } from './config-editor-extensions';
  import { Button, ConfirmModal, Chip, Tooltip, Info } from '$lib/components/ui';
  import { Icon, UploadModal } from '$lib/components';
  import { invalidateAll } from '$app/navigation';
  import { clientLogger } from '$lib/client/logger';
  import { toastStore } from '$lib/stores/toast';
  import {
    fetchConfigContent,
    fetchExampleConfig,
    type ConfigContent,
  } from '$lib/api/config-editor';

  interface Props {
    value?: string;
    onSave?: ((content: string) => Promise<{ message: string; content?: string }>) | undefined;
    theme?: 'light' | 'dark';
    height?: string;
    readonly?: boolean;
    enableUpload?: boolean;
    uploadEndpoint?: string;
    invalidateAfterUpload?: boolean;
    onUploadSuccess?: (file: File) => void;
    onUploadError?: (error: Error) => void;
    enableReload?: boolean;
    reloadEndpoint?: string;
    onReloadSuccess?: (content: string) => void;
    onReloadError?: (error: Error) => void;
    source?: 'config' | 'example';
    enableSourceBadge?: boolean;
    enableRestoreDefaults?: boolean;
    onRestoreSuccess?: (content: string) => void;
    onRestoreError?: (error: Error) => void;
    lastSavedISO?: string;
    onLastSavedChange?: (lastSaved: string | undefined) => void;
  }

  /* eslint-disable prefer-const */
  let {
    value = $bindable('{}'),
    onSave = undefined,
    theme = 'light',
    height = '400px',
    readonly = false,
    enableUpload = false,
    uploadEndpoint = '/api/config',
    invalidateAfterUpload = false,
    onUploadSuccess,
    onUploadError,
    enableReload = false,
    reloadEndpoint = '/api/config',
    onReloadSuccess,
    onReloadError,
    source = 'config',
    enableSourceBadge = false,
    enableRestoreDefaults = false,
    onRestoreSuccess,
    onRestoreError,
    lastSavedISO = undefined,
    onLastSavedChange,
  }: Props = $props();
  /* eslint-enable prefer-const */

  let container: HTMLDivElement | undefined = $state();
  let editor: EditorView | undefined = $state();
  let isSaving = $state(false);
  let saveStatus = $state('');
  let hasLintErrors = $state(false);
  let showConfirmModal = $state(false);
  let isFullscreen = $state(false);
  let showUploadModal = $state(false);
  let isUploading = $state(false);
  let showReloadConfirmModal = $state(false);
  let isReloading = $state(false);
  let initialValue = $state('{}');
  let currentSource = $state<'config' | 'example'>('config');
  let showRestoreConfirmModal = $state(false);
  let isRestoring = $state(false);

  // CodeMirror turns Windows line endings into plain ones, which isn't a real edit
  const normalizeNewlines = (text: string) => text.replace(/\r\n?/g, '\n');

  const isDirty = $derived(normalizeNewlines(value) !== normalizeNewlines(initialValue));

  const isModalOpen = $derived(
    showConfirmModal || showUploadModal || showReloadConfirmModal || showRestoreConfirmModal,
  );

  // format relative time
  function formatRelativeTime(isoString: string): string {
    const now = new Date();
    const lastSaved = new Date(isoString);
    const diffMs = now.getTime() - lastSaved.getTime();

    const seconds = Math.floor(diffMs / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (seconds < 60) {
      return 'just now';
    } else if (minutes < 60) {
      return `${minutes} min ago`;
    } else if (hours < 24) {
      return `${hours}h ago`;
    } else {
      return `${days}d ago`;
    }
  }

  function createEditorState(initialValue: string) {
    const editorHeight = isFullscreen ? 'calc(100vh - 120px)' : height;
    const extensions = buildJsonEditorExtensions({
      theme,
      readonly,
      editorHeight,
      onDocChange: (doc) => {
        value = doc;
        checkLintErrors();
      },
    });

    return EditorState.create({
      doc: initialValue,
      extensions,
    });
  }

  function checkLintErrors() {
    if (!editor) {
      return;
    }

    try {
      JSON.parse(value);
      hasLintErrors = false;
      hasJsonLintErrors.set(false);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (error) {
      hasLintErrors = true;
      hasJsonLintErrors.set(true);
    }
  }

  async function handleSave(force = false) {
    if (!onSave || isSaving) {
      return;
    }

    if (hasLintErrors && !force) {
      showConfirmModal = true;
      return;
    }

    isSaving = true;
    saveStatus = 'Saving...';

    try {
      const submitted = value;
      const result = await onSave(submitted);
      const saved = result.content ?? submitted;
      initialValue = saved;
      currentSource = 'config';
      // Don't stomp on anything typed while the save was running
      if (value === submitted) {
        value = saved;
      }
      saveStatus = result.message;
      setTimeout(() => {
        saveStatus = '';
      }, 3000);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      saveStatus = `Error: ${message}`;
      setTimeout(() => {
        saveStatus = '';
      }, 5000);
      toastStore.error('Save failed', message);
    } finally {
      isSaving = false;
    }
  }

  function confirmSaveWithErrors() {
    showConfirmModal = false;
    handleSave(true);
  }

  function cancelSave() {
    showConfirmModal = false;
  }

  function toggleFullscreen() {
    isFullscreen = !isFullscreen;
  }

  function showLoadedConfig(config: ConfigContent) {
    value = config.content;
    initialValue = config.content;
    if (config.source) {
      currentSource = config.source;
    }
    // No mtime means it's probably the example config
    onLastSavedChange?.(config.mtimeISO);
  }

  async function handleUploadSuccess(file: File) {
    try {
      isUploading = true;
      clientLogger.info('Config upload completed, refreshing content', { filename: file.name });

      showLoadedConfig(await fetchConfigContent(uploadEndpoint));
      clientLogger.info('Config content updated successfully after upload');

      if (invalidateAfterUpload) {
        await invalidateAll();
      }

      onUploadSuccess?.(file);
      showUploadModal = false;
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Upload handling failed');
      clientLogger.error('Error during upload success handling:', err);
      toastStore.error('Upload failed', err.message);
      onUploadError?.(err);
    } finally {
      isUploading = false;
      showUploadModal = false;
    }
  }

  function handleUploadClick() {
    isUploading = false;
    showUploadModal = true;
  }

  function handleUploadClose() {
    showUploadModal = false;
  }

  function prettify() {
    try {
      const obj = JSON.parse(value);
      value = JSON.stringify(obj, null, 2);
      checkLintErrors();
    } catch {
      // button disabled when errors exist
    }
  }

  function downloadCurrent() {
    const blob = new Blob([value ?? ''], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'config.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleReloadClick() {
    if (isDirty) {
      showReloadConfirmModal = true;
    } else {
      performReload();
    }
  }

  async function performReload() {
    try {
      isReloading = true;
      clientLogger.info('Reloading config from disk');

      const result = await fetchConfigContent(reloadEndpoint);
      showLoadedConfig(result);

      clientLogger.info('Config reloaded successfully');
      onReloadSuccess?.(result.content);
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Config reload failed');
      clientLogger.error('Error during config reload:', err);
      toastStore.error('Reload failed', err.message);
      onReloadError?.(err);
    } finally {
      isReloading = false;
      showReloadConfirmModal = false;
    }
  }

  function confirmReload() {
    showReloadConfirmModal = false;
    performReload();
  }

  function cancelReload() {
    showReloadConfirmModal = false;
  }

  function handleRestoreClick() {
    showRestoreConfirmModal = true;
  }

  async function performRestoreDefaults() {
    try {
      isRestoring = true;
      clientLogger.info('Restoring default configuration');

      const exampleContent = await fetchExampleConfig();

      value = exampleContent;
      currentSource = 'example';

      clientLogger.info('Default configuration loaded successfully');
      onRestoreSuccess?.(exampleContent);
    } catch (error) {
      const err = error instanceof Error ? error : new Error('Restore defaults failed');
      clientLogger.error('Error during restore defaults:', err);
      toastStore.error('Restore defaults failed', err.message);
      onRestoreError?.(err);
    } finally {
      isRestoring = false;
      showRestoreConfirmModal = false;
    }
  }

  function confirmRestoreDefaults() {
    showRestoreConfirmModal = false;
    performRestoreDefaults();
  }

  function cancelRestoreDefaults() {
    showRestoreConfirmModal = false;
  }

  function handleKeyDown(event: KeyboardEvent) {
    if ((event.ctrlKey || event.metaKey) && event.key === 's') {
      event.preventDefault();
      handleSave();
    }

    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === 'F') {
      event.preventDefault();
      if (!hasLintErrors && !readonly) {
        prettify();
      }
    }

    // Open dialogs and CodeMirror popups get first dibs on Escape
    if (event.key === 'Escape' && isFullscreen && !isModalOpen && !event.defaultPrevented) {
      event.preventDefault();
      toggleFullscreen();
    }
  }

  onMount(() => {
    if (!container) {
      return;
    }

    // Set initial value for unsaved tracking
    initialValue = value;
    // Setting initial source
    currentSource = source;

    editor = new EditorView({
      state: createEditorState(value),
      parent: container,
    });

    checkLintErrors();
  });

  onDestroy(() => {
    if (editor) {
      editor.destroy();
    }
  });

  // React to theme, readonly, height, and fullscreen changes
  $effect(() => {
    if (editor && (theme || readonly || height || isFullscreen)) {
      const editorHeight = isFullscreen ? 'calc(100vh - 120px)' : height;
      editor.dispatch({
        effects: StateEffect.reconfigure.of(
          buildJsonEditorExtensions({
            theme,
            readonly,
            editorHeight,
            onDocChange: (doc) => {
              value = doc;
              checkLintErrors();
            },
          }),
        ),
      });
    }
  });

  // React to value changes from outside
  $effect(() => {
    if (editor && value !== editor.state.doc.toString()) {
      editor.dispatch({
        changes: {
          from: 0,
          to: editor.state.doc.length,
          insert: value,
        },
      });
      checkLintErrors();
    }
  });
</script>

<svelte:document onkeydown={handleKeyDown} />

<div
  class="transition-all duration-300 {isFullscreen
    ? 'fixed inset-5 z-50 mx-0'
    : 'mx-auto'} rounded-t-surface bg-surface border-strong"
>
  <Info
    size="sm"
    class="mx-4 mt-3"
  >
    <span>
      For more information on how to setup your configuration file, visit the
      <a
        href="https://gdl-org.github.io/docs/configuration.html"
        class="underline hover:underline-offset-4"
        ><i>gallery-dl</i> documentation
      </a>.
    </span>
  </Info>
  <div class="rounded-t-surface px-4 py-3 font-medium border-b-strong">
    <div class="">
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between">
        <!-- badges -->
        <div>
          {#if enableSourceBadge}
            <Tooltip
              content={currentSource === 'example'
                ? 'Loaded example configuration. Save to create your config file.'
                : 'Loaded from your configuration file.'}
            >
              <Chip
                label="From: {currentSource}"
                variant={currentSource === 'example' ? 'warning' : 'info'}
                size="sm"
              />
            </Tooltip>
          {/if}
          {#if lastSavedISO}
            <Chip
              label="Last saved: {formatRelativeTime(lastSavedISO)}"
              variant="info"
              size="sm"
            />
          {:else}
            <Chip
              label="Unsaved"
              variant="warning"
              size="sm"
            />
          {/if}
          <Tooltip content="JSON syntax status">
            <Chip
              label="JSON: {hasLintErrors ? 'Errors' : 'OK'}"
              variant={hasLintErrors ? 'danger' : 'outline-success'}
              title=""
              size="sm"
            />
          </Tooltip>
        </div>

        <!-- fullscreen button -->
        <div class="flex items-center gap-3">
          <Button
            variant="outline-info"
            onclick={toggleFullscreen}
            title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            size="sm"
            square
          >
            {#if isFullscreen}
              <Icon
                iconName="minimize"
                size={20}
                class="w-[1rem] text-foreground"
              />
            {:else}
              <Icon
                iconName="maximize"
                size={20}
                class="w-[1rem] text-foreground"
              />
            {/if}
          </Button>
        </div>
      </div>
    </div>

    <div class="data-list-controls mt-3">
      <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between">
        <!-- save/reload/restore/format buttons -->
        <div class="flex flex-wrap items-center gap-2">
          {#if onSave && !readonly}
            <Button
              variant="primary"
              onclick={() => handleSave()}
              disabled={isSaving}
              loading={isSaving}
              title=""
              size="sm"
            >
              {isSaving ? 'Saving...' : hasLintErrors ? 'Save (Errors)' : 'Save'}
            </Button>
          {/if}
          {#if enableReload && !readonly}
            <Button
              variant="outline-warning"
              size="sm"
              disabled={isReloading}
              loading={isReloading}
              onclick={handleReloadClick}
              title={isDirty ? 'Discard unsaved changes and reload from disk' : 'Reload from disk'}
            >
              <Icon
                iconName="reload"
                size={20}
                class="mr-2"
              />
              Reload
            </Button>
          {/if}
          {#if enableRestoreDefaults && !readonly}
            <Button
              variant="outline-danger"
              size="sm"
              disabled={isRestoring}
              loading={isRestoring}
              onclick={handleRestoreClick}
              title="Replace current editor content with the example configuration"
            >
              <Icon
                iconName="restore"
                size={20}
                class="mr-2"
              />
              Restore Defaults
            </Button>
          {/if}

          <Tooltip
            content={hasLintErrors
              ? 'Cannot format - JSON has errors'
              : 'Format JSON (Ctrl+Shift+F / Cmd+Shift+F)'}
          >
            <Button
              variant="outline-info"
              size="sm"
              disabled={hasLintErrors}
              onclick={prettify}
              title=""
            >
              <Icon
                iconName="format"
                size={20}
                class="mr-2"
              />
              Format
            </Button>
          </Tooltip>
        </div>

        <!-- import/export buttons -->
        <div>
          {#if enableUpload && !readonly}
            <Button
              variant="outline-primary"
              size="sm"
              disabled={showUploadModal || isUploading}
              onclick={handleUploadClick}
              title="Upload configuration file"
            >
              <Icon
                iconName="import"
                size={16}
                class="mr-2"
              />
              Import
            </Button>
          {/if}
          {#if !readonly}
            <Tooltip content="Export configuration file">
              <Button
                variant="outline-info"
                size="sm"
                onclick={downloadCurrent}
                title=""
              >
                <Icon
                  iconName="export"
                  size={16}
                  class="mr-2"
                />
                Export
              </Button>
            </Tooltip>
          {/if}
        </div>
        {#if saveStatus}
          <span
            class="save-status text-sm"
            class:error={saveStatus.startsWith('Error')}
          >
            {saveStatus}
          </span>
        {/if}
      </div>
    </div>
  </div>
  <div
    bind:this={container}
    class="font-mono text-sm"
  ></div>
</div>

<ConfirmModal
  show={showConfirmModal}
  title="Save with errors?"
  message="The JSON contains syntax errors. Are you sure you want to save?"
  confirmText="Save anyway"
  cancelText="Cancel"
  confirmVariant="warning"
  onConfirm={confirmSaveWithErrors}
  onCancel={cancelSave}
/>

{#if enableUpload}
  <UploadModal
    show={showUploadModal}
    type="config"
    endpoint={uploadEndpoint}
    onClose={handleUploadClose}
    onUploadSuccess={handleUploadSuccess}
  />
{/if}

<ConfirmModal
  show={showReloadConfirmModal}
  title="Reload configuration?"
  message="Discard unsaved changes and reload from disk? This action cannot be undone."
  confirmText="Reload"
  cancelText="Cancel"
  confirmVariant="warning"
  onConfirm={confirmReload}
  onCancel={cancelReload}
/>

<ConfirmModal
  show={showRestoreConfirmModal}
  title="Restore default configuration?"
  message="Replace current editor content with the example configuration? This does not save automatically."
  confirmText="Restore defaults"
  cancelText="Cancel"
  confirmVariant="warning"
  onConfirm={confirmRestoreDefaults}
  onCancel={cancelRestoreDefaults}
/>

<style>
  .save-status {
    font-size: 0.875rem;
    color: var(--color-success);
  }

  .save-status.error {
    color: var(--color-error);
  }
</style>
