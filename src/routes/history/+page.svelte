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
  import type { PanelView } from '$lib/history/panel';
  import { panelStart, panelStep, type PanelEvent, type PanelStep } from '$lib/history/panel-state';
  import { PUBLISHED } from '$lib/history/published';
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
  /** Below md the panel is a sheet at most this share of the map's box tall. */
  const SHEET_SHARE = 0.6;
  /** Below md the sheet stands this far above the box's foot: the map's credit stays seen. */
  const SHEET_FOOT_PX = 28;

  /**
   * The dataset the map is read for (ruling R80): the file's own, `shapes.datasetVersion`. Until
   * the file says, the published file's, else the layout's; a file of another dataset remounts the
   * map on its own.
   */
  let want = $state(
    untrack(() => (data.key === PUBLISHED.key ? PUBLISHED.datasetVersion : data.datasetVersion))
  );

  let manifest = $state.raw<Manifest | null>(null);
  let feed = $state.raw<FeedMessage | null>(null);
  let table = $state.raw<HeadlineTable | null>(null);
  let index = $state.raw<AddressIndex | null>(null);
  let projects = new Map<string, ProjectEntry>();
  let manifestFailed = $state(false);
  /** The map has its update: the loading line goes. */
  let drawn = $state(false);
  /** The map could not start or stopped: its own alert speaks, and the loading line ends. */
  let mapFailed = $state(false);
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

  // The panel: opened from where, and what it shows. `panelStep` (panel-state.ts) decides from the
  // worker's messages and the reader's presses; the page shows its answer and does its act.
  let panelFrom: 'map' | 'find' = 'map';
  let panel = $state.raw<PanelStep<PanelView>>(panelStep(panelStart(), { type: 'left' }));
  let workerId = 0;
  let panelEl = $state<ReturnType<typeof HistoryPanel>>();
  let findEl = $state<ReturnType<typeof FindAddress>>();
  let mapBox = $state<HTMLElement>();

  const panelFor = $derived(panel.facts.wanted?.project ?? null);
  const panelState = $derived.by((): PanelState | null => {
    const name = panelFor === null ? '' : (projects.get(panelFor)?.name ?? '');
    if (panel.show === 'ready') return { kind: 'ready', view: panel.view! };
    if (panel.show === 'none') return null;
    return { kind: panel.show, name };
  });

  function dispatch(e: PanelEvent<PanelView>): void {
    if (dead) return;
    panel = panelStep(panel.facts, e);
    const act = panel.act;
    if (act.kind === 'start') openClient();
    else if (act.kind === 'ask') void ask(act.worker, act.project, act.day);
  }

  /** One panel request; its answer, or null where it could not be made, goes back as an event. */
  async function ask(worker: number, project: string, at: Day): Promise<void> {
    const c = client;
    const entry = projects.get(project);
    const view = await (async () => {
      if (!c || !entry) return null;
      const bucket = await loadPanel(data.key, entry.bucket, (u) => fetch(u));
      return c.panel(project, bucket[project] ?? [], at);
    })().catch(() => null);
    dispatch({ type: 'answer', worker, project, day: at, view });
  }

  function openClient(): void {
    client?.dispose();
    const id = ++workerId;
    const c = new HistoryClient(spawnHistoryWorker(), {
      onfeed(f) {
        if (dead || client !== c) return;
        // A restarted worker's feed: the map has it already; only the panel waits on it.
        if (!feed) {
          feed = f;
          day = dayOfText(f.recordDate);
          projects = new Map(f.projects.map((p) => [p.id, p]));
          index = addressIndex(f.projects);
        }
        if (f.datasetVersion !== want) {
          want = f.datasetVersion;
          manifest = null;
          handle = null;
          drawn = false;
          void openManifest(want);
        }
        apply();
        dispatch({ type: 'feed', worker: id });
      },
      onheadline(t) {
        if (dead || client !== c) return;
        table = t;
        dispatch({ type: 'headline', worker: id, ok: true });
      },
      onfailed() {
        if (!dead && client === c) dispatch({ type: c.dead ? 'crash' : 'failed', worker: id });
      }
    });
    client = c;
    dispatch({ type: 'started', worker: id });
    c.open(data.key);
  }

  async function openManifest(version: string): Promise<void> {
    try {
      const m = await loadManifest(version, version);
      if (!dead && version === want) manifest = m.manifest;
    } catch {
      if (!dead && version === want) manifestFailed = true;
    }
  }

  /**
   * The map input, once: the bars off, the update, the looks, the slots' projects, the hide lots and
   * the day.
   */
  function apply(): void {
    const h = handle;
    const f = feed;
    if (!h || !f || drawn) return;
    h.setBarMode('off');
    h.applyTimeline(f.update);
    h.setLotLooks(f.looks);
    h.setSlotProjects(f.slotOf);
    h.setTime(day);
    hideLots = f.hideLots;
    drawn = true;
  }

  function onready(h: SimMapHandle): void {
    handle = h;
    mapFailed = false;
    apply();
  }

  function onday(d: Day): void {
    handle?.setTime(d);
  }

  function retry(): void {
    manifestFailed = false;
    if (!manifest) void openManifest(want);
    dispatch({ type: 'retryPage' });
  }

  /** Below md, the bottom padding that keeps a site above the sheet at its tallest; else 0. */
  function sheetPadding(): number {
    if (!narrow.current || !mapBox) return 0;
    return Math.round(mapBox.clientHeight * SHEET_SHARE) + SHEET_FOOT_PX;
  }

  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** Below md, a press the sheet would cover moves its site above the sheet. */
  function keepAboveSheet(x: number, y: number): void {
    const map = handle?.getMap();
    const pad = sheetPadding();
    if (!map || !mapBox || pad === 0 || y < mapBox.clientHeight - pad) return;
    const center = handle?.groundAtPixel(x, y);
    if (!center) return;
    const to = {
      center,
      padding: { top: 0, right: 0, bottom: pad, left: 0 }
    };
    if (reduced()) map.jumpTo(to);
    else map.easeTo(to);
  }

  function onpick(p: TimelinePick): void {
    if (p.kind !== 'tap') return;
    if (p.projectId === null) {
      closePanel();
      return;
    }
    // A look with no project ('') opens nothing.
    const project = p.projectId === '' ? undefined : feed?.slotOf.get(p.projectId);
    if (!project) return;
    keepAboveSheet(p.x, p.y);
    void openPanel(project, 'map');
  }

  async function openPanel(id: string, from: 'map' | 'find'): Promise<void> {
    if (!projects.has(id)) return;
    panelFrom = from;
    dispatch({ type: 'open', project: id, day });
    await tick();
    panelEl?.focus();
  }

  /** Find an address: the map goes to the project, and its panel opens. */
  function onfind(p: ProjectEntry): void {
    const map = handle?.getMap();
    if (map && p.at) {
      const pad = sheetPadding();
      const to = {
        center: p.at,
        zoom: Math.max(map.getZoom(), FIND_ZOOM),
        padding: { top: 0, right: 0, bottom: pad, left: 0 }
      };
      if (reduced()) map.jumpTo(to);
      else map.easeTo(to);
    }
    void openPanel(p.id, 'find');
  }

  function closePanel(): void {
    if (panelFor === null) return;
    dispatch({ type: 'close' });
    // Back where the panel was opened from: the search, or the map's canvas (else the search).
    const canvas = handle?.getMap()?.getCanvas();
    if (panelFrom === 'map' && canvas?.isConnected) {
      if (canvas.tabIndex < 0) canvas.tabIndex = 0;
      canvas.focus();
    } else findEl?.focus();
  }

  // An open panel follows the day once the playhead rests; nothing while playing.
  $effect(() => {
    const d = day;
    if (playing) return;
    untrack(() => {
      const wanted = panel.facts.wanted;
      if (wanted && wanted.day !== d) dispatch({ type: 'day', day: d });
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
    void openManifest(want);
    return () => {
      dispatch({ type: 'left' });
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
      {#if manifestFailed || panel.notice}
        {#snippet retryButton()}
          <button type="button" class="shrink-0 {BUTTON_QUIET}" onclick={retry}>
            {LOAD.retry}
          </button>
        {/snippet}
        <Message
          text={LOAD.failed}
          actions={retryButton}
          textRole="alert"
          textTestid="history-status"
        />
      {:else if !drawn && !mapFailed}
        <div role="status" class="contents">
          <Message text={LOAD.loading} testid="history-status" />
        </div>
      {/if}
    </NoticePills>

    <div
      class="history-map-box relative min-h-0 flex-1"
      class:panel-open={panelState !== null}
      data-testid="history-map-box"
      bind:this={mapBox}
    >
      {#if manifest}
        <SimMap
          {manifest}
          {onready}
          onfailed={() => (mapFailed = true)}
          timelinePick={onpick}
          historyLots={hideLots}
        />
      {/if}

      <div class="absolute top-2 left-2 z-20 max-md:right-2">
        <FindAddress bind:this={findEl} {index} onpick={onfind} />
      </div>

      {#if panelState}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          class="absolute z-30 flex min-h-0 max-md:inset-x-0 max-md:bottom-7 max-md:max-h-[60%] md:top-12 md:left-2 md:max-h-[calc(100%-4rem)] md:w-80"
          onkeydown={onpanelkey}
        >
          <HistoryPanel
            bind:this={panelEl}
            content={panelState}
            onclose={closePanel}
            onretry={() => dispatch({ type: 'retryPanel' })}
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
  /* Below md the sheet covers the map's foot: the map's corner buttons (zoom and compass, or
     Reset view on a touch screen) would peek out half covered, so they hide while it is open. */
  @media (max-width: 767.98px) {
    .history-map-box.panel-open :global(.maplibregl-ctrl-bottom-left),
    .history-map-box.panel-open :global(.sim-map-reset) {
      display: none;
    }
  }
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
