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
  import { Button, Info } from '$lib/components/ui';
  import { isActiveJobStatus } from '$lib/types/jobs';
  import type { SelectedJob } from '$lib/utils/jobSelection';
  import { getStatusColor, getStatusText } from '$lib/utils/jobStatus';

  interface Props {
    records: readonly SelectedJob[];
    error?: string | null;
  }

  const { records, error = null }: Props = $props();

  const PAGE_SIZE = 20;

  let pageIndex = $state(0);
  const pageCount = $derived(Math.max(1, Math.ceil(records.length / PAGE_SIZE)));
  const visible = $derived(records.slice(pageIndex * PAGE_SIZE, (pageIndex + 1) * PAGE_SIZE));
  const activeCount = $derived(records.filter((record) => isActiveJobStatus(record.status)).length);
  const noun = $derived(records.length === 1 ? 'job' : 'jobs');
</script>

<p class="mb-3 text-muted-foreground">
  This will permanently delete
  <span class="text-xl font-bold text-error">{records.length.toLocaleString()}</span>
  {noun} and {records.length === 1 ? 'its' : 'their'} output history.
</p>

{#if activeCount > 0}
  <Info
    variant="warning"
    class="mb-3"
  >
    {activeCount.toLocaleString()} of these {activeCount === 1 ? 'was' : 'were'} queued or running when
    selected. Deleting cancels queued work and attempts to stop running downloads.
  </Info>
{/if}

<ul
  class="max-h-72 overflow-y-auto rounded-surface border border-strong"
  aria-label="Jobs to delete"
>
  {#each visible as record (record.id)}
    <li class="flex items-center gap-2 border-b-strong px-3 py-2 text-sm last:border-b-0">
      <span
        class="h-2 w-2 flex-shrink-0 rounded-full {getStatusColor(record.status, {
          emphasized: true,
        })}"
        aria-hidden="true"
      ></span>
      <span class="w-16 flex-shrink-0 text-xs text-muted-foreground">
        {record.status === 'no_action' ? 'Skipped' : getStatusText(record.status)}
      </span>
      <span
        class="min-w-0 flex-1 truncate text-foreground"
        title={record.url}
      >
        {record.url}
      </span>
      <span class="flex-shrink-0 text-xs text-muted-foreground">
        {new Date(record.startTime).toLocaleString()}
      </span>
    </li>
  {/each}
</ul>

{#if pageCount > 1}
  <div class="mt-2 flex items-center justify-between text-xs text-muted-foreground">
    <Button
      variant="outline-primary"
      size="sm"
      disabled={pageIndex === 0}
      onclick={() => (pageIndex -= 1)}
    >
      Previous
    </Button>
    <span>Page {pageIndex + 1} of {pageCount}</span>
    <Button
      variant="outline-primary"
      size="sm"
      disabled={pageIndex >= pageCount - 1}
      onclick={() => (pageIndex += 1)}
    >
      Next
    </Button>
  </div>
{/if}

{#if error}
  <Info
    variant="error"
    class="mt-3"
  >
    {error}
  </Info>
{/if}

<Info
  variant="error"
  class="mt-3"
>
  This cannot be reversed.
</Info>
