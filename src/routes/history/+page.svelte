<!--
  /history (docs/dev/history-page.md, "The page"): the map replays what was planned, built,
  stalled, cleared and torn down from 2005 to the record's date. A worker reads and lays out the
  file; its map input goes to SimMap once, and moving the playhead only sets the map's day and
  reads the headline's table. A press on a site, or Find an address, opens its project's panel.
-->
<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import type { Manifest } from '$lib/data/manifest';
  import type { Speed } from '$lib/fzp/types';
  import { DEFAULT_SPEED } from '$lib/fzp/playback';
  import {
    HistoryClient,
    spawnHistoryWorker,
    type FeedMessage,
    type HeadlineTable
  } from '$lib/history/client';
  import { LOAD, PAGE_HEADING, PAGE_TITLE, RULER_NAME } from '$lib/history/copy';
  import { dayOfText, type Day } from '$lib/history/days';
  import { addressIndex, type AddressIndex } from '$lib/history/find';
  import { loadPanel } from '$lib/history/load';
  import type { ProjectEntry } from '$lib/history/protocol';
  import FindAddress from '$lib/history/ui/FindAddress.svelte';
  import HistoryHeadline from '$lib/history/ui/HistoryHeadline.svelte';
  import HistoryKey from '$lib/history/ui/HistoryKey.svelte';
  import HistoryPanel, { type PanelState } from '$lib/history/ui/HistoryPanel.svelte';
  import SimMap from '$lib/map/SimMap.svelte';
  import MapKeyControl from '$lib/map/key/MapKeyControl.svelte';
  import type { SimMapHandle, TimelinePick } from '$lib/map/types';
  import Message from '$lib/shell/Message.svelte';
  import NoticePills from '$lib/shell/NoticePills.svelte';
  import { useHeaderActions } from '$lib/shell/header-actions.svelte';
  import { SITE_NAME } from '$lib/shell/name';
  import { BUTTON_QUIET } from '$lib/shell/ui';
  import { loadManifest } from '$lib/sim/manifest';
  import Playhead from '$lib/timeline/Playhead.svelte';
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();

  const narrow = new MediaQuery('(max-width: 767.98px)');
  /** Find an address zooms in at least this far: the site's lots and their looks show. */
  const FIND_ZOOM = 16;

  let manifest = $state.raw<Manifest | null>(null);
  let feed = $state.raw<FeedMessage | null>(null);
  let table = $state.raw<HeadlineTable | null>(null);
  let index = $state.raw<AddressIndex | null>(null);
  let projects = new Map<string, ProjectEntry>();
  let failed = $state(false);
  /** The map has its update: the loading line goes. */
  let drawn = $state(false);
  let hideLots = $state.raw<string[] | undefined>(undefined);

  let day = $state<Day>(0);
  let playing = $state(false);
  let speed = $state<Speed>(DEFAULT_SPEED);

  let handle: SimMapHandle | null = null;
  let client: HistoryClient | null = null;
  let dead = false;

  const rulerStart = $derived(feed ? dayOfText(feed.rulerStart) : 0);
  const recordDay = $derived(feed ? dayOfText(feed.recordDate) : 0);
  const headline = $derived(table && feed ? table.at(day) : null);

  // The panel: which project, opened from where, and what it shows.
  let panelFor = $state<string | null>(null);
  let panelFrom: 'map' | 'find' = 'map';
  let panelState = $state.raw<PanelState | null>(null);
  let panelDay: Day | null = null;
  let panelBusy = false;
  let panelEl = $state<ReturnType<typeof HistoryPanel>>();
  let findEl = $state<ReturnType<typeof FindAddress>>();

  function openClient(): void {
    client?.dispose();
    const c = new HistoryClient(spawnHistoryWorker(), {
      onfeed(f) {
        if (dead || client !== c) return;
        feed = f;
        day = dayOfText(f.recordDate);
        projects = new Map(f.projects.map((p) => [p.id, p]));
        index = addressIndex(f.projects);
        apply();
      },
      onheadline(t) {
        if (!dead && client === c) table = t;
      },
      onfailed() {
        if (!dead && client === c && !feed) failed = true;
      }
    });
    client = c;
    c.open(data.key);
  }

  async function openManifest(): Promise<void> {
    try {
      const m = await loadManifest(data.datasetVersion, data.datasetVersion);
      if (!dead) manifest = m.manifest;
    } catch {
      if (!dead) failed = true;
    }
  }

  /** The map input, once: the bars off, the update, the looks, the hide lots and the day. */
  function apply(): void {
    const h = handle;
    const f = feed;
    if (!h || !f || drawn) return;
    h.setBarMode('off');
    h.applyTimeline(f.update);
    h.setLotLooks(f.looks);
    h.setTime(day);
    hideLots = f.hideLots;
    drawn = true;
  }

  function onready(h: SimMapHandle): void {
    handle = h;
    apply();
  }

  function onday(d: Day): void {
    handle?.setTime(d);
  }

  function retry(): void {
    failed = false;
    if (!feed) openClient();
    if (!manifest) void openManifest();
  }

  function onpick(p: TimelinePick): void {
    if (p.kind !== 'tap') return;
    if (p.projectId === null) {
      closePanel();
      return;
    }
    // A look with no project ('') opens nothing.
    const project = p.projectId === '' ? undefined : feed?.slotOf.get(p.projectId);
    if (project) void openPanel(project, 'map');
  }

  async function showPanel(id: string): Promise<void> {
    const entry = projects.get(id);
    const c = client;
    if (!entry || !c) return;
    const at = day;
    panelBusy = true;
    try {
      const bucket = await loadPanel(data.key, entry.bucket, (u) => fetch(u));
      const view = await c.panel(id, bucket[id] ?? [], at);
      if (panelFor !== id) return;
      panelDay = at;
      panelState = view ? { kind: 'ready', view } : { kind: 'failed', name: entry.name };
    } catch {
      if (panelFor === id) panelState = { kind: 'failed', name: entry.name };
    } finally {
      panelBusy = false;
    }
  }

  async function openPanel(id: string, from: 'map' | 'find'): Promise<void> {
    const entry = projects.get(id);
    if (!entry) return;
    panelFor = id;
    panelFrom = from;
    panelDay = null;
    panelState = { kind: 'loading', name: entry.name };
    await tick();
    panelEl?.focus();
    await showPanel(id);
  }

  /** Find an address: the map goes to the project, and its panel opens. */
  function onfind(p: ProjectEntry): void {
    const map = handle?.getMap();
    if (map && p.at) {
      const to = { center: p.at, zoom: Math.max(map.getZoom(), FIND_ZOOM) };
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) map.jumpTo(to);
      else map.easeTo(to);
    }
    void openPanel(p.id, 'find');
  }

  function closePanel(): void {
    if (panelFor === null) return;
    panelFor = null;
    panelState = null;
    if (panelFrom === 'find') findEl?.focus();
  }

  function retryPanel(): void {
    const id = panelFor;
    const entry = id ? projects.get(id) : undefined;
    if (!id || !entry) return;
    panelState = { kind: 'loading', name: entry.name };
    void showPanel(id);
  }

  // An open panel follows the day once the playhead rests: one request at a time, the latest day
  // after it. Nothing while playing.
  $effect(() => {
    const d = day;
    if (playing || panelFor === null || panelState?.kind !== 'ready') return;
    untrack(() => {
      if (!panelBusy && d !== panelDay) void showPanel(panelFor!);
    });
  });

  function onpanelkey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    closePanel();
  }

  useHeaderActions(null, { pinned });

  onMount(() => {
    openClient();
    void openManifest();
    return () => {
      dead = true;
      client?.dispose();
      client = null;
      handle = null;
    };
  });
