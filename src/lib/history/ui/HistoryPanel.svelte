<!--
  A project's panel on the history page: its name, homes at each stage, a note and how long it
  has been quiet, then the Planning track and the permit track, each thing with its own notes and
  its events, the day or range, how well it is supported and the sources; what is dated after the
  playhead's day comes after a divider. A source's link opens in a new tab; the
  record's words are shown as text. While its bucket loads it says so; a failed bucket says so with
  Retry, and the map goes on. The page places it; it takes focus when it opens.
-->
<script module lang="ts">
  import type { PanelView } from '../panel';

  export type PanelState =
    | { kind: 'loading'; name: string }
    | { kind: 'failed'; name: string }
    | { kind: 'ready'; view: PanelView };
</script>

<script lang="ts">
  import { formatShortMonthYear } from '$lib/fzp/format';
  import { moreBelow } from '$lib/shell/more-below';
  import { BUTTON_DISMISS, BUTTON_QUIET, SURFACE_POP } from '$lib/shell/ui';
  import { NOTES, PANEL, homesFrom, homesLine } from '../copy';
  import { dayOfText } from '../days';
  import type { PanelRow, PanelTrack } from '../panel';

  interface Props {
    content: PanelState;
    onclose(): void;
    onretry(): void;
  }
  let { content, onclose, onretry }: Props = $props();

  const uid = $props.id();
  const headingId = `${uid}-name`;
  const name = $derived(content.kind === 'ready' ? content.view.name : content.name);
  let heading = $state<HTMLElement>();

  /** Focus moves to the panel's name when it opens, so a reader lands in it. */
  export function focus(): void {
    heading?.focus();
  }
</script>

{#snippet rowsOf(rows: PanelRow[])}
  {#each rows as row (row.id)}
    <div class="mt-2" data-thing={row.id}>
      <p class="font-semibold">{row.title}</p>
      {#if row.note}
        <p data-testid="history-row-note">{row.note}</p>
      {/if}
      {#if row.events.length === 0}
        <p class="text-ink-muted dark:text-ink-dark-muted">{PANEL.noEvents}</p>
      {:else}
        <ul class="mt-1 space-y-1">
          {#each row.events as event, i (i)}
            <li data-event={event.label}>
              <span>{event.label}</span>
              <span class="text-ink-muted tabular-nums dark:text-ink-dark-muted">
                · {event.when}
              </span>
              <span class="block text-xs text-ink-muted dark:text-ink-dark-muted">
                {#if event.support}{event.support}:{/if}
                {#each event.sources as source, j (j)}
                  {@const last = j === event.sources.length - 1}
                  {#if source.links.length === 1}
                    <!-- The ';' sits on the link with no space between them. -->
                    <!-- prettier-ignore -->
                    <span><a class="inline-flex min-h-6 items-center underline" href={source.links[0]} target="_blank" rel="noopener noreferrer">{source.title ?? source.name}</a>{last ? '' : ';'}</span>
                  {:else}
                    <!-- prettier-ignore -->
                    <span><span>{source.title ?? source.name}</span>{#each source.links as link, k (link)}<a class="ml-1 inline-flex min-h-6 min-w-6 items-center justify-center underline" href={link} target="_blank" rel="noopener noreferrer" aria-label="{source.name} {k + 1}">{k + 1}</a>{/each}{last ? '' : ';'}</span>
                  {/if}
                  {#if source.quote}
                    <q class="block italic">{source.quote}</q>
                  {/if}
                {/each}
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/each}
{/snippet}

{#snippet track(title: string, rows: PanelTrack, after: string)}
  {#if rows.now.length + rows.later.length > 0}
    <h3
      class="mt-3 text-xs font-semibold tracking-wide text-ink-muted uppercase dark:text-ink-dark-muted"
    >
      {title}
    </h3>
    {@render rowsOf(rows.now)}
    {#if rows.later.length > 0}
      <!-- What is dated after the playhead's day, in quieter text (ruling R76). -->
      <p
        class="mt-3 flex items-center gap-2 text-xs font-semibold text-ink-muted dark:text-ink-dark-muted"
        data-testid="history-panel-after"
      >
        <span class="h-px flex-1 bg-line dark:bg-line-dark" aria-hidden="true"></span>
        {PANEL.after(after)}
        <span class="h-px flex-1 bg-line dark:bg-line-dark" aria-hidden="true"></span>
      </p>
      <div class="text-ink-muted dark:text-ink-dark-muted" data-testid="history-panel-later">
        {@render rowsOf(rows.later)}
      </div>
    {/if}
  {/if}
{/snippet}

<section
  aria-labelledby={headingId}
  class="flex max-h-full min-h-0 w-full flex-col {SURFACE_POP}"
  data-testid="history-panel"
>
  <div class="flex items-start gap-2 border-b border-line pb-2 dark:border-line-dark">
    <h2
      bind:this={heading}
      id={headingId}
      tabindex="-1"
      class="flex-1 text-base font-semibold focus:outline-none"
    >
      {name}
    </h2>
    <button
      type="button"
      class={BUTTON_DISMISS}
      aria-label={PANEL.close}
      data-testid="history-panel-close"
      onclick={onclose}
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" width="12" height="12">
        <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="2" />
      </svg>
    </button>
  </div>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="more-below min-h-0 overflow-y-auto pt-2" tabindex="0" {@attach moreBelow}>
    <!-- The status region is there before its words, so a reader hears "Loading…". -->
    <p role="status" class={content.kind === 'loading' ? '' : 'sr-only'}>
      {content.kind === 'loading' ? PANEL.loading : ''}
    </p>
    {#if content.kind === 'loading'}
      <!-- Said by the status line above. -->
    {:else if content.kind === 'failed'}
      <div role="alert" class="flex items-center gap-2">
        <span>{PANEL.failed}</span>
        <button type="button" class={BUTTON_QUIET} onclick={onretry}>{PANEL.retry}</button>
      </div>
    {:else}
      {@const view = content.view}
      {#if view.homes.length > 0}
        <ul class="tabular-nums" data-testid="history-panel-homes">
          {#each view.homes as h (h.stage)}
            <li>
              {homesLine(h.stage, h.homes, h.more, h.since)}{#if h.from}<span
                  class="text-ink-muted dark:text-ink-dark-muted"
                >
                  {homesFrom(h.from)}
                </span>{/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if view.note || view.quietSince}
        <p class="mt-2" data-testid="history-panel-note">
          {[
            view.note,
            view.quietSince ? NOTES.quiet(formatShortMonthYear(dayOfText(view.quietSince))) : null
          ]
            .filter((s) => s !== null)
            .join(' · ')}
        </p>
      {/if}
      {@render track(PANEL.planning, view.tracks.planning, view.after)}
      {@render track(PANEL.permits, view.tracks.permit, view.after)}
    {/if}
  </div>
</section>
