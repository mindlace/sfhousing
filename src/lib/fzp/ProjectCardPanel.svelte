<!--
  The project card (spec §4.8): an interactive panel over the map. It renders a `SummaryState` and
  never requests anything itself; TimelineMode owns the requests. All text comes from card.ts.
  Below md it sits above the map's bottom-right controls (`--map-controls-br-block-size`, which
  includes the map inset: the scrubber and, on /sim, the dock's sheet) and is at most half the
  map, never taller than the room above it, so it never rises over the header. From md it sits
  where `anchor` puts it (TimelineMode places it beside the clicked building), else at the top,
  right of the dock (`--dock-w`). It reports its box through `onsize` for that placement.
-->
<script lang="ts">
  import type { Day } from '$lib/timelapse/time';
  import {
    CHANCE_EXPLANATION,
    RESEARCH_NOTE,
    SIMULATED_DISCLAIMER,
    cardStatus,
    chanceLine,
    chanceProvenance,
    dataNotes,
    massingNote,
    phaseLine,
    revisionLines,
    sizeChangeLines,
    sizeLine,
    sourceLinks,
    statusText,
    timelineRows,
    type CardCalibration,
    type CardChance
  } from './card';
  import { PATHWAY_LABEL, TIER_LABEL } from './labels';
  import { SUMMARY_COPY, type SummaryState } from './summary-request';

  interface Props {
    state: SummaryState;
    day: Day;
    asOf: Day;
    /** The provenance behind the chance, by `card.lookups`; with no levers both are the base. */
    calibration: CardCalibration;
    chance: CardChance;
    onclose: () => void;
    /**
     * From md: the card's top-left in map px (and the most height it may take); below md the card
     * stays a bottom sheet. Null or absent: the fixed spot right of the dock.
     */
    anchor?: { left: number; top: number; maxHeight?: number } | null;
    /** The layer that set the lot's limit, shown as "Allowed by: …"; null or absent: no line. */
    allowedBy?: string | null;
    /**
     * The "Funded by" line (funding-ui 4.13), from the page's `fundingName`; shown on a simulated
     * card that carries `funding` only. Null or absent: no line.
     */
    fundedBy?: string | null;
    /** A funded 100% affordable start (`card.kind`): "100% affordable homes." after the line. */
    affordable?: boolean;
    /** The card's box, whenever it changes (placement measures it). */
    onsize?: (size: { w: number; h: number }) => void;
    /** A dialog section id from `chanceProvenance` (the "How is this estimated?" list). */
    onsource: (sectionId: string) => void;
  }
  let {
    state,
    day,
    asOf,
    calibration,
    chance,
    onclose,
    onsource,
    anchor = null,
    allowedBy = null,
    fundedBy = null,
    affordable = false,
    onsize = undefined
  }: Props = $props();

  const headingId = $props.id();

  /** Reports the card's box now and whenever it changes (placement measures it). */
  function measure(node: HTMLElement) {
    const report = () => {
      if (node.offsetWidth > 0 && node.offsetHeight > 0)
        onsize?.({ w: node.offsetWidth, h: node.offsetHeight });
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(node);
    return { destroy: () => ro.disconnect() };
  }
  /** The placement as custom properties: only the md classes read them. */
  const placed = $derived(
    anchor
      ? `--card-left:${anchor.left}px;--card-top:${anchor.top}px` +
          (anchor.maxHeight === undefined ? '' : `;--card-max-h:${anchor.maxHeight}px`)
      : undefined
  );

  const card = $derived(state.kind === 'project' ? state.card : null);
  const status = $derived(card ? cardStatus(card, day, chance) : null);
  const marked = $derived(card !== null && card.quality.length > 0);
  const heading = $derived(card ? card.label : 'Project details');
  const message = $derived.by(() => {
    if (state.kind === 'idle') return null;
    if (state.kind === 'project') return status ? null : SUMMARY_COPY.none;
    return SUMMARY_COPY[state.kind];
  });
  const estimate = $derived(
    card && status && status.kind === 'inStage' && status.chance !== null
      ? chanceProvenance(calibration[card.lookups], card, status.stage)
      : null
  );
  const rows = $derived(card ? timelineRows(card, day, asOf, marked) : []);
  /** Rows split at the "This phase" heading (phase cards only). */
  const timeline = $derived.by(() => {
    const at = rows.findIndex((r) => r.heading !== null);
    return at < 0
      ? { before: rows, phase: [] as typeof rows }
      : { before: rows.slice(0, at), phase: rows.slice(at) };
  });
  const notes = $derived(card ? dataNotes(card) : null);
  const links = $derived(card ? sourceLinks(card.sources) : []);

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || state.kind === 'idle') return;
    // Escape belongs to a modal dialog (About over the map) while one is open.
    if (document.querySelector('dialog:modal')) return;
    onclose();
  }
</script>

<svelte:window {onkeydown} />

