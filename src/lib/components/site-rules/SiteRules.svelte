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
  import { untrack } from 'svelte';
  import { Button, Chip, Modal, Toggle, Tooltip, Spinner } from '$lib/components/ui';
  import { Icon } from '$lib/components/index';
  import optionsData from '$lib/assets/options.json';
  import type { Option, OptionsData } from '$lib/types/options';
  import type { GalleryDlMode } from '$lib/types/gallery-dl-mode';
  import type { SiteConfig } from '$lib/server/siteConfigManager';
  import { getOptionCapability, initialOptionValue } from '$lib/utils/commandOptions';

  const typedOptionsData = optionsData as OptionsData;

  interface Props {
    show?: boolean;
    config?: SiteConfig | null;
    supportedSites?: Array<{ name: string; url: string }>;
    galleryDlMode?: GalleryDlMode;
    prohibitedOptionIds?: readonly string[];
    onSave: (config: Partial<SiteConfig>) => Promise<void>;
    onCancel: () => void;
  }

  const {
    show = false,
    config = null,
    supportedSites = [],
    galleryDlMode = 'restricted',
    prohibitedOptionIds = [],
    onSave,
    onCancel,
  }: Props = $props();

  const FORM_ID = 'site-rule-form';

  const formData = $state({
    site_pattern: '',
    display_name: '',
    cli_options: new Map<string, string | number | boolean>(),
    is_default: false,
    enabled: true,
  });

  let isSubmitting = $state(false);
  let errors = $state<Record<string, string>>({});
  const prohibitedOptionIdSet = $derived(new Set(prohibitedOptionIds));

  function seedForm() {
    errors = {};
    formData.site_pattern = config?.site_pattern ?? '';
    formData.display_name = config?.display_name ?? '';
    formData.cli_options = new Map(config?.cli_options ?? []);
    formData.is_default = config?.is_default ?? false;
    formData.enabled = config?.enabled !== false;
  }

  $effect(() => {
    if (show) {
      untrack(seedForm);
    }
  });

  // Watch for site selection from dropdown
  $effect(() => {
    const site = supportedSites.find((s) => s.url === formData.site_pattern);
    if (site) {
      try {
        const url = new URL(site.url);
        if (formData.site_pattern !== url.hostname) {
          formData.site_pattern = url.hostname;
        }
        formData.display_name = site.name;
      } catch {
        formData.display_name = site.name;
      }
    }
  });

  function toggleOption(option: Option) {
    if (formData.cli_options.has(option.id)) {
      formData.cli_options.delete(option.id);
      formData.cli_options = new Map(formData.cli_options);
      return;
    }

    if (!getOptionCapability(galleryDlMode, prohibitedOptionIdSet.has(option.id), false).canAdd) {
      return;
    }

    formData.cli_options.set(option.id, initialOptionValue(option));
    formData.cli_options = new Map(formData.cli_options);
  }

  function updateOptionValue(optionId: string, value: string | number | boolean) {
    if (
      !getOptionCapability(
        galleryDlMode,
        prohibitedOptionIdSet.has(optionId),
        formData.cli_options.has(optionId),
      ).canEdit
    ) {
      return;
    }

    formData.cli_options.set(optionId, value);
    formData.cli_options = new Map(formData.cli_options);
  }

  function handleOptionInputChange(event: Event, optionId: string, type: 'string' | 'number') {
    const target = event.target as HTMLInputElement;
    const value = type === 'number' && target.value !== '' ? Number(target.value) : target.value;
    updateOptionValue(optionId, value);
  }

  async function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    errors = {};

    // Validation
    if (!formData.site_pattern.trim()) {
      errors.site_pattern = 'Site pattern is required';
    }
    if (!formData.display_name.trim()) {
      errors.display_name = 'Display name is required';
    }

    if (Object.keys(errors).length > 0) {
      return;
    }

    isSubmitting = true;
    try {
      await onSave({
        site_pattern: formData.site_pattern,
        display_name: formData.display_name,
        cli_options: Array.from(formData.cli_options.entries()),
        is_default: formData.is_default,
        enabled: formData.enabled,
      });
    } finally {
      isSubmitting = false;
    }
  }
