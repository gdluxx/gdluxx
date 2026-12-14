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
  import { onDestroy } from 'svelte';
  import { Button } from '$lib/components/ui';
  import type { JobFilterOptions } from '$lib/types/jobs';
  import {
    formatSourceFilter,
    hasCustomDateRange,
    MAX_SEARCH_LENGTH,
    type DateRangePreset,
    type JobListView,
  } from '$lib/utils/jobFilters';

  interface Props {
    view: JobListView;
    filterOptions: JobFilterOptions;
    retryableCount: number;
    isFiltered: boolean;
    onChange: (patch: Partial<JobListView>) => void;
    onClear: () => void;
    /** True from the first keystroke until the debounced search commits or is canceled. */
    searchPending?: boolean;
    onSearchStart?: () => void;
  }

  /* eslint-disable prefer-const, no-useless-assignment */
  let {
    view,
    filterOptions,
    retryableCount,
    isFiltered,
    onChange,
    onClear,
    searchPending = $bindable(false),
    onSearchStart,
  }: Props = $props();
  /* eslint-enable prefer-const, no-useless-assignment */

  const SEARCH_DEBOUNCE_MS = 300;
  const RANGE_LABELS: Record<DateRangePreset, string> = {
    '24h': 'Last 24 hours',
    '7d': 'Last 7 days',
    '30d': 'Last 30 days',
  };

  // Overridden while typing. Snaps back when the committed q changes elsewhere
  // (Clear filters, navigation).
  let draft = $derived(view.q);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let customRangeOpen = $state(false);

  onDestroy(() => clearTimeout(debounceTimer));

  function onSearchInput(value: string) {
    draft = value;
    clearTimeout(debounceTimer);
    searchPending = true;
    onSearchStart?.();
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      searchPending = false;
      if (value.trim() !== view.q) {
        onChange({ q: value });
      }
    }, SEARCH_DEBOUNCE_MS);
  }

  /** Drops an uncommitted search so it cannot commit into another view. */
  export function cancelPendingSearch() {
    clearTimeout(debounceTimer);
    debounceTimer = undefined;
    searchPending = false;
    draft = view.q;
  }

  function clearSearch() {
    if (!draft && !view.q) {
      return;
    }
    cancelPendingSearch();
    draft = '';
    onChange({ q: '' });
  }

  const showCustomRange = $derived(customRangeOpen || hasCustomDateRange(view));
  const rangeValue = $derived(view.range ?? (showCustomRange ? 'custom' : ''));

  function onRangeChange(value: string) {
    if (value === 'custom') {
      customRangeOpen = true;
      onChange({ range: null });
      return;
    }
    customRangeOpen = false;
    onChange({
      range: value === '' ? null : (value as DateRangePreset),
      fromDate: null,
      toDate: null,
    });
  }

  const scheduleOptions = $derived(
    filterOptions.schedules.map((schedule) =>
      schedule.scheduleId === null
        ? {
            value: formatSourceFilter({ kind: 'schedule_name', scheduleName: schedule.name }),
            label: `${schedule.name} (deleted)`,
          }
        : {
            value: formatSourceFilter({ kind: 'schedule_id', scheduleId: schedule.scheduleId }),
            label: schedule.name,
          },
    ),
  );

  const keyOptions = $derived(
    filterOptions.apiKeys.map((key) => ({
      value: formatSourceFilter({ kind: 'key', keyId: key.keyId }),
      label: key.name,
    })),
  );

  // A bookmarked schedule or key may no longer have jobs, so it is missing
  // from the options. Keeping it selectable so the select shows what is applied.
  const orphanSource = $derived.by(() => {
    const source = view.source;
    if (!source || ['web', 'api_key', 'schedule', 'unknown'].includes(source)) {
      return null;
    }
    const known = [...scheduleOptions, ...keyOptions].some((option) => option.value === source);
    return known ? null : source;
  });
</script>

<div class="mb-4 flex flex-col gap-2.5">
  <div class="flex flex-col gap-2.5 lg:flex-row lg:items-center">
    <label
      class="flex flex-1 items-center gap-2 rounded-control border border-strong bg-surface px-3 py-2 focus-within:border-focus focus-within:ring-1 focus-within:ring-border-focus"
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        aria-hidden="true"
        class="flex-shrink-0 text-muted-foreground"
      >
        <circle
          cx="11"
          cy="11"
          r="7"
        ></circle>
        <path d="m20 20-3.5-3.5"></path>
      </svg>
      <input
        type="search"
        value={draft}
        maxlength={MAX_SEARCH_LENGTH}
        oninput={(event) => onSearchInput((event.target as HTMLInputElement).value)}
        onkeydown={(event) => event.key === 'Escape' && clearSearch()}
        placeholder="Search URLs… e.g. pixiv, artworks/1234"
        aria-label="Search job URLs"
        class="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
      {#if draft}
        <button
          type="button"
          class="cursor-pointer text-muted-foreground hover:text-foreground"
          aria-label="Clear search"
          onclick={clearSearch}
        >
          ✕
        </button>
      {/if}
    </label>

    <select
      class="form-select lg:w-44"
      aria-label="Date range"
      value={rangeValue}
      onchange={(event) => onRangeChange((event.target as HTMLSelectElement).value)}
    >
      <option value="">All time</option>
      {#each Object.entries(RANGE_LABELS) as [value, label] (value)}
        <option {value}>{label}</option>
      {/each}
      <option value="custom">Custom range…</option>
    </select>

    <select
      class="form-select lg:w-56"
      aria-label="Source"
      value={view.source ?? ''}
      onchange={(event) => onChange({ source: (event.target as HTMLSelectElement).value || null })}
    >
      <option value="">All sources</option>
      <option value="web">Web UI</option>
      <optgroup label="Schedules">
        <option value="schedule">All schedules</option>
        {#each scheduleOptions as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </optgroup>
      <optgroup label="API keys">
        <option value="api_key">All API keys</option>
        {#each keyOptions as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </optgroup>
      <option value="unknown">Unknown (older jobs)</option>
      {#if orphanSource}
        <option value={orphanSource}>{orphanSource}</option>
      {/if}
    </select>
  </div>

  <div class="flex flex-wrap items-center gap-2">
    {#if showCustomRange}
      <label class="flex items-center gap-1.5 text-sm text-muted-foreground">
        From
        <input
          type="date"
          class="form-input"
          value={view.fromDate ?? ''}
          max={view.toDate ?? undefined}
          onchange={(event) =>
            onChange({ fromDate: (event.target as HTMLInputElement).value || null })}
        />
      </label>
      <label class="flex items-center gap-1.5 text-sm text-muted-foreground">
        To
        <input
          type="date"
          class="form-input"
          value={view.toDate ?? ''}
          min={view.fromDate ?? undefined}
          onchange={(event) =>
            onChange({ toDate: (event.target as HTMLInputElement).value || null })}
        />
      </label>
    {/if}

    <button
      type="button"
      class="cursor-pointer rounded-pill border px-3 py-1 text-xs font-medium tabular-nums transition-colors {view.retryable
        ? 'border-primary bg-primary text-on-primary'
        : 'border-strong bg-surface text-foreground/80 hover:border-primary hover:text-foreground'}"
      aria-pressed={view.retryable}
      onclick={() => onChange({ retryable: !view.retryable })}
    >
      Retryable · {retryableCount}
    </button>

    {#if isFiltered}
      <Button
        variant="outline-primary"
        size="sm"
        onclick={() => {
          customRangeOpen = false;
          cancelPendingSearch();
          onClear();
        }}
      >
        Clear filters
      </Button>
    {/if}
  </div>
</div>
