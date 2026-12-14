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
  import { fade } from 'svelte/transition';
  import { onDestroy, untrack } from 'svelte';
  import { resolve } from '$app/paths';
  import { afterNavigate, beforeNavigate, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { jobStore, type DeleteJobsResult, type ListParams } from '$lib/stores/jobs.svelte';
  import { Button, Chip, ConfirmModal, Toggle, Tooltip } from '$lib/components/ui';
  import { Icon } from '$lib/components/index';
  import type {
    JobFilterOptions,
    JobFilters,
    JobListFacets,
    JobListItem,
    JobStatus,
  } from '$lib/types/jobs';
  import { getStatusColor, getStatusText } from '$lib/utils/jobStatus';
  import {
    DEFAULT_JOB_LIST_VIEW,
    hasActiveFilter,
    hasCustomDateRange,
    viewToFilters,
    viewToSearchParams,
    type JobListView,
  } from '$lib/utils/jobFilters';
  import {
    MAX_SELECTED_JOBS,
    addToSelection,
    allLoadedSelected,
    countAbsent,
    removeFromSelection,
    toSelectedJob,
    toggleLoadedRows,
    toggleSelected,
    type JobSelectionMap,
    type SelectedJob,
  } from '$lib/utils/jobSelection';
  import { toastStore } from '$lib/stores/toast';
  import JobsFilterBar from './JobsFilterBar.svelte';
  import JobsDeleteReview from './JobsDeleteReview.svelte';

  const tooltip = $state({
    visible: false,
    x: 0,
    y: 0,
    text: '',
  });

  interface Props {
    initialJobs?: JobListItem[];
    initialTotal?: number;
    initialFacets?: JobListFacets | null;
    initialView?: JobListView;
    /** The filters the server resolved for initialJobs. */
    initialFilters?: JobFilters;
    initialSuccess?: boolean;
    initialError?: string;
    filterOptions?: JobFilterOptions;
  }

  const {
    initialJobs = [],
    initialTotal = 0,
    initialFacets = null,
    initialView = DEFAULT_JOB_LIST_VIEW,
    initialFilters,
    initialSuccess = true,
    initialError,
    filterOptions = { schedules: [], apiKeys: [] },
  }: Props = $props();

  /** The frozen target of an open delete dialog. Replaced, never mutated. */
  interface Confirmation {
    key: symbol;
    kind: 'bulk' | 'single';
    records: readonly SelectedJob[];
    viewVersion: number;
    submitting: boolean;
    error: string | null;
  }

  let confirmation = $state.raw<Confirmation | null>(null);
  let retryingFailedJobs = $state(false);
  let view = $derived<JobListView>(initialView);
  let selection = $state.raw<JobSelectionMap>(new Map());
  let selectingMatching = $state(false);
  let searchPending = $state(false);
  let filterBar = $state<ReturnType<typeof JobsFilterBar>>();
  // Identity of the outstanding "Select all matching" request; anything that
  // invalidates it sets this to null and the response is dropped.
  let selectionRequest: symbol | null = null;
  let destroyed = false;

  // Filtering and sorting happen server-side; this is simply the currently
  // loaded page of rows for the active filter/sort.
  const jobs = $derived(jobStore.listJobs);
  const sortNewestFirst = $derived(view.dir === 'desc');
  const isFiltered = $derived(hasActiveFilter(viewToFilters(view)));
  // Status and retryable are excluded. Facets count within everything else.
  const narrowsFacets = $derived(
    view.q !== '' || [view.range, view.fromDate, view.toDate, view.source].some((v) => v !== null),
  );
  const facets = $derived(narrowsFacets ? jobStore.listFacets : null);
  const statusCounts = $derived(facets?.counts ?? jobStore.summary.counts);
  const retryableCount = $derived(facets?.retryableCount ?? jobStore.summary.retryableFailedCount);

  const listReady = $derived(jobStore.listReady);
  const canAct = $derived(listReady && !searchPending);
  const selectedCount = $derived(selection.size);
  const hasSelection = $derived(selectedCount > 0);
  const absentCount = $derived(countAbsent(selection, jobs));
  const loadedSelected = $derived(allLoadedSelected(selection, jobs));
  const atCap = $derived(selectedCount >= MAX_SELECTED_JOBS);

  function toListParams(next: JobListView, filters = viewToFilters(next)): ListParams {
    return { filters, sort: next.sort, dir: next.dir };
  }

  function syncUrl() {
    const query = viewToSearchParams(view).toString();
    // page.url.pathname already carries the base path, which is all resolve() adds.
    // eslint-disable-next-line svelte/no-navigation-without-resolve
    replaceState(`${page.url.pathname}${query ? `?${query}` : ''}`, page.state);
  }

  /** Drops pending selection responses and closes an unsubmitted delete dialog. */
  function invalidateActions() {
    selectionRequest = null;
    selectingMatching = false;
    if (confirmation && !confirmation.submitting) {
      confirmation = null;
    }
  }

  function applyView(patch: Partial<JobListView>) {
    invalidateActions();
    selection = new Map();
    view = { ...view, ...patch };
    syncUrl();
    jobStore.setListParams(toListParams(view));
  }

  function clearFilters() {
    applyView({ ...DEFAULT_JOB_LIST_VIEW, sort: view.sort, dir: view.dir });
  }

  function toggleStatus(status: JobStatus) {
    const statuses = view.statuses.includes(status)
      ? view.statuses.filter((s) => s !== status)
      : [...view.statuses, status];
    applyView({ statuses });
  }

  function hostOf(url: string): string | null {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return null;
    }
  }

  const jobsHeaderLabel = $derived.by(() => {
    const total = jobStore.jobCount;
    if (!isFiltered) {
      return `${total} ${total === 1 ? 'job' : 'jobs'}`;
    }
    return `${jobStore.listTotal} of ${total}`;
  });

  function getStatusTooltip(job: JobListItem): string {
    switch (job.status) {
      case 'waiting':
        return 'Job is waiting for queue capacity...';
      case 'running':
        return 'Job is currently downloading...';
      case 'success':
        return `Completed successfully with ${job.downloadCount} file(s) downloaded${job.skipCount > 0 ? ` and ${job.skipCount} file(s) skipped` : ''}`;
      case 'no_action':
        return `Completed with no new downloads${job.skipCount > 0 ? ` (${job.skipCount} file(s) already exist)` : ''}`;
      case 'error':
        return `Failed with exit code ${job.exitCode ?? 'unknown'}`;
      default:
        return 'Status unknown';
    }
  }

  function showTooltip(event: MouseEvent, text: string) {
    tooltip.text = text;
    tooltip.x = event.clientX;
    tooltip.y = event.clientY;
    tooltip.visible = true;
  }

  function hideTooltip() {
    tooltip.visible = false;
  }

  function formatDuration(startTime: number, endTime?: number): string {
    const end = endTime ?? Date.now();
    const duration = Math.floor((end - startTime) / 1000);
    const hours = Math.floor(duration / 3600);
    const minutes = Math.floor((duration % 3600) / 60);
    const seconds = duration % 60;

    if (hours > 0) {
      return `${hours}h ${minutes}m ${seconds}s`;
    } else if (minutes > 0) {
      return `${minutes}m ${seconds}s`;
    } else {
      return `${seconds}s`;
    }
  }

  function plural(count: number, noun: string): string {
    return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;
  }

  function handleJobClick(job: JobListItem) {
    jobStore.showJob(job.id);
  }

  async function retryAllFailedJobs(event: MouseEvent) {
    event.stopPropagation();
    if (retryingFailedJobs || !canAct) {
      return;
    }
    retryingFailedJobs = true;
    const result = await jobStore.retryAllFailedJobs();
    retryingFailedJobs = false;

    if (!result.success) {
      toastStore.error('Retry failed', result.error);
    } else if (result.failed > 0) {
      toastStore.warning(
        'Some jobs were not retried',
        `${result.accepted} of ${result.total} failed job(s) were queued again.`,
      );
    } else {
      toastStore.success('Retrying failed jobs', `${result.accepted} job(s) queued again.`);
    }
  }

  function toggleSort() {
    applyView({ dir: sortNewestFirst ? 'asc' : 'desc' });
  }

  function setSortBy(sort: 'time' | 'downloads') {
    applyView({ sort });
  }

  function warnCap() {
    toastStore.warning(
      'Selection limit reached',
      `At most ${MAX_SELECTED_JOBS.toLocaleString()} jobs can be selected at once.`,
    );
  }

  function toggleJobSelection(job: JobListItem) {
    if (!selection.has(job.id) && !canAct) {
      return;
    }
    const result = toggleSelected(selection, toSelectedJob(job));
    if (result.ok) {
      selection = result.selection;
    } else {
      warnCap();
    }
  }

  function toggleLoaded(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    if (canAct) {
      const result = toggleLoadedRows(selection, jobs.map(toSelectedJob));
      if (result.ok) {
        selection = result.selection;
      } else {
        warnCap();
      }
    }
    input.checked = allLoadedSelected(selection, jobs);
  }

  function clearSelection() {
    selectionRequest = null;
    selectingMatching = false;
    selection = new Map();
  }

  async function selectAllMatching() {
    if (!canAct || selectionRequest) {
      return;
    }
    const request = Symbol('select-matching');
    selectionRequest = request;
    selectingMatching = true;

    const result = await jobStore.fetchMatchingJobs();
    if (destroyed || selectionRequest !== request) {
      return;
    }
    selectionRequest = null;
    selectingMatching = false;

    if (!result.ok) {
      if (result.stale) {
        toastStore.info(
          'Selection canceled',
          'The list changed while jobs were being selected. Try again.',
        );
      } else {
        toastStore.error('Could not select jobs', result.error);
      }
      return;
    }
    if (result.jobs.length === 0) {
      toastStore.info('Nothing selected', 'No jobs match the current filters.');
      return;
    }
    const added = addToSelection(selection, result.jobs);
    if (!added.ok) {
      warnCap();
      return;
    }
    selection = added.selection;
  }

  function openConfirmation(kind: Confirmation['kind'], records: readonly SelectedJob[]) {
    if (!canAct || records.length === 0) {
      return;
    }
    confirmation = {
      key: Symbol('confirmation'),
      kind,
      records: Object.freeze([...records]),
      viewVersion: jobStore.listViewVersion,
      submitting: false,
      error: null,
    };
  }

  function deleteSelectedJobs(event: MouseEvent) {
    event.stopPropagation();
    openConfirmation('bulk', [...selection.values()]);
  }

  function deleteJob(event: MouseEvent, job: JobListItem) {
    event.stopPropagation();
    openConfirmation('single', [toSelectedJob(job)]);
  }

  function isOpen(key: symbol): boolean {
    return confirmation?.key === key;
  }

  function reportBulkResult(submitted: number, deleted: number) {
    const missing = submitted - deleted;
    toastStore.success(
      `Deleted ${plural(deleted, 'job')}`,
      missing > 0
        ? `${plural(missing, 'job')} ${missing === 1 ? 'was' : 'were'} already deleted.`
        : undefined,
    );
  }

  async function submitDelete(
    kind: Confirmation['kind'],
    ids: string[],
  ): Promise<DeleteJobsResult> {
    if (kind === 'bulk') {
      return jobStore.deleteJobs(ids);
    }
    const result = await jobStore.deleteJob(ids[0]);
    return result.success ? { success: true, deletedCount: 1 } : result;
  }

  async function confirmDelete() {
    const current = confirmation;
    if (!current || current.submitting || destroyed) {
      return;
    }
    if (current.viewVersion !== jobStore.listViewVersion) {
      confirmation = null;
      return;
    }
    const ids = current.records.map((record) => record.id);
    confirmation = { ...current, submitting: true, error: null };
    const key = current.key;

    const result = await submitDelete(current.kind, ids);

    if (!result.success) {
      if (isOpen(key) && confirmation) {
        confirmation = { ...confirmation, submitting: false, error: result.error };
      } else {
        toastStore.error('Delete failed', result.error);
      }
      return;
    }

    selection = removeFromSelection(selection, ids);
    if (isOpen(key)) {
      confirmation = null;
    }
    if (current.kind === 'single') {
      toastStore.success('Job deleted');
    } else {
      reportBulkResult(ids.length, result.deletedCount);
    }
  }

  function cancelDelete() {
    if (confirmation && !confirmation.submitting) {
      confirmation = null;
    }
  }

  const stopRemovalListener = jobStore.onJobsRemoved((ids) => {
    const removed = new Set(ids);
    selection = removeFromSelection(selection, ids);
    // A pending response could add a removed job back.
    if (selectionRequest) {
      selectionRequest = null;
      selectingMatching = false;
      toastStore.info('Selection canceled', 'Jobs were deleted while selecting. Try again.');
    }
    if (
      confirmation &&
      !confirmation.submitting &&
      confirmation.records.some((record) => removed.has(record.id))
    ) {
      confirmation = null;
      toastStore.info(
        'Delete canceled',
        'A job in this confirmation was deleted elsewhere. Review the selection and try again.',
      );
    }
  });

  onDestroy(() => {
    destroyed = true;
    stopRemovalListener();
    invalidateActions();
  });

  beforeNavigate((navigation) => {
    if (navigation.willUnload) {
      return;
    }
    filterBar?.cancelPendingSearch();
    invalidateActions();
    jobStore.invalidateView();
    navigation.complete.catch(() => {
      if (!destroyed) {
        jobStore.recoverView();
      }
    });
  });

  // A navigation that did not re-run load (same URL) never seeds.
  afterNavigate(() => {
    if (jobStore.listNavigating) {
      jobStore.recoverView();
    }
  });

  // Re-seeds on mount and on any real navigation to /jobs (load re-runs);
  // replaceState from applyView does not re-run load, so it never lands here.
  $effect(() => {
    const seed = {
      jobs: initialJobs,
      total: initialTotal,
      facets: initialFacets,
      view: initialView,
      filters: initialFilters,
      success: initialSuccess,
      error: initialError,
    };
    untrack(() => {
      filterBar?.cancelPendingSearch();
      invalidateActions();
      selection = new Map();
      // The server resolved custom dates in its own timezone, so those rows
      // cannot back a selection. Refetch in ours before becoming ready.
      const custom = hasCustomDateRange(seed.view);
      const filters = custom || !seed.filters ? viewToFilters(seed.view) : seed.filters;
      jobStore.initializeWithJobs(
        seed.jobs,
        seed.total,
        toListParams(seed.view, filters),
        seed.facets,
        {
          ready: seed.success && !custom,
          error: seed.success || custom ? null : (seed.error ?? 'Failed to load jobs.'),
        },
      );
      if (custom) {
        void jobStore.loadListPage(true);
      }
    });
  });
