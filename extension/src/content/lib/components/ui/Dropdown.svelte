<!--
  - Copyright (C) 2025 jsouthgb
  -
  - This file is part of gdluxx.
  -
  - gdluxx is free software; you can redistribute it and/or modify
  - it under the terms of the GNU General Public License version 2 (GPL-2.0),
  - as published by the Free Software Foundation.
  -->

<script
  lang="ts"
  module
>
  export type DropdownOption<T = string> = {
    value: T;
    label: string;
    disabled?: boolean;
  };
</script>

<script lang="ts">
  import Icon from './Icon.svelte';
  import { pushEscapeLayer } from '#utils/escapeLayers';
  import { getFocusedElement } from '#utils/focus';

  type BaseButtonVariant =
    | 'primary'
    | 'secondary'
    | 'accent'
    | 'neutral'
    | 'ghost'
    | 'link'
    | 'info'
    | 'success'
    | 'warning'
    | 'error';

  type OutlineButtonVariant = `${BaseButtonVariant}-outline`;
  type ButtonVariant = BaseButtonVariant | OutlineButtonVariant;

  interface DropdownProps<T = string> {
    options: DropdownOption<T>[];
    selected: T;
    onSelect: (value: T) => void;
    placeholder?: string;
    width?: string;
    size?: 'xs' | 'sm' | 'md' | 'lg';
    variant?: ButtonVariant;
    outline?: boolean;
    disabled?: boolean;
    class?: string;
  }

  let {
    options,
    selected,
    onSelect,
    placeholder = 'Select...',
    width = 'w-full',
    size = 'sm',
    variant,
    outline = false,
    disabled = false,
    class: className = '',
  }: DropdownProps = $props();

  let detailsRef = $state<HTMLDetailsElement | null>(null);
  let isOpen = $state(false);

  const listboxId = $derived(`dropdown-listbox-${Math.random().toString(36).slice(2, 11)}`);

  const selectedOption = $derived(options.find((opt) => opt.value === selected));

  const resolvedVariant = $derived(() => {
    if (!variant) return undefined;
    if (variant.endsWith('-outline')) {
      return variant.replace('-outline', '') as BaseButtonVariant;
    }
    return variant as BaseButtonVariant;
  });

  const isOutline = $derived(outline || (variant && variant.endsWith('-outline')));

  const isCustomWidth = $derived(
    width.includes('px') || width.includes('rem') || width.includes('%'),
  );

  function closeAndRefocus() {
    if (!detailsRef) return;
    detailsRef.open = false;
    isOpen = false;
    detailsRef.querySelector('summary')?.focus();
  }

  function handleSelect(value: typeof selected) {
    if (disabled) return;
    onSelect(value);
    closeAndRefocus();
  }

  function handleKeydown(event: KeyboardEvent) {
    if (disabled || !detailsRef) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;

    event.preventDefault();
    const items = Array.from(
      detailsRef.querySelectorAll<HTMLButtonElement>('button[role="option"]:not(:disabled)'),
    );

    if (!detailsRef.open) {
      detailsRef.open = true;
      const current = items.find((item) => item.getAttribute('aria-selected') === 'true');
      (current ?? items[0])?.focus();
      return;
    }

    const activeIndex = items.findIndex((item) => item === getFocusedElement(item));
    const nextIndex =
      event.key === 'ArrowDown'
        ? (activeIndex + 1) % items.length
        : (activeIndex > 0 ? activeIndex : items.length) - 1;
    items[nextIndex]?.focus();
  }

  $effect(() => {
    if (!isOpen) return;
    return pushEscapeLayer(closeAndRefocus);
  });

  $effect(() => {
    if (!isOpen || !detailsRef) return;

    function handleClickOutside(event: Event) {
      if (detailsRef && !detailsRef.contains(event.target as Node)) {
        detailsRef.open = false;
        isOpen = false;
      }
    }

    const shadowRoot = detailsRef.getRootNode();
    const eventTarget = shadowRoot instanceof ShadowRoot ? shadowRoot : document;

    const timeoutId = setTimeout(() => {
      eventTarget.addEventListener('click', handleClickOutside, { capture: true });
    }, 10);

    return () => {
      clearTimeout(timeoutId);
      eventTarget.removeEventListener('click', handleClickOutside, { capture: true });
    };
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<details
  bind:this={detailsRef}
  class="dropdown {isCustomWidth ? '' : width}"
  class:opacity-50={disabled}
  style={isCustomWidth ? `width: ${width}` : ''}
  ontoggle={() => (isOpen = !!detailsRef?.open)}
  onkeydown={handleKeydown}
>
  <summary
    class="btn btn-{size} {resolvedVariant() ? `btn-${resolvedVariant()}` : ''} {isOutline
      ? 'btn-outline'
      : ''} w-full justify-between gap-2 {className}"
  >
    <span class="truncate">{selectedOption?.label ?? placeholder}</span>
    <Icon
      iconName="chevron-down"
      size={16}
      class="flex-shrink-0 transition-transform"
    />
  </summary>

  <ul
    id={listboxId}
    role="listbox"
    tabindex="-1"
    class="dropdown-content menu rounded-box bg-base-100 z-[9999] w-full p-2 shadow-lg"
  >
    {#each options as option (option.value)}
      <li class:disabled={option.disabled}>
        <button
          type="button"
          role="option"
          aria-selected={option.value === selected}
          class:active={option.value === selected}
          disabled={option.disabled}
          onclick={() => handleSelect(option.value)}
        >
          {option.label}
        </button>
      </li>
    {/each}
  </ul>
</details>
