<!--
  The history page's pinned item: the headline at the playhead's day. Line 1 the homes completed
  in the 12 months to it; line 2 those removed in them and those under way and stalled on it.
  From sm both lines show as text. Below sm line 1 is a button and line 2 opens under it on a tap
  (Escape or a press elsewhere closes it). `at` null: the figures are not in yet, and the box
  keeps its place. No live region: the figures change every frame while playing.
-->
<script lang="ts">
  import { headerOverlay } from '$lib/shell/header-actions.svelte';
  import { SURFACE_POP } from '$lib/shell/ui';
  import type { HeadlineAt } from '../count';
  import { HEADLINE } from '../copy';

  interface Props {
    at: HeadlineAt | null;
  }
  let { at }: Props = $props();

  const uid = $props.id();
  const restId = `${uid}-rest`;
  let open = $state(false);
  let button = $state<HTMLButtonElement>();
  let root = $state<HTMLElement>();

  const first = $derived(at ? HEADLINE.completed(at.completed) : '');
  const rest = $derived(at ? HEADLINE.rest(at.removed, at.underWay, at.stalled) : '');

  const openOnly = headerOverlay(restId, () => (open = false));

  function toggle(): void {
    open = !open;
    if (open) openOnly();
  }

  function onkeydown(e: KeyboardEvent): void {
    if (!open || e.key !== 'Escape' || e.defaultPrevented) return;
    open = false;
    button?.focus();
  }

  function onpointerdown(e: PointerEvent): void {
    const t = e.target as Node | null;
    if (open && t && !root?.contains(t)) open = false;
  }
</script>

<svelte:window {onkeydown} {onpointerdown} />

<span bind:this={root} class="relative inline-flex min-w-0" data-testid="history-headline">
  <!-- Before the figures are in, the box keeps its place unseen: no empty frame in the bar. -->
  <span
    class="flex min-h-6 min-w-0 flex-col justify-center rounded-md border px-2 text-sm leading-tight font-semibold text-ink tabular-nums dark:text-ink-dark {at
      ? 'border-gray-300 bg-surface dark:border-gray-600 dark:bg-surface-dark'
      : 'border-transparent'}"
  >
    {#if at}
      <span class="whitespace-nowrap max-sm:hidden" data-testid="history-headline-first">
        {first}
      </span>
      <span
        class="text-xs font-medium whitespace-nowrap text-ink-muted max-sm:hidden dark:text-ink-dark-muted"
        data-testid="history-headline-rest"
      >
        {rest}
      </span>
      <button
        bind:this={button}
        type="button"
        class="min-h-6 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:hidden dark:focus-visible:outline-accent-dark"
        aria-expanded={open}
        aria-controls={restId}
        data-testid="history-headline-toggle"
        onclick={toggle}
      >
        {first}
      </button>
    {:else}
      <span class="invisible whitespace-nowrap">{HEADLINE.completed(0)}</span>
    {/if}
  </span>
  <span
    id={restId}
    class={open && at
      ? `absolute top-full left-0 z-40 mt-1 whitespace-nowrap sm:hidden ${SURFACE_POP}`
      : 'hidden'}
    data-testid="history-headline-more"
  >
    {rest}
  </span>
</span>