</script>

<div class="data-list">
  <!-- Header -->
  <div class="data-list-header">
    <div class="mb-3 flex items-center justify-between">
      <h2>
        {jobsHeaderLabel}
        {#if hasSelection}
          <span class="text-sm text-muted-foreground">
            ({selectedCount.toLocaleString()} selected{absentCount > 0
              ? `, ${absentCount.toLocaleString()} not in the loaded rows`
              : ''})
          </span>
        {/if}
      </h2>
      {#if jobStore.listLoading}
        <span
          class="text-sm text-muted-foreground"
          aria-live="polite">Loading…</span
        >
      {/if}
    </div>

    <JobsFilterBar
      bind:this={filterBar}
      bind:searchPending
      {view}
      {filterOptions}
      {retryableCount}
      {isFiltered}
      onChange={applyView}
      onClear={clearFilters}
      onSearchStart={invalidateActions}
    />

    <!-- Statistics -->
    <div class="mb-4 grid grid-cols-3 gap-3 lg:grid-cols-7">
      <!-- waiting card -->
      <button
        onclick={() => toggleStatus('waiting')}
        class={`cursor-pointer rounded-surface border px-3 py-1.5 text-foreground ${
          view.statuses.includes('waiting')
            ? 'border-warning bg-warning/10'
            : 'bg-surface-elevated border-strong hover:border-warning hover:bg-warning-hover/10'
        }`}
      >
        <div class="flex items-center justify-center gap-2">
          <div class="h-2 w-2 rounded-full bg-warning"></div>
          <span class="text-base font-medium text-accent-foreground">Waiting</span>
        </div>
        <div class="mt-1 flex justify-center text-xl font-semibold text-primary">
          {statusCounts.waiting}
        </div>
      </button>

      <!-- running card -->
      <button
        onclick={() => toggleStatus('running')}
        class={`cursor-pointer rounded-surface border px-3 py-1.5 text-foreground ${
          view.statuses.includes('running')
            ? 'border-info bg-info/10'
            : 'bg-surface-elevated border-strong hover:border-info hover:bg-info-hover/10'
        }`}
      >
        <div class="flex items-center justify-center gap-2">
          <div class="h-2 w-2 rounded-full bg-info"></div>
          <span class="text-base font-medium text-accent-foreground">Running</span>
        </div>
        <div class="mt-1 flex justify-center text-xl font-semibold text-primary">
          {statusCounts.running}
        </div>
      </button>

      <!-- success card -->
      <button
        onclick={() => toggleStatus('success')}
        class={`cursor-pointer rounded-surface border px-3 py-1.5 text-foreground ${
          view.statuses.includes('success')
            ? 'border-success bg-success/10'
            : 'bg-surface-elevated border-strong hover:border-success hover:bg-success-hover/10'
        }`}
      >
        <div class="flex items-center justify-center gap-2">
          <div class="h-2 w-2 rounded-full bg-success"></div>
          <span class="text-base font-medium text-accent-foreground">Success</span>
        </div>
        <div class="mt-1 flex justify-center text-xl font-semibold text-primary">
          {statusCounts.success}
        </div>
      </button>

      <!-- skips card -->
      <button
        onclick={() => toggleStatus('no_action')}
        class={`cursor-pointer rounded-surface border px-3 py-1.5 text-foreground ${
          view.statuses.includes('no_action')
            ? 'border-warning bg-warning/10'
            : 'bg-surface-elevated border-strong hover:border-warning hover:bg-warning-hover/10'
        }`}
      >
        <div class="flex items-center justify-center gap-2">
          <div class="h-2 w-2 rounded-full bg-warning"></div>
          <span class="text-base font-medium text-accent-foreground">Skipped</span>
        </div>
        <div class="mt-1 flex justify-center text-xl font-semibold text-primary">
          {statusCounts.no_action}
        </div>
      </button>

      <!-- error card -->
      <button
        onclick={() => toggleStatus('error')}
        class={`cursor-pointer rounded-surface border px-3 py-1.5 text-foreground ${
          view.statuses.includes('error')
            ? 'border-error bg-error/10'
            : 'bg-surface-elevated border-strong hover:border-error hover:bg-error-hover/10'
        }`}
      >
        <div class="flex items-center justify-center gap-2">
          <div class="h-2 w-2 rounded-full bg-error"></div>
          <span class="text-base font-medium text-accent-foreground">Errors</span>
        </div>
        <div class="mt-1 flex justify-center text-xl font-semibold text-primary">
          {statusCounts.error}
        </div>
      </button>

      <!-- totalDownloads card -->
      <div class="data-list-stats">
        <div class="flex items-center justify-center gap-2">
          <Icon
            iconName="download-arrow"
            size={18}
            class="-mx-1 align-middle text-success"
          />
          <span class="text-base font-medium text-accent-foreground">Downloads</span>
        </div>
        <div class="mt-1 flex justify-center text-xl font-semibold text-primary">
          {jobStore.totalDownloads}
        </div>
      </div>

      <!-- totalSkips card -->
      <div class="data-list-stats">
        <div class="flex items-center justify-center gap-2">
          <Icon
            iconName="no-circle"
            size={16}
            class="align-middle text-warning"
          />
          <span class="text-base font-medium text-accent-foreground">Skipped</span>
        </div>
        <div class="mt-1 flex justify-center text-xl font-semibold text-primary">
          {jobStore.totalSkips}
        </div>
      </div>
    </div>

    <!-- Controls -->
    <div class="data-list-controls">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex flex-wrap items-center gap-2">
          <label
            class="flex items-center gap-1.5 text-sm whitespace-nowrap text-foreground {canAct &&
            jobs.length > 0
              ? 'cursor-pointer'
              : 'cursor-not-allowed opacity-60'}"
          >
            <input
              type="checkbox"
              class="h-4 w-4 accent-primary"
              checked={loadedSelected}
              disabled={!canAct || jobs.length === 0}
              onchange={toggleLoaded}
            />
            Loaded rows
          </label>

          <Button
            variant="outline-primary"
            size="sm"
            onclick={selectAllMatching}
            disabled={!canAct || selectingMatching || jobStore.listTotal === 0}
            loading={selectingMatching}
          >
            {isFiltered ? 'Select all matching jobs' : 'Select all jobs'}
          </Button>

          {#if hasSelection}
            <Button
              variant="outline-primary"
              size="sm"
              onclick={clearSelection}
            >
              Clear selection
            </Button>
            <Button
              name="Delete Selected Jobs"
              onclick={deleteSelectedJobs}
              aria-label="Delete Selected Jobs"
              variant="outline-danger"
              size="sm"
              disabled={!canAct}
            >
              Delete {plural(selectedCount, 'selected job')}
            </Button>
          {/if}
        </div>

        <div class="flex items-center gap-3">
          <Tooltip content={`Sort ${sortNewestFirst ? 'oldest' : 'newest'} first`}>
            <Button
              onclick={toggleSort}
              aria-label={`Sort ${sortNewestFirst ? 'oldest' : 'newest'} first`}
              disabled={jobs.length === 0}
              variant="outline-primary"
              size="sm"
              title=""
            >
              <Icon
                iconName="sort"
                size={20}
                class={`${sortNewestFirst ? '' : 'rotate-180'}`}
              />
            </Button>
          </Tooltip>
          <Tooltip content={`Sort by date, ${sortNewestFirst ? 'newest' : 'oldest'} first`}>
            <Button
              onclick={() => setSortBy('time')}
              aria-label={`Sort by date, ${sortNewestFirst ? 'newest' : 'oldest'} first`}
              disabled={jobs.length === 0}
              variant={`${view.sort === 'time' ? 'primary' : 'outline-primary'}`}
              size="sm"
              title=""
            >
              <Icon
                iconName="date"
                class="h-5 w-5"
              />
            </Button>
          </Tooltip>
          <Tooltip content={`Sort by downloads, ${sortNewestFirst ? 'most' : 'fewest'} first`}>
            <Button
              onclick={() => setSortBy('downloads')}
              aria-label={`Sort by downloads, ${sortNewestFirst ? 'most' : 'fewest'} first`}
              disabled={jobs.length === 0}
              variant={`${view.sort === 'downloads' ? 'primary' : 'outline-primary'}`}
              size="sm"
              title=""
            >
              <Icon
                iconName="download-arrow"
                class="h-5 w-5"
              />
            </Button>
          </Tooltip>
        </div>

        <div class="flex items-center gap-2 sm:ml-auto">
          {#if retryableCount > 0}
            <Button
              name="Retry All Failed Jobs"
              onclick={retryAllFailedJobs}
              aria-label={isFiltered ? 'Retry Matching Failed Jobs' : 'Retry All Failed Jobs'}
              variant="outline-primary"
              size="sm"
              disabled={retryingFailedJobs || !canAct}
            >
              {#if retryingFailedJobs}
                Retrying...
              {:else if isFiltered}
                Retry {retryableCount} Matching Failed
              {:else}
                Retry All Failed
              {/if}
            </Button>
          {/if}
        </div>
      </div>
    </div>
  </div>

  {#if jobStore.listError}
    <div
      class="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-surface border border-error bg-error/10 px-4 py-3 text-sm text-foreground"
      role="alert"
    >
      <span>
        {jobStore.listError}
        {#if jobs.length > 0}
          The rows below may be out of date and cannot be selected.
        {/if}
      </span>
      <Button
        variant="outline-primary"
        size="sm"
        onclick={() => jobStore.loadListPage(true)}
        loading={jobStore.listLoading}
      >
        Retry
      </Button>
    </div>
  {/if}

  <!-- Job list -->
  <div
    class="mt-2 overflow-y-auto transition-opacity"
    class:opacity-60={!listReady}
    aria-busy={!listReady}
  >
    {#if jobs.length === 0}
      <div class="p-8 text-center text-foreground">
        {isFiltered ? 'No jobs match these filters' : 'No jobs to display'}
      </div>
    {:else}
      {#each jobs as job (job.id)}
        <div class="data-list-item mt-2 flex items-center justify-between">
          <div class="flex min-w-0 flex-1 items-center gap-3">
            <Toggle
              checked={selection.has(job.id)}
              disabled={!selection.has(job.id) && (!canAct || atCap)}
              onchange={() => toggleJobSelection(job)}
              variant="primary"
              size="default"
              ariaLabel={`Select job ${job.url}`}
            />
            <button
              onclick={() => handleJobClick(job)}
              class="flex min-w-0 flex-1 cursor-pointer flex-col text-left"
              aria-label={`View details for job ${job.url}`}
            >
              <div class="flex-grow">
                <div class="mb-1 flex items-center gap-2">
                  <!-- status circle -->
                  <div
                    class={`h-3 w-3 cursor-help rounded-full transition-transform hover:scale-125 ${getStatusColor(job.status, { emphasized: true })}`}
                    onmouseenter={(e) => showTooltip(e, getStatusTooltip(job))}
                    onmouseleave={hideTooltip}
                    role="tooltip"
                    aria-label={getStatusTooltip(job)}
                  ></div>
                  <!-- Job status text -->
                  <span class="text-sm font-medium text-primary">
                    {#if getStatusText(job.status) === 'Skips'}
                      <span class="text-warning"> Skipped </span>
                    {:else}
                      <span
                        class:text-foreground={getStatusText(job.status) === 'Running'}
                        class:text-warning={getStatusText(job.status) === 'Waiting'}
                        class:text-success={getStatusText(job.status) === 'Success'}
                        class:text-error={getStatusText(job.status) === 'Error'}
                      >
                        {getStatusText(job.status)}
                      </span>
                    {/if}
                  </span>

                  <!-- Show download/skip counts for completed jobs -->
                  {#if job.status === 'success' || job.status === 'no_action'}
                    <span class="text-xs">
                      {#if job.downloadCount > 0}
                        <span class="text-success">
                          <Icon
                            iconName="download-arrow"
                            size={18}
                            class="inline -translate-y-px"
                          />{job.downloadCount}
                        </span>
                      {/if}
                      {#if job.skipCount > 0}
                        <span class="text-warning">
                          <Icon
                            iconName="no-circle"
                            size={14}
                            class="inline -translate-y-px"
                          />{job.skipCount}
                        </span>
                      {/if}
                    </span>
                  {/if}

                  <span class="text-xs text-muted-foreground">
                    {formatDuration(job.startTime, job.endTime)}
                  </span>

                  {#if job.retriedByJobId}
                    <span class="text-xs text-muted-foreground">Retried</span>
                  {:else if job.retryOfJobId}
                    <span class="text-xs text-muted-foreground">Retry</span>
                  {/if}
                </div>
                <p class="truncate text-sm text-foreground">
                  {job.url}
                </p>
              </div>

              <span class="mt-2 text-xs text-muted-foreground">
                {job.status === 'waiting' ? 'Queued' : 'Started'}: {new Date(
                  job.startTime,
                ).toLocaleString()}
                {#if job.endTime}
                  | Ended: {new Date(job.endTime).toLocaleString()}
                {/if}
              </span>
            </button>
          </div>
          {#if hostOf(job.url)}
            {@const host = hostOf(job.url)}
            <Tooltip content={`Show only jobs matching ${host}`}>
              <button
                type="button"
                class="hidden max-w-40 flex-shrink-0 cursor-pointer truncate text-xs text-muted-foreground hover:text-primary hover:underline sm:inline"
                aria-label={`Show only jobs matching ${host}`}
                onclick={() => applyView({ q: host ?? '' })}
              >
                {host}
              </button>
            </Tooltip>
          {/if}
          {#if job.source === 'api_key'}
            <div class="ml-2 flex flex-shrink-0 items-center gap-1.5">
              <Chip
                label="API key"
                variant="outline-info"
                size="sm"
              />
              {#if job.sourceKeyName}
                <span class="max-w-32 truncate text-xs text-muted-foreground">
                  {job.sourceKeyName}
                </span>
              {/if}
            </div>
          {/if}
          {#if job.origin}
            <div class="ml-2 flex flex-shrink-0 items-center gap-1.5">
              <Chip
                label="Scheduled"
                variant="outline-info"
                size="sm"
              />
              {#if job.origin.scheduleId !== null}
                <a
                  href={resolve('/schedules')}
                  class="max-w-32 truncate text-xs text-primary hover:underline"
                >
                  {job.origin.scheduleName}
                </a>
              {:else}
                <span class="max-w-32 truncate text-xs text-muted-foreground">
                  {job.origin.scheduleName}
                </span>
              {/if}
            </div>
          {/if}
          <button
            onclick={(e) => deleteJob(e, job)}
            class="ml-4 cursor-pointer rounded-control p-1 text-error transition-colors hover:bg-error/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            title="Delete job"
            aria-label={`Delete job ${job.url}`}
            disabled={!canAct}
          >
            <Icon
              iconName="delete"
              size={20}
            />
          </button>
        </div>
      {/each}
    {/if}
  </div>

  <!-- Pagination -->
  {#if jobs.length > 0}
    <div class="mt-4 flex flex-col items-center gap-2 pb-2">
      <span class="text-xs text-muted-foreground">
        Showing {jobs.length} of {jobStore.listTotal}
      </span>
      {#if jobStore.hasMoreListJobs}
        <Button
          variant="outline-primary"
          size="sm"
          onclick={() => jobStore.loadMore()}
          loading={jobStore.listLoadingMore}
          disabled={!listReady}
        >
          Load more
        </Button>
      {/if}
      {#if jobStore.loadMoreError}
        <span
          class="text-xs text-error"
          role="alert">{jobStore.loadMoreError}</span
        >
      {/if}
    </div>
  {/if}
</div>

<!-- Tooltip -->
{#if tooltip.visible}
  <div
    class="pointer-events-none fixed z-50 rounded-overlay bg-surface-elevated px-2 py-1 text-xs whitespace-nowrap text-foreground shadow-floating border-strong"
    style:left="{tooltip.x + 10}px"
    style:top="{tooltip.y - 30}px"
    transition:fade={{ duration: 150 }}
  >
    {tooltip.text}
  </div>
{/if}

<ConfirmModal
  show={confirmation !== null}
  title={confirmation?.kind === 'single'
    ? 'Delete job?'
    : `Delete ${plural(confirmation?.records.length ?? 0, 'selected job')}?`}
  confirmText={confirmation?.kind === 'single'
    ? 'Delete job'
    : `Delete ${plural(confirmation?.records.length ?? 0, 'job')}`}
  cancelText="Cancel"
  confirmVariant="outline-danger"
  confirmLoading={confirmation?.submitting ?? false}
  size="lg"
  onConfirm={confirmDelete}
  onCancel={cancelDelete}
>
  {#if confirmation}
    {#key confirmation.key}
      <JobsDeleteReview
        records={confirmation.records}
        error={confirmation.error}
      />
    {/key}
  {/if}
</ConfirmModal>