{#if state.kind !== 'idle'}
  <section
    aria-labelledby={headingId}
    style={placed}
    use:measure
    class="absolute inset-x-4 bottom-[calc(var(--map-controls-br-block-size,60px)+8px)] z-20 max-h-[min(50%,calc(100%-var(--map-controls-br-block-size,60px)-1rem))] overflow-y-auto rounded-lg border border-line bg-surface p-4 text-sm text-ink shadow-lg md:inset-x-auto md:top-[var(--card-top,1rem)] md:bottom-auto md:left-[var(--card-left,calc(var(--dock-w,0px)+1rem))] md:max-h-[var(--card-max-h,calc(100%-2rem-var(--fzp-scrubber-h,0px)))] md:w-80 dark:border-line-dark dark:bg-surface-dark dark:text-ink-dark"
  >
    <div class="flex items-start justify-between gap-2">
      <h2 id={headingId} class="text-base font-semibold">{heading}</h2>
      <button
        type="button"
        class="min-h-6 min-w-6 shrink-0 rounded-md px-2 text-sm font-semibold underline"
        onclick={onclose}
      >
        Close
      </button>
    </div>

    {#if message !== null}
      <p class="mt-2 text-ink-muted dark:text-ink-dark-muted" role="status">{message}</p>
    {:else if card && status}
      <p
        class="mt-1 inline-block rounded-full border border-control-line px-2 py-0.5 text-xs font-semibold dark:border-control-line-dark"
        data-testid="card-badge"
      >
        {card.origin === 'pipeline' ? 'Real project' : 'Simulated project'}
      </p>
      {#if phaseLine(card)}
        <p class="mt-2">{phaseLine(card)}</p>
      {/if}
      {#if massingNote(card)}
        <p class="mt-2 text-ink-muted dark:text-ink-dark-muted">{massingNote(card)}</p>
      {/if}
      {#if card.origin === 'simulated'}
        <p class="mt-2 text-ink-muted dark:text-ink-dark-muted">{SIMULATED_DISCLAIMER}</p>
      {/if}

      <p class="mt-2">{PATHWAY_LABEL[card.pathway]}</p>
      <p class="mt-2 font-semibold">{statusText(status, card, asOf)}</p>
      <p class="mt-1">{sizeLine(card, day, marked)}</p>
      {#if allowedBy}
        <p class="mt-1" data-testid="card-allowed-by">Allowed by: {allowedBy}</p>
      {/if}
      <!-- Pipeline projects are taken as funded already (F9 (l)): never a line. -->
      {#if fundedBy && card.origin === 'simulated' && card.funding}
        <p class="mt-1" data-testid="card-funded-by">{fundedBy}</p>
        {#if affordable}
          <p class="mt-1">100% affordable homes.</p>
        {/if}
      {/if}
      {#each sizeChangeLines(card) as line, i (i)}
        <p class="text-ink-muted dark:text-ink-dark-muted" data-testid="card-size-change">
          {#if line.href}
            <a
              href={line.href}
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex min-h-6 min-w-6 items-center underline"
              >{line.text}<span class="sr-only"> (opens in a new tab)</span></a
            >
          {:else}
            {line.text}
          {/if}
        </p>
      {/each}
      {#each revisionLines(card, day, asOf) as line, i (i)}
        <p class="text-ink-muted dark:text-ink-dark-muted">{line}</p>
      {/each}

      {#if estimate && status.chance !== null}
        <div class="mt-3">
          <p class="font-semibold">{chanceLine(status.chance)}</p>
          {#if estimate.research}
            <p class="text-ink-muted dark:text-ink-dark-muted">This is {RESEARCH_NOTE}.</p>
          {/if}
          <p class="text-ink-muted dark:text-ink-dark-muted">{CHANCE_EXPLANATION}</p>
          <details class="mt-1">
            <summary class="min-h-6 min-w-6 cursor-pointer">How is this estimated?</summary>
            <ul class="mt-1 space-y-1">
              {#each estimate.entries as e, i (i)}
                <li>
                  <button
                    type="button"
                    class="inline-flex min-h-6 min-w-6 items-center text-left underline"
                    onclick={() => onsource(e.sectionId)}
                  >
                    {TIER_LABEL[e.tier as 0 | 1 | 2 | 3 | 4]}: {e.label}
                  </button>
                </li>
              {/each}
            </ul>
          </details>
        </div>
      {/if}

      <h3 class="mt-3 font-semibold">Timeline</h3>
      <ol class="mt-1 space-y-1">
        {#each timeline.before as r, i (i)}
          <li>{r.text}</li>
        {/each}
      </ol>
      {#if timeline.phase.length > 0}
        <h4 class="mt-2 font-semibold">This phase</h4>
        <ol class="mt-1 space-y-1">
          {#each timeline.phase as r, i (i)}
            <li>{r.text}</li>
          {/each}
        </ol>
      {/if}

      {#if notes}
        <h3 class="mt-3 font-semibold">{notes.heading}</h3>
        <ul class="mt-1 list-disc space-y-1 pl-5">
          {#each notes.items as item, i (i)}
            <li>{item}</li>
          {/each}
        </ul>
        <p class="mt-1 text-ink-muted dark:text-ink-dark-muted">{notes.footer}</p>
      {/if}

      {#if links.length > 0}
        <h3 class="mt-3 font-semibold">Sources</h3>
        <ul class="mt-1 space-y-1">
          {#each links as link, i (i)}
            <li>
              <a
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex min-h-6 min-w-6 items-center underline"
                >{link.text}<span class="sr-only"> (opens in a new tab)</span></a
              >
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </section>
{/if}
