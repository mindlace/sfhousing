// SimMap's `historyLots` input (docs/dev/map-interfaces.md "The history's hide lots"): the
// history page names the lots its hide entries act on. On the mesh layer they need no layer of
// their own: every lot is one texel of lot state, so the pump's and the generated controller's
// hides (the sim layer) write one texel each, and the lots draw in the one opaque mesh pass as
// every other lot does. The input changes nothing that is drawn; these hold that.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Manifest } from '$lib/data/manifest';
import '../../routes/layout.css';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';
import { MESH_LAYER_ID, type MeshLotsLayer } from './mesh/layer';
import {
  LOT_LOOK,
  type ParcelSummaryLike,
  type SimMapHandle,
  type SimMapProps,
  type TimelinePick
} from './types';
import { lotLooksOf, squareLot } from './test/lot-looks';
import { DAYS, timelineSmall } from './fixtures/timeline-small';
import { timelineLookups } from './fixtures/timeline-lookups';
import twoBoxesUrl from './mesh/fixtures/two-boxes.glb?url';

const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

// Fixture parcel 3512014's label point (chunk 50_25); 3512008 is another surveyed lot.
const AT: [number, number] = [-122.4179679, 37.7601348];
const P = '3512014';
const Q = '3512008';

let hosts: HTMLElement[] = [];
afterEach(() => {
  for (const h of hosts) h.remove();
  hosts = [];
  vi.restoreAllMocks();
});

async function mount(props: Partial<SimMapProps> = {}) {
  const target = document.createElement('div');
  target.style.cssText = 'width:600px;height:400px';
  document.body.appendChild(target);
  hosts.push(target);
  let resolveReady!: (h: SimMapHandle) => void;
  const ready = new Promise<SimMapHandle>((r) => (resolveReady = r));
  const screen = await render(SimMap, {
    target,
    props: { manifest, onready: (h: SimMapHandle) => resolveReady(h), ...props }
  });
  const h = await ready;
  return { screen, h, map: h.getMap()! };
}

const meshOf = (map: MapLibreMap) =>
  (map.getLayer(MESH_LAYER_ID) as unknown as { implementation: MeshLotsLayer } | undefined)
    ?.implementation ?? null;

/** At the parcel, zoom 17: map idle, no mesh tile pending and some drawn, then a frame. */
async function atParcel(map: MapLibreMap) {
  map.jumpTo({ center: AT, zoom: 17, pitch: 0, bearing: 0 });
  await new Promise<void>((r) => {
    map.once('idle', () => r());
    map.triggerRepaint();
  });
  await expect
    .poll(() => {
      map.triggerRepaint();
      const st = meshOf(map)?.stats();
      return !!st && st.pending === 0 && st.tilesDrawn > 0;
    })
    .toBe(true);
  await new Promise<void>((r) => {
    map.once('render', () => r());
    map.triggerRepaint();
  });
}

/** The views `id`'s boxes drew with last frame (the mesh layer's drawn tiles). */
const viewsOf = (map: MapLibreMap, id: string) =>
  (meshOf(map)?.renderedBoxes() ?? []).filter((b) => b.parcelId === id).map((b) => b.view);
/** The parcel the mesh picks at the label point, or null. */
const pickedAt = (map: MapLibreMap) => {
  const p = map.project(AT);
  const hit = meshOf(map)?.pick(p.x, p.y, null);
  return hit?.kind === 'lot' ? hit.parcelId : null;
};
const view = (id: string) => window.__sfhMap!.lotState(id)?.view;

/** The deck overlay's live layer ids (sublayers included). */
const overlayIds = (map: MapLibreMap): string[] => {
  const ctl = (map as unknown as { _controls: unknown[] })._controls.find(
    (c) => !!(c as { _deck?: unknown })._deck
  ) as { _deck: { layerManager: { getLayers(): { id: string }[] } } } | undefined;
  return ctl ? ctl._deck.layerManager.getLayers().map((l) => l.id) : [];
};
const layerIds = (map: MapLibreMap) => map.getStyle().layers.map((l) => l.id);
const sourceIds = (map: MapLibreMap) => Object.keys(map.getStyle().sources).sort();