</script>

<Modal
  {show}
  size="xl"
  onClose={onCancel}
>
  {#snippet header()}
    <div class="border-b-strong px-6 py-4 pr-14">
      <h2 class="cursor-default text-xl font-bold text-primary">
        {config ? 'Edit' : 'Add'} site rule
      </h2>
    </div>
  {/snippet}

  <form
    id={FORM_ID}
    onsubmit={handleSubmit}
    class="space-y-6 p-6"
  >
    <div>
      <div class="mb-2 flex items-center gap-1.5">
        <label
          for="site_pattern"
          class="block text-sm font-medium text-foreground"
        >
          Site Pattern
        </label>
        <Tooltip
          placement="top"
          maxWidth="32rem"
          class="!min-w-80 bg-surface-elevated !whitespace-normal"
        >
          {#snippet tooltipContent()}
            <div class="space-y-2">
              <div class="text-sm opacity-90">
                <p class="mt-1 cursor-default text-sm text-muted-foreground">
                  Select from <b class="text-primary">{supportedSites.length}</b> supported sites or
                  enter custom pattern
                  <br />- * for all sites
                  <br />- *.domain.com
                </p>
              </div>
            </div>
          {/snippet}
          <Icon
            iconName="question"
            size={20}
            class="text-primary"
          />
        </Tooltip>
      </div>
      <input
        list="supportedSites"
        id="site_pattern"
        name="site_pattern"
        bind:value={formData.site_pattern}
        placeholder="Type site name, or enter pattern like *.youtube.com, twitter.com, or *"
        class="form-input"
        class:border-error={errors.site_pattern}
        class:bg-input-invalid={errors.site_pattern}
        autocomplete="off"
      />
      <datalist id="supportedSites">
        {#each supportedSites as site (site.url)}
          <option value={site.url}>{site.name} - {site.url}</option>
        {/each}
      </datalist>
      {#if errors.site_pattern}
        <p class="mt-1 text-sm text-error">{errors.site_pattern}</p>
      {/if}
    </div>

    <div>
      <label
        for="display_name"
        class="mb-2 block text-sm font-medium text-foreground"
      >
        Display Name
      </label>
      <input
        id="display_name"
        type="text"
        bind:value={formData.display_name}
        placeholder="YouTube, Twitter, etc."
        class="form-input {errors.display_name ? 'border-error bg-input-invalid' : ''}"
      />
      {#if errors.display_name}
        <p class="mt-1 text-sm text-error">{errors.display_name}</p>
      {/if}
    </div>

    <!-- Enable rule -->
    <div class="space-y-4">
      <label
        for="enabled"
        class="cursor-pointer"
      >
        <div class="flex items-center justify-between rounded-surface border bg-surface p-3">
          <span class="font-medium text-foreground">
            Rule {formData.enabled ? 'Enabled' : 'Disabled'}
          </span>
          <div class="relative ml-4 inline-block h-4 w-[26px]">
            <Toggle
              id="enabled"
              bind:checked={formData.enabled}
              size="sm"
              variant="primary"
            />
          </div>
        </div>
      </label>
    </div>

    <!-- CLI Options Selection -->
    <div>
      <h3 class="mb-4 cursor-default text-lg font-medium text-foreground">CLI Options</h3>
      <div class="rounded-surface border bg-surface p-4">
        {#each Object.entries(typedOptionsData) as [_categoryKey, category] (_categoryKey)}
          <details class="mb-4">
            <summary class="cursor-pointer font-medium text-foreground hover:text-primary">
              {category.title}
            </summary>
            <div class="mt-2 space-y-2">
              {#each category.options as option (option.id)}
                {@const isSelected = formData.cli_options.has(option.id)}
                {@const capability = getOptionCapability(
                  galleryDlMode,
                  prohibitedOptionIdSet.has(option.id),
                  isSelected,
                )}
                <div class="flex items-start gap-2 rounded-surface bg-surface-elevated p-2">
                  <!-- slider -->
                  <div class="relative inline-block h-4 w-[26px]">
                    <Toggle
                      id="option-{option.id}"
                      checked={isSelected}
                      disabled={!capability.canAdd && !capability.canRemove}
                      onchange={() => toggleOption(option)}
                      ariaLabel={!capability.canAdd && !isSelected
                        ? `${option.command}. Requires Unrestricted mode.`
                        : option.command}
                      variant="primary"
                      size="sm"
                    />
                  </div>

                  <!-- Label and description -->
                  <div class="flex-1">
                    <label
                      for="option-{option.id}"
                      class="cursor-pointer font-medium text-foreground"
                    >
                      {option.command}
                    </label>
                    <p class="text-sm text-muted-foreground">
                      {option.description}
                    </p>
                    {#if prohibitedOptionIdSet.has(option.id) && galleryDlMode === 'restricted'}
                      <p
                        id="site-rule-option-{option.id}-restricted"
                        class="mt-1 text-xs text-warning"
                      >
                        Requires Unrestricted mode.
                      </p>
                    {/if}
                  </div>

                  <!-- Input fields -->
                  <div class="w-48 flex-shrink-0 text-right">
                    <!-- Option value input for non-boolean options -->
                    {#if formData.cli_options.has(option.id) && option.type !== 'boolean'}
                      {#if option.type === 'string'}
                        <input
                          type={option.sensitive ? 'password' : 'text'}
                          autocomplete={option.sensitive ? 'new-password' : 'off'}
                          value={formData.cli_options.get(option.id) ?? ''}
                          oninput={(e) => handleOptionInputChange(e, option.id, 'string')}
                          placeholder="Enter value..."
                          disabled={!capability.canEdit}
                          aria-describedby={!capability.canEdit
                            ? `site-rule-option-${option.id}-restricted`
                            : undefined}
                          class="form-input w-full px-2 py-1 text-sm"
                        />
                      {:else if option.type === 'number'}
                        <input
                          type="number"
                          value={formData.cli_options.get(option.id) ?? ''}
                          oninput={(e) => handleOptionInputChange(e, option.id, 'number')}
                          placeholder="Enter number..."
                          disabled={!capability.canEdit}
                          aria-describedby={!capability.canEdit
                            ? `site-rule-option-${option.id}-restricted`
                            : undefined}
                          class="form-input w-full px-2 py-1 text-sm"
                        />
                      {:else if option.type === 'range'}
                        <input
                          type="text"
                          value={formData.cli_options.get(option.id) ?? ''}
                          oninput={(e) => handleOptionInputChange(e, option.id, 'string')}
                          placeholder={option.placeholder}
                          disabled={!capability.canEdit}
                          aria-describedby={!capability.canEdit
                            ? `site-rule-option-${option.id}-restricted`
                            : undefined}
                          class="form-input w-full px-2 py-1 text-sm"
                        />
                      {/if}
                    {/if}

                    <!-- Show value for boolean options when enabled -->
                    {#if formData.cli_options.has(option.id) && option.type === 'boolean'}
                      <Chip
                        label="Enabled"
                        size="sm"
                        variant="outline-primary"
                      />
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          </details>
        {/each}
      </div>
    </div>
  </form>

  {#snippet footer()}
    <div class="flex items-center justify-end gap-3 border-t-strong px-6 py-4">
      <Button
        type="button"
        onclick={onCancel}
        variant="default">Cancel</Button
      >
      <Button
        type="submit"
        form={FORM_ID}
        disabled={isSubmitting}
        variant="primary"
      >
        {#if isSubmitting}
          <Spinner
            size={16}
            class="mr-2"
          />
          Saving...
        {:else}
          Save rule
        {/if}
      </Button>
    </div>
  {/snippet}
</Modal>
