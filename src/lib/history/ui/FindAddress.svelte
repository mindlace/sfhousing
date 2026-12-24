<!--
  Find an address (the keyboard's way to a panel, since a press on the map is the pointer's): a
  combobox over the projects' names. Typing lists up to eight matches; Up and Down move through
  them, Enter or a press opens one, Escape closes the list (a second Escape clears the field). A
  polite status says how many match.
-->
<script lang="ts">
  import { SURFACE_POP } from '$lib/shell/ui';
  import { FIND } from '../copy';
  import { findAddress, type AddressIndex } from '../find';
  import type { ProjectEntry } from '../protocol';

  interface Props {
    index: AddressIndex | null;
    onpick(project: ProjectEntry): void;
  }
  let { index, onpick }: Props = $props();

  const uid = $props.id();
  const listId = `${uid}-list`;
  let query = $state('');
  let open = $state(false);
  let active = $state(-1);
  let input = $state<HTMLInputElement>();

  const results = $derived(index && query.trim() !== '' ? findAddress(index, query) : []);
  const status = $derived(
    query.trim() === '' || !index
      ? ''
      : results.length === 0
        ? FIND.none
        : FIND.results(results.length)
  );
  const optionId = (i: number) => `${uid}-option-${i}`;
  /** What tells a result apart: its first year, and where two read alike, homes or a number. */
  const extraOf = (p: ProjectEntry) => [p.year, p.detail].filter((x) => x !== null).join(' · ');

  /** Gives focus back to the field (the page calls it when a panel opened from here closes). */
  export function focus(): void {
    input?.focus();
  }

  function pick(p: ProjectEntry): void {
    open = false;
    active = -1;
    onpick(p);
  }

  function oninput(): void {
    open = true;
    active = -1;
  }

  function onkeydown(e: KeyboardEvent): void {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (results.length === 0) return;
      e.preventDefault();
      open = true;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      active = (active + step + results.length) % results.length;
    } else if (e.key === 'Enter') {
      const p = results[active >= 0 ? active : 0];
      if (open && p) {
        e.preventDefault();
        pick(p);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (open && results.length > 0) open = false;
      else query = '';
      active = -1;
    }
  }
</script>

<div class="relative" data-testid="find-address">
  <label for="{uid}-input" class="sr-only">{FIND.label}</label>
  <input
    bind:this={input}
    bind:value={query}
    id="{uid}-input"
    type="search"
    role="combobox"
    autocomplete="off"
    spellcheck="false"
    placeholder={FIND.label}
    aria-autocomplete="list"
    aria-expanded={open && results.length > 0}
    aria-controls={listId}
    aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
    disabled={!index}
    class="min-h-6 w-[min(18rem,calc(100vw-1rem))] rounded-md border border-control-line bg-surface px-2 py-1 text-sm text-ink shadow-sm placeholder:text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:text-ink-muted md:w-64 dark:border-control-line-dark dark:bg-surface-dark dark:text-ink-dark dark:placeholder:text-ink-dark-muted dark:focus-visible:outline-accent-dark"
    {oninput}
    {onkeydown}
    onblur={() => (open = false)}
  />
  <ul
    id={listId}
    role="listbox"
    aria-label={FIND.label}
    class={open && results.length > 0
      ? `absolute top-full left-0 z-30 mt-1 w-full ${SURFACE_POP}`
      : 'hidden'}
  >
    {#each results as p, i (p.id)}
      <!-- A press on an option: pointerdown keeps focus in the field; the click picks. The keys
           are the field's (aria-activedescendant), so the option takes no focus of its own. -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <li
        id={optionId(i)}
        role="option"
        aria-selected={i === active}
        aria-label={extraOf(p) ? `${p.name}, ${extraOf(p)}` : p.name}
        class="flex min-h-6 cursor-pointer items-center justify-between gap-2 rounded px-2 aria-selected:bg-surface-raised dark:aria-selected:bg-surface-dark-raised"
        onpointerdown={(e) => e.preventDefault()}
        onclick={() => pick(p)}
      >
        <!-- The space keeps the two words apart in the option's text, so that its name (the
             label above, with a comma) holds what it shows (WCAG 2.5.3); the flex row draws none. -->
        <span>{p.name}</span>
        <span class="text-xs text-ink-muted tabular-nums dark:text-ink-dark-muted">
          {extraOf(p)}
        </span>
      </li>
    {/each}
  </ul>
  <span role="status" class="sr-only" data-testid="find-address-status">{status}</span>
</div>
