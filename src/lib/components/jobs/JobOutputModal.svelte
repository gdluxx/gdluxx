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
  import { tick, untrack } from 'svelte';
  import { AnsiUp } from 'ansi_up';
  import DOMPurify from 'dompurify';
  import type { ClientJob } from '$lib/stores/jobs.svelte';
  import { isActiveJobStatus } from '$lib/types/jobs';
  import { jobStore } from '$lib/stores/jobs.svelte';
  import { Button, ConfirmModal, CopyTooltip, Info, Modal } from '$lib/components/ui';
  import { Icon } from '$lib/components/index';
  import { getStatusColor, getStatusText } from '$lib/utils/jobStatus';
  import { copyToClipboard } from '$lib/utils/clipboard';
  import { clientLogger } from '$lib/client/logger';
  import { toastStore } from '$lib/stores/toast';

  interface Props {
    job: ClientJob;
  }

  const { job }: Props = $props();

  let outputContainer: HTMLElement | null = $state(null);
  let followNewLogs = $state(true);
  // The job this dialog was opened for, fixed at open time.
  let deleteTarget = $state.raw<{ id: string; url: string } | null>(null);
  let deleting = $state(false);
  let deleteError = $state<string | null>(null);
  let retrying = $state(false);

  const RETRY_TITLE =
    'Runs the same command again as a new job. Site rule changes made since it failed are not applied.';

  const tooltip = $state({
    visible: false,
    x: 0,
    y: 0,
    text: '',
  });

  const ansiConverter = new AnsiUp();
  ansiConverter.use_classes = false;
  ansiConverter.escape_html = true;

  function getLogScroller(): HTMLElement | null {
    return outputContainer?.closest<HTMLElement>('[data-modal-scroll-body]') ?? null;
  }

  function scrollToLatest(): void {
    const scroller = getLogScroller();
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  }

  // Follow output after Svelte renders the new lines and the browser lays them out.
  $effect(() => {
    void job.output.length;
    void outputContainer;
    if (!followNewLogs) {
      return;
    }

    void tick().then(() => {
      requestAnimationFrame(() => {
        if (followNewLogs) {
          scrollToLatest();
        }
      });
    });
  });

  // Scrolling upward is an explicit request to pause following. Merely adding
  // output can increase scrollHeight without changing scrollTop.
  $effect(() => {
    const scroller = getLogScroller();
    if (!scroller) {
      return;
    }
    let lastScrollTop = scroller.scrollTop;
    let lastOutputCount = untrack(() => job.output.length);
    const handleScroll = () => {
      const currentScrollTop = scroller.scrollTop;
      const outputCount = job.output.length;
      // Output shrinks when a details refresh replaces it or old lines are
      // trimmed; that clamps scrollTop and looks like the user scrolled up.
      if (outputCount < lastOutputCount) {
        lastOutputCount = outputCount;
        lastScrollTop = currentScrollTop;
        return;
      }
      lastOutputCount = outputCount;
      if (followNewLogs && currentScrollTop < lastScrollTop - 1) {
        followNewLogs = false;
      }
      lastScrollTop = currentScrollTop;
    };
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', handleScroll);
  });

  function handleFollowChange(event: Event) {
    followNewLogs = (event.currentTarget as HTMLInputElement).checked;
    if (followNewLogs) {
      scrollToLatest();
    }
  }

  function handleMinimize() {
    jobStore.hideJob(job.id);
  }

  function openJob(jobId: string) {
    jobStore.hideJob(job.id);
    jobStore.showJob(jobId);
  }

  async function handleRetry() {
    retrying = true;
    const result = await jobStore.retryJob(job.id);
    retrying = false;
    if (result.success) {
      openJob(result.jobId);
    } else {
      toastStore.error('Retry failed', result.error);
    }
  }

  function handleDismiss() {
    deleteError = null;
    deleteTarget = { id: job.id, url: job.url };
  }

  async function confirmDelete() {
    const target = deleteTarget;
    if (!target || deleting) {
      return;
    }
    deleting = true;
    deleteError = null;
    const result = await jobStore.deleteJob(target.id);
    deleting = false;
    if (deleteTarget !== target) {
      return;
    }
    if (result.success) {
      deleteTarget = null;
    } else {
      deleteError = result.error;
    }
  }

  function cancelDelete() {
    if (!deleting) {
      deleteTarget = null;
    }
  }

  function formatOutput(output: (typeof job.output)[0]): string {
    let htmlContent = output.data;

    if (output.type === 'stdout' || output.type === 'stderr') {
      htmlContent = DOMPurify.sanitize(ansiConverter.ansi_to_html(output.data), {
        ALLOWED_TAGS: ['span'],
        ALLOWED_ATTR: ['style'],
      });

      // Custom styling for success/skip indicators
      // added trim to handle carriage returns
      const trimmedData = output.data.trim();
      if (trimmedData.startsWith('✔ ')) {
        htmlContent = `<span style="color: var(--color-success);">${htmlContent}</span>`;
      } else if (trimmedData.startsWith('# ')) {
        htmlContent = `<span style="color: var(--color-muted-foreground);">${htmlContent}</span>`;
      }
    }

    return htmlContent;
  }

  function getOutputStyle(type: (typeof job.output)[0]['type']): string {
    switch (type) {
      case 'stdout':
        return 'text-muted-foreground';
      case 'stderr':
        return 'text-warning';
      case 'error':
      case 'fatal':
        return 'text-error font-semibold';
      case 'info':
        return 'text-info';
      case 'status':
        return 'text-accent-foreground italic';
      default:
        return 'text-foreground';
    }
  }

  async function handleCopy(jobUrl: string, event: MouseEvent) {
    try {
      await copyToClipboard(jobUrl);

      tooltip.text = 'Copied!';
      tooltip.x = event.clientX;
      tooltip.y = event.clientY;
      tooltip.visible = true;

      setTimeout(() => {
        tooltip.visible = false;
      }, 1500);
    } catch (err) {
      clientLogger.error('Copy failed:', err);
      tooltip.text = 'Copy failed';
      tooltip.x = event.clientX;
      tooltip.y = event.clientY;
      tooltip.visible = true;

      setTimeout(() => {
        tooltip.visible = false;
      }, 1500);
    }
  }