describe('SimMap historyLots', () => {
  it('without the input: the lot stands in the mesh layer and picks', async () => {
    const { map } = await mount();
    await atParcel(map);
    expect(meshOf(map)).not.toBeNull();
    expect(view(P)).toBe('standing');
    expect(viewsOf(map, P).length).toBeGreaterThan(0);
    expect(viewsOf(map, P).every((v) => v === 'standing')).toBe(true);
    expect(pickedAt(map)).toBe(P);
  });

  it('set before the style loads: its lots draw in the one mesh layer, as every other lot', async () => {
    const plain = await mount();
    await atParcel(plain.map);
    const layersWithout = layerIds(plain.map);
    const sourcesWithout = sourceIds(plain.map);
    hosts.forEach((h) => h.remove());
    hosts = [];
    const { map } = await mount({ historyLots: [P] });
    await atParcel(map);
    // No second layer or source: the same style as without the input.
    expect(layerIds(map)).toEqual(layersWithout);
    expect(sourceIds(map)).toEqual(sourcesWithout);
    expect(view(P)).toBe('standing');
    expect(viewsOf(map, P).length).toBeGreaterThan(0);
    expect(viewsOf(map, P).every((v) => v === 'standing')).toBe(true);
    expect(pickedAt(map)).toBe(P);
  });

  it('a hide from either controller clears the lot; revision 0 shows it again', async () => {
    const { h, map } = await mount({ historyLots: [P] });
    await atParcel(map);
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [P], remove: [] } });
    expect(window.__sfhMap!.lots!.sim.get(P)).toMatchObject({ view: 'cleared' });
    expect(view(P)).toBe('cleared');
    await atParcel(map);
    const hidden = viewsOf(map, P);
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.every((v) => v === 'cleared')).toBe(true);
    // Revision 0 (clearAllReplaced) shows it again.
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [], remove: [] } });
    expect(view(P)).toBe('standing');
    await atParcel(map);
    expect(viewsOf(map, P).some((v) => v === 'cleared')).toBe(false);
  });

  it("the timeline's lot days clear a history lot on its days, after the generated one", async () => {
    const { h, map } = await mount({ historyLots: [P] });
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [P], remove: [] } });
    expect(view(P)).toBe('cleared');
    // The timeline takes over (the generated hides go with its controller), then its lot day acts
    // on the lot: in the mesh layer's shader, so the debug hook's views apply it.
    h.applyTimeline({
      revision: 0,
      cells: [],
      removedCells: [],
      demolish: [{ parcelId: P, day: 100, until: 200 }]
    });
    h.setTime(50);
    await expect.poll(() => view(P)).toBe('standing');
    h.setTime(150);
    await expect.poll(() => view(P)).toBe('cleared');
    await atParcel(map);
    const drawn = window.__sfhMap!.renderedLots().filter((b) => b.parcelId === P);
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((b) => b.view === 'cleared')).toBe(true);
    // No lot state is written for it.
    expect(window.__sfhMap!.lots!.sim.get(P)).toEqual({});
    h.setTime(250);
    await expect.poll(() => view(P)).toBe('standing');
  });

  it('changing the input leaves the hides as the controllers set them', async () => {
    const { screen, h, map } = await mount({ historyLots: [P] });
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [P], remove: [] } });
    await screen.rerender({ historyLots: [Q] });
    await atParcel(map);
    // P is still hidden (the hide is the controller's, not the input's); Q is untouched.
    expect(viewsOf(map, P).length).toBeGreaterThan(0);
    expect(viewsOf(map, P).every((v) => v === 'cleared')).toBe(true);
    expect(view(Q)).toBe('standing');
    h.applyGenerated({ revision: 1, cells: [], removedCells: [], hide: { add: [], remove: [P] } });
    await screen.rerender({ historyLots: undefined });
    await atParcel(map);
    expect(meshOf(map)).not.toBeNull();
    const shown = viewsOf(map, P);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.some((v) => v === 'cleared')).toBe(false);
  });

  it('an empty input is none', async () => {
    const plain = await mount();
    const layersWithout = layerIds(plain.map);
    hosts.forEach((h) => h.remove());
    hosts = [];
    const { map } = await mount({ historyLots: [] });
    expect(layerIds(map)).toEqual(layersWithout);
  });

  it('the theme change repaints the history lots with every other lot', async () => {
    const { screen, map } = await mount({ theme: 'light', historyLots: [P] });
    await atParcel(map);
    const before = layerIds(map);
    await screen.rerender({ theme: 'dark' });
    await atParcel(map);
    // One layer still draws every lot: the theme reaches the history lots with the rest.
    expect(layerIds(map)).toEqual(before);
    expect(viewsOf(map, P).every((v) => v === 'standing')).toBe(true);
    expect(pickedAt(map)).toBe(P);
  });

  it('a press on a hide lot opens its surveyed building', async () => {
    const requestParcelSummary = vi.fn(async (): Promise<ParcelSummaryLike | null> => null);
    const { map } = await mount({ historyLots: [P], requestParcelSummary });
    await atParcel(map);
    const p = map.project(AT);
    const r = map.getCanvas().getBoundingClientRect();
    for (const type of ['pointerdown', 'pointerup'])
      map.getCanvas().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          clientX: r.left + p.x,
          clientY: r.top + p.y,
          pointerType: 'touch',
          pointerId: 7,
          isPrimary: true
        })
      );
    await expect.element(page.getByText(`Parcel ${P}`)).toBeVisible();
    expect(requestParcelSummary).toHaveBeenCalledWith(P);
  });

  /** A touch tap at canvas point (x, y). */
  function tap(map: MapLibreMap, x: number, y: number) {
    const r = map.getCanvas().getBoundingClientRect();
    for (const type of ['pointerdown', 'pointerup'])
      map.getCanvas().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          clientX: r.left + x,
          clientY: r.top + y,
          pointerType: 'touch',
          pointerId: 7,
          isPrimary: true
        })
      );
  }

  it("a tap on cleared sand reports its record's project through the mesh pick", async () => {
    const timelinePick = vi.fn<(p: TimelinePick) => void>();
    const { h, map } = await mount({ historyLots: [P], timelinePick });
    // The lot is cleared on [100, 200) and its sand shows then: the mesh layer draws both.
    h.applyTimeline({
      revision: 0,
      cells: [],
      removedCells: [],
      demolish: [{ parcelId: P, day: 100, until: 200 }]
    });
    h.setLotLooks(
      lotLooksOf([
        {
          kind: LOT_LOOK.cleared,
          ring: squareLot(AT, 30, -15, -15),
          from: 100,
          to: 200,
          projectId: 'site-1',
          parcelId: P
        }
      ])
    );
    h.setTime(150);
    await expect.poll(() => window.__sfhMap!.simStats()?.pending).toBe(0);
    await atParcel(map);
    const p = map.project(AT);
    await expect.poll(() => meshOf(map)?.pick(p.x, p.y, null)).toEqual({ kind: 'look', record: 0 });
    // Deck draws no sand: the hit can only be the mesh's.
    await expect.poll(() => overlayIds(map).includes('timeline-lots')).toBe(true);
    expect(overlayIds(map).filter((id) => id.startsWith('timeline-lots-'))).toEqual([]);
    tap(map, p.x, p.y);
    await expect.poll(() => timelinePick.mock.calls.length).toBe(1);
    expect(timelinePick).toHaveBeenLastCalledWith({
      projectId: 'site-1',
      parcelId: P,
      x: p.x,
      y: p.y,
      kind: 'tap'
    });
  });

  it('setSlotProjects lets a project model stand in for each of its slots', async () => {
    const { h, map } = await mount();
    // Two slots of one project, as the history feed names a building's resumptions.
    const cell = timelineSmall.cells[0];
    const used = [...new Set(cell.partSlot)].slice(0, 2);
    expect(used).toHaveLength(2);
    const slotProjectIds = [...cell.slotProjectIds];
    slotProjectIds[used[0]] = 'thing-1';
    slotProjectIds[used[1]] = 'thing-1#2';
    h.setTimelineLookups(timelineLookups);
    h.applyTimeline({ ...timelineSmall, cells: [{ ...cell, slotProjectIds }] });
    h.setTime(DAYS.a.construction);
    await expect.poll(() => window.__sfhMap!.simStats()?.pending).toBe(0);
    await atParcel(map);
    const triangles = () => {
      map.triggerRepaint();
      return meshOf(map)!.stats().triangles;
    };
    const bare = triangles();
    await window.__sfhMap!.models.assignProject('thing-1', twoBoxesUrl);
    // Slot ids are project ids until told otherwise: one instance (two 12-triangle boxes).
    await expect.poll(triangles).toBe(bare + 24);
    await window.__sfhMap!.models.assignProject('project-p', twoBoxesUrl);
    h.setSlotProjects(
      new Map([
        ['thing-1', 'project-p'],
        ['thing-1#2', 'project-p']
      ])
    );
    // 'thing-1' now maps to project-p (whose model it takes), and so does 'thing-1#2'.
    await expect.poll(triangles).toBe(bare + 48);
    h.setSlotProjects(null);
    await expect.poll(triangles).toBe(bare + 24);
  });

  // Retrying the buildings keeps every lot's state, the history lots' among them: see
  // SimMap.errors.svelte.spec.ts ("retry keeps lot state").
});