</script>

{#snippet pinned()}
  <HistoryHeadline at={headline} />
{/snippet}

<svelte:head><title>{PAGE_TITLE} · {SITE_NAME}</title></svelte:head>

<h1 class="sr-only">{PAGE_HEADING}</h1>
<div class="flex h-full flex-col" data-testid="history-page">
  <div class="relative flex min-h-0 flex-1 flex-col">
    <NoticePills>
      {#if failed}
        {#snippet retryButton()}
          <button type="button" class="shrink-0 {BUTTON_QUIET}" onclick={retry}>{LOAD.retry}</button
          >
        {/snippet}
        <Message
          text={LOAD.failed}
          actions={retryButton}
          textRole="alert"
          textTestid="history-status"
        />
      {:else if !drawn}
        <div role="status" class="contents">
          <Message text={LOAD.loading} testid="history-status" />
        </div>
      {/if}
    </NoticePills>

    <div class="relative min-h-0 flex-1" data-testid="history-map-box">
      {#if manifest}
        <SimMap {manifest} {onready} timelinePick={onpick} historyLots={hideLots} />
      {/if}

      <div class="absolute top-2 left-2 z-20 max-md:right-2">
        <FindAddress bind:this={findEl} {index} onpick={onfind} />
      </div>

      {#if panelState}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="absolute z-30 flex min-h-0 max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[60%] md:top-12 md:left-2 md:max-h-[calc(100%-4rem)] md:w-80"
          onkeydown={onpanelkey}
        >
          <HistoryPanel
            bind:this={panelEl}
            content={panelState}
            onclose={closePanel}
            onretry={retryPanel}
          />
        </div>
      {/if}

      {#if feed}
        <MapKeyControl hidden={narrow.current && panelState !== null}>
          {#snippet key()}
            <HistoryKey />
          {/snippet}
        </MapKeyControl>
      {/if}
    </div>
  </div>

  {#if feed}
    <div
      class="history-dock grid shrink-0 border-t border-line bg-surface py-1 dark:border-line-dark dark:bg-surface-dark"
      data-testid="history-dock"
    >
      <Playhead
        asOf={rulerStart}
        windowEnd={recordDay}
        end={recordDay}
        todayDay={recordDay}
        reached={recordDay}
        rulerName={RULER_NAME}
        bind:day
        bind:playing
        bind:speed
        {onday}
      />
    </div>
  {/if}
</div>

<style>
  /* The playhead's two cells: the transport in a 92 px column, 168 px from md, as the timeline's. */
  .history-dock {
    grid-template-columns: 92px minmax(0, 1fr);
    padding-right: 12px;
  }
  @media (min-width: 768px) {
    .history-dock {
      grid-template-columns: 168px minmax(0, 1fr);
      padding-right: 16px;
    }
  }
</style>