</script>

<Modal
  show
  size="xl"
  onClose={handleMinimize}
>
  {#snippet header()}
    <!-- Status row -->
    <div class="flex items-center justify-between px-4 py-3 pr-14 sm:px-6 sm:py-4 sm:pr-16">
      <div class="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        <div class={`h-4 w-4 flex-shrink-0 rounded-full ${getStatusColor(job.status)}`}></div>
        <h2 class="text-lg font-semibold text-foreground sm:text-xl">
          {getStatusText(job.status)}
        </h2>

        <!-- stats section -->
        {#if job.status === 'success' || job.status === 'no_action'}
          <div class="flex items-center gap-4 text-sm">
            {#if job.downloadCount > 0}
              <span class="flex items-center gap-1 text-success">
                <Icon
                  iconName="download-arrow"
                  size={24}
                />
                {job.downloadCount} downloaded
              </span>
            {/if}
            {#if job.skipCount > 0}
              <span class="flex items-center gap-1 text-warning">
                <Icon
                  iconName="no-circle"
                  size={18}
                />
                {job.skipCount} skipped
              </span>
            {/if}
          </div>
        {/if}
      </div>
    </div>

    <!-- Job URL section -->
    <div
      class="flex items-center gap-2 bg-surface-elevated px-4 py-2 border-b-strong border-t-strong sm:px-6"
    >
      <p
        class="min-w-0 flex-1 text-sm break-all text-foreground"
        title={job.url}
      >
        {job.url}
      </p>
      <button
        onclick={(event: MouseEvent) => handleCopy(job.url, event)}
        aria-label="Copy Job URL"
        class="flex-shrink-0 cursor-pointer p-1 text-muted-foreground transition-all duration-base hover:scale-110 hover:text-foreground"
        title="Copy Job URL"
      >
        <Icon
          iconName="copy-clipboard"
          size={20}
        />
      </button>
      <CopyTooltip
        x={tooltip.x}
        y={tooltip.y}
        visible={tooltip.visible}
        text={tooltip.text}
      />
    </div>

    {#if job.retryOfJobId !== undefined || job.retriedByJobId !== undefined}
      <div class="flex flex-wrap gap-x-4 gap-y-1 px-4 py-2 text-xs border-b-strong sm:px-6">
        {#if job.retryOfJobId}
          {@const retryOfJobId = job.retryOfJobId}
          <button
            onclick={() => openJob(retryOfJobId)}
            class="cursor-pointer text-primary hover:underline"
          >
            Retry of job {retryOfJobId.slice(0, 8)}
          </button>
        {/if}
        {#if job.retriedByJobId}
          {@const retriedByJobId = job.retriedByJobId}
          <button
            onclick={() => openJob(retriedByJobId)}
            class="cursor-pointer text-primary hover:underline"
          >
            Retried as job {retriedByJobId.slice(0, 8)}
          </button>
        {/if}
      </div>
    {/if}
  {/snippet}

  <!-- Job output scrolls in the Modal body. -->
  <div
    bind:this={outputContainer}
    class="bg-surface-sunken p-3 font-mono text-xs sm:p-4 sm:text-sm"
  >
    {#if job.output.length === 0}
      <p class="text-muted-foreground">
        {job.status === 'waiting' ? 'Waiting for queue capacity...' : 'Waiting for output...'}
      </p>
    {:else}
      {#each job.output as output (output)}
        <div class={`break-words whitespace-pre-wrap ${getOutputStyle(output.type)}`}>
          <span class="text-muted-foreground select-none">
            [{new Date(output.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })}]
          </span>
          <span>
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            {@html formatOutput(output)}
          </span>
        </div>
      {/each}
    {/if}
  </div>

  {#snippet footer()}
    <div class="px-3 py-2 text-xs border-t-strong sm:px-6 sm:py-3 sm:text-sm">
      <!-- Mobile layout -->
      <div class="flex flex-wrap items-start justify-between gap-2 sm:hidden">
        <div class="flex flex-shrink-0 items-center gap-2">
          <Button
            variant="outline-danger"
            onclick={handleDismiss}
            aria-label="Delete job"
            class="gap-1.5"
          >
            <Icon
              iconName="delete"
              size={16}
            />
            Delete job
          </Button>
          {#if job.retryable}
            <Button
              variant="outline-primary"
              onclick={handleRetry}
              loading={retrying}
              aria-label="Retry job"
              title={RETRY_TITLE}
              class="gap-1.5"
            >
              <Icon
                iconName="reload"
                size={16}
              />
              Retry
            </Button>
          {/if}
        </div>
        <div class="ml-auto flex flex-col items-end gap-1 text-right">
          <div class="flex items-center justify-end gap-2 text-accent-foreground">
            <label class="flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
              <input
                type="checkbox"
                checked={followNewLogs}
                onchange={handleFollowChange}
                class="h-4 w-4 accent-primary"
              />
              Follow logs
            </label>
            <span>
              Status: {job.status}
              {#if job.exitCode !== undefined}
                (Exit code: {job.exitCode})
              {/if}
            </span>
          </div>
          <div class="text-accent-foreground">
            Started: {new Date(job.startTime).toLocaleTimeString()}
            {#if job.endTime}
              <br />Ended: {new Date(job.endTime).toLocaleTimeString()}
            {/if}
          </div>
        </div>
      </div>

      <!-- Desktop layout -->
      <div class="hidden sm:flex sm:items-center sm:justify-between sm:gap-4">
        <div class="flex items-center gap-2">
          <Button
            variant="outline-danger"
            onclick={handleDismiss}
            aria-label="Delete job"
            class="gap-1.5"
          >
            <Icon
              iconName="delete"
              size={18}
            />
            Delete job
          </Button>
          {#if job.retryable}
            <Button
              variant="outline-primary"
              onclick={handleRetry}
              loading={retrying}
              aria-label="Retry job"
              title={RETRY_TITLE}
              class="gap-1.5"
            >
              <Icon
                iconName="reload"
                size={18}
              />
              Retry job
            </Button>
          {/if}
        </div>
        <div class="flex items-center gap-4">
          <label
            class="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-muted-foreground"
          >
            <input
              type="checkbox"
              checked={followNewLogs}
              onchange={handleFollowChange}
              class="h-4 w-4 accent-primary"
            />
            Follow logs
          </label>
          <div class="text-muted-foreground">
            Status: {job.status}
            {#if job.exitCode !== undefined}
              (Exit code: {job.exitCode})
            {/if}
          </div>
          <div class="text-muted-foreground">
            Started: {new Date(job.startTime).toLocaleTimeString()}
            {#if job.endTime}
              | Ended: {new Date(job.endTime).toLocaleTimeString()}
            {/if}
          </div>
        </div>
      </div>
    </div>
  {/snippet}
</Modal>

<ConfirmModal
  show={deleteTarget !== null}
  title="Delete job?"
  confirmText="Delete job"
  cancelText="Cancel"
  confirmVariant="outline-danger"
  confirmLoading={deleting}
  onConfirm={confirmDelete}
  onCancel={cancelDelete}
>
  {#if deleteTarget}
    <p class="mb-3 leading-relaxed text-foreground">
      This will permanently delete this job and its output history. This action cannot be reversed.
    </p>
    <p
      class="mb-3 truncate text-sm text-muted-foreground"
      title={deleteTarget.url}
    >
      {deleteTarget.url}
    </p>
    {#if isActiveJobStatus(job.status)}
      <Info variant="warning">
        Deleting cancels queued work and attempts to stop a running download.
      </Info>
    {/if}
    {#if deleteError}
      <Info
        variant="error"
        class="mt-3"
      >
        {deleteError}
      </Info>
    {/if}
  {/if}
</ConfirmModal>
