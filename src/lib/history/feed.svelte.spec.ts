// The hand-built file's feed on a real SimMap over fixture-0, as the page sends it: the update
// once, its hide lots, bar mode 'off' and the lot looks. The debug snapshot reads what is shown.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Deck } from '@deck.gl/core';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Manifest } from '$lib/data/manifest';
import '../../routes/layout.css';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from '$lib/map/SimMap.svelte';
import { LOT_LOOK, type SimMapHandle } from '$lib/map/types';
import hand from './fixtures/hand.json';
import { dayOfText } from './days';
import { historyFeed } from './feed';
import { parseHistoryFile } from './file';

// See SimMap.svelte.spec.ts: the committed fixture dataset is served by Vitest's dev server.
const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

const file = parseHistoryFile(hand);
const feed = historyFeed(file);
/** The stalled slab's stand-in lot (stalled-slab) and the day its stall begins. */
const SLAB_LOT = '3512009';
const STALL = dayOfText('2018-02-28');

let hosts: HTMLElement[] = [];
let errors: unknown[] = [];
const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);

beforeEach(() => {
  errors = [];
  window.addEventListener('error', onError);
  vi.stubEnv('VITE_E2E', '1'); // installs window.__sfhMap (debug.ts)
});

afterEach(() => {
  window.removeEventListener('error', onError);
  for (const h of hosts) h.remove();
  hosts = [];
  vi.unstubAllEnvs();
});

const dbg = () => window.__sfhMap!;

function overlayOf(map: MapLibreMap): MapLibreOverlay {
  const controls = (map as unknown as { _controls: unknown[] })._controls;
  return controls.find((c) => c instanceof MapLibreOverlay) as MapLibreOverlay;
}
const deckOf = (map: MapLibreMap) => (overlayOf(map) as unknown as { _deck: Deck })._deck;

/** Follows the page's own frames until `done`; a map that never gets there fails by the test's limit. */
async function framesUntil(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((frame) => requestAnimationFrame(frame));
}

describe('the feed on SimMap', () => {
  it("a SimMap given the feed shows the stalled slab on its days at La Salle's stand-in lot", async () => {
    // Only the slab's own records change on the days read, so the count moves by them alone.
    const l = feed.looks;
    const days = [STALL - 1, STALL, STALL + 1];
    const changing = [...l.kind.keys()].filter(
      (i) => days.includes(l.from[i]) || days.includes(l.to[i])
    );
    expect(changing.map((i) => [l.parcelId[i], l.kind[i]]).sort()).toEqual(
      [
        [SLAB_LOT, LOT_LOOK.slab],
        [SLAB_LOT, LOT_LOOK.unbuilt],
        [SLAB_LOT, LOT_LOOK.mark]
      ].sort()
    );

    const target = document.createElement('div');
    target.style.cssText = 'width:600px;height:400px';
    document.body.appendChild(target);
    hosts.push(target);
    let resolveReady!: (h: SimMapHandle) => void;
    const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
    await render(SimMap, {
      target,
      props: { manifest, historyLots: feed.hideLots, onready: (h) => resolveReady(h) }
    });
    const h = await ready;
    const map = h.getMap()!;
    // deck starts its device after onready.
    await framesUntil(() => deckOf(map).isInitialized);
    const anchor = file.shapes.lots[SLAB_LOT].anchor;
    map.jumpTo({ center: anchor, zoom: 18, pitch: 0, bearing: 0 });

    h.setBarMode('off');
    h.setTime(STALL - 1);
    h.applyTimeline(feed.update);
    h.setLotLooks(feed.looks);
    // The controller installs a slice of cells a frame: follow its frames until none is left.
    await framesUntil(() => dbg().timelineSnapshot()?.pending === 0);
    expect(dbg().timelineSnapshot()!.cells).toBe(feed.update.cells.length);
    expect(dbg().timelineSnapshot()!.looks).toBe(l.kind.length);

    const shownOn = async (day: number) => {
      h.setTime(day);
      await expect.poll(() => dbg().timelineSnapshot()?.pending).toBe(0);
      return dbg().timelineSnapshot()!.looksShown;
    };
    const before = await shownOn(STALL - 1);
    // Zoomed in: the slab and its unbuilt outline, not the slab's mark.
    expect(await shownOn(STALL)).toBe(before + 2);
    expect(await shownOn(STALL + 1)).toBe(before + 2);
    expect(await shownOn(STALL - 1)).toBe(before);
    expect(errors).toEqual([]);
  });
});
