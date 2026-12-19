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
import type { ParcelSummaryLike, SimMapHandle, SimMapProps } from './types';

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
  const hit = meshOf(map)?.pick(p.x, p.y);
  return hit?.kind === 'lot' ? hit.parcelId : null;
};
const view = (id: string) => window.__sfhMap!.lotState(id)?.view;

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

  // Retrying the buildings keeps every lot's state, the history lots' among them: see
  // SimMap.errors.svelte.spec.ts ("retry keeps lot state").
});
