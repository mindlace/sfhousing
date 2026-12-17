// SimMap's `historyLots` input (docs/dev/map-interfaces.md "The history's hide lots"): the
// history's hide lots draw in their own layer on the same buildings source, so the pump's
// feature-state changes repaint only their small bucket. Without the input nothing changes.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Manifest } from '$lib/data/manifest';
import '../../routes/layout.css';
import manifestJson from '../../../e2e/fixtures/data/fixture-0/manifest.json';
import SimMap from './SimMap.svelte';
import {
  BUILDINGS_LAYER,
  BUILDINGS_SOURCE,
  HISTORY_BUILDINGS_LAYER,
  HISTORY_DEPTH_LAYER
} from './style';
import type { ParcelSummaryLike, SimMapHandle, SimMapProps } from './types';

const FIXTURE = '/e2e/fixtures/data/fixture-0/';
const manifest = JSON.parse(
  JSON.stringify(manifestJson).replaceAll('/data/fixture-0/', FIXTURE)
) as Manifest;

// Fixture parcel 3512014's label point (chunk 50_25); 3512008 is another surveyed lot.
const AT: [number, number] = [-122.4179679, 37.7601348];
const P = '3512014';
const Q = '3512008';
const FS = { source: BUILDINGS_SOURCE, sourceLayer: 'buildings' } as const;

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
  const root = target.querySelector<HTMLElement>('[data-testid="map-root"]')!;
  await expect.poll(() => root.dataset.state, { timeout: 20_000 }).toBe('ready');
  const h = await ready;
  return { screen, h, map: h.getMap()! };
}

async function atParcel(map: MapLibreMap) {
  map.jumpTo({ center: AT, zoom: 17, pitch: 0, bearing: 0 });
  await new Promise<void>((r) => {
    map.once('idle', () => r());
    map.triggerRepaint();
  });
}

/** The ids drawn at the parcel's label point by `layer`, with their `replaced` state. */
function drawnAt(map: MapLibreMap, layer: string): { id: string; replaced: boolean }[] {
  if (!map.getLayer(layer)) return [];
  return map
    .queryRenderedFeatures(map.project(AT), { layers: [layer] })
    .map((f) => ({ id: String(f.id), replaced: f.state.replaced === true }));
}

const layerIds = (map: MapLibreMap) => map.getStyle().layers.map((l) => l.id);
const sourceIds = (map: MapLibreMap) => Object.keys(map.getStyle().sources).sort();

describe('SimMap historyLots', { timeout: 30_000 }, () => {
  it('without the input: no history layer, no filter, the same sources and layers', async () => {
    const { map } = await mount();
    await atParcel(map);
    expect(map.getLayer(HISTORY_BUILDINGS_LAYER)).toBeUndefined();
    expect(map.getLayer(HISTORY_DEPTH_LAYER)).toBeUndefined();
    expect(map.getFilter(BUILDINGS_LAYER) ?? null).toBeNull();
    expect(layerIds(map).filter((id) => id.startsWith('existing-buildings'))).toEqual([
      BUILDINGS_LAYER
    ]);
    expect(drawnAt(map, BUILDINGS_LAYER).map((f) => f.id)).toContain(P);
  });

  it('set before the style loads: its lots draw in their own layer on the same source', async () => {
    const plain = await mount();
    const sourcesWithout = sourceIds(plain.map);
    hosts.forEach((h) => h.remove());
    hosts = [];
    const { map } = await mount({ historyLots: [P] });
    await atParcel(map);
    const ids = layerIds(map);
    expect(ids.indexOf(HISTORY_DEPTH_LAYER)).toBe(ids.indexOf(BUILDINGS_LAYER) - 1);
    expect(ids.indexOf(HISTORY_BUILDINGS_LAYER)).toBe(ids.indexOf(BUILDINGS_LAYER) + 1);
    for (const id of [HISTORY_BUILDINGS_LAYER, HISTORY_DEPTH_LAYER])
      expect((map.getLayer(id) as { source: string }).source).toBe(BUILDINGS_SOURCE);
    // The depth twin draws its lots at a near-zero opacity.
    expect(map.getPaintProperty(HISTORY_DEPTH_LAYER, 'fill-extrusion-opacity')).toBeLessThan(0.01);
    expect(sourceIds(map)).toEqual(sourcesWithout);
    expect(drawnAt(map, BUILDINGS_LAYER).map((f) => f.id)).not.toContain(P);
    expect(drawnAt(map, HISTORY_BUILDINGS_LAYER).map((f) => f.id)).toContain(P);
    expect(map.getPaintProperty(HISTORY_BUILDINGS_LAYER, 'fill-extrusion-color')).toEqual(
      map.getPaintProperty(BUILDINGS_LAYER, 'fill-extrusion-color')
    );
  });

  it('a hide from either controller acts on the lot in its layer; revision 0 clears it', async () => {
    const { h, map } = await mount({ historyLots: [P] });
    await atParcel(map);
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [P], remove: [] } });
    expect(map.getFeatureState({ ...FS, id: P })).toEqual({ replaced: true });
    await atParcel(map);
    const hidden = drawnAt(map, HISTORY_BUILDINGS_LAYER).filter((f) => f.id === P);
    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.every((f) => f.replaced)).toBe(true);
    // Revision 0 (clearAllReplaced) shows it again.
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [], remove: [] } });
    await atParcel(map);
    expect(drawnAt(map, HISTORY_BUILDINGS_LAYER).some((f) => f.id === P && f.replaced)).toBe(false);
  });

  it("the timeline's demolish pump hides a history lot in its layer after the generated one", async () => {
    const { h, map } = await mount({ historyLots: [P] });
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [P], remove: [] } });
    expect(map.getFeatureState({ ...FS, id: P })).toEqual({ replaced: true });
    // The timeline takes over (revision 0 clears every state), then its entry acts on the lot.
    h.applyTimeline({
      revision: 0,
      cells: [],
      removedCells: [],
      demolish: [{ parcelId: P, day: 100, until: 200 }]
    });
    h.setTime(50);
    await expect.poll(() => map.getFeatureState({ ...FS, id: P }).replaced ?? false).toBe(false);
    h.setTime(150);
    await expect.poll(() => map.getFeatureState({ ...FS, id: P }).replaced).toBe(true);
    await atParcel(map);
    const drawn = drawnAt(map, HISTORY_BUILDINGS_LAYER).filter((f) => f.id === P);
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((f) => f.replaced)).toBe(true);
    h.setTime(250);
    await expect.poll(() => map.getFeatureState({ ...FS, id: P }).replaced ?? false).toBe(false);
  });

  it('changing the input moves lots between the layers and leaves none hidden', async () => {
    const { screen, h, map } = await mount({ historyLots: [P] });
    h.applyGenerated({ revision: 0, cells: [], removedCells: [], hide: { add: [P], remove: [] } });
    await screen.rerender({ historyLots: [Q] });
    await atParcel(map);
    // P is back in the main layer, still hidden (the hide is the controller's, not the input's).
    expect(
      drawnAt(map, BUILDINGS_LAYER)
        .filter((f) => f.id === P)
        .every((f) => f.replaced)
    ).toBe(true);
    expect(drawnAt(map, HISTORY_BUILDINGS_LAYER).map((f) => f.id)).not.toContain(P);
    h.applyGenerated({ revision: 1, cells: [], removedCells: [], hide: { add: [], remove: [P] } });
    await screen.rerender({ historyLots: undefined });
    await atParcel(map);
    expect(map.getLayer(HISTORY_BUILDINGS_LAYER)).toBeUndefined();
    expect(map.getLayer(HISTORY_DEPTH_LAYER)).toBeUndefined();
    expect(map.getFilter(BUILDINGS_LAYER) ?? null).toBeNull();
    const main = drawnAt(map, BUILDINGS_LAYER).filter((f) => f.id === P);
    expect(main.length).toBeGreaterThan(0);
    expect(main.some((f) => f.replaced)).toBe(false);
  });

  it('an empty input is none', async () => {
    const { map } = await mount({ historyLots: [] });
    expect(map.getLayer(HISTORY_BUILDINGS_LAYER)).toBeUndefined();
    expect(map.getLayer(HISTORY_DEPTH_LAYER)).toBeUndefined();
    expect(map.getFilter(BUILDINGS_LAYER) ?? null).toBeNull();
  });

  it('the theme change repaints the history layer as the main one', async () => {
    const { screen, map } = await mount({ theme: 'light', historyLots: [P] });
    const color = () => [
      map.getPaintProperty(BUILDINGS_LAYER, 'fill-extrusion-color'),
      map.getPaintProperty(HISTORY_BUILDINGS_LAYER, 'fill-extrusion-color')
    ];
    const light = color();
    await screen.rerender({ theme: 'dark' });
    await expect.poll(() => color()).not.toEqual(light);
    const [main, history] = color();
    expect(history).toEqual(main);
    expect(map.getPaintProperty(HISTORY_DEPTH_LAYER, 'fill-extrusion-color')).toEqual(main);
    expect(map.getPaintProperty(HISTORY_DEPTH_LAYER, 'fill-extrusion-opacity')).toBeLessThan(0.01);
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

  it('retrying the buildings re-adds the history layer and its filter', async () => {
    // The failed source is logged each time it fails: at first, and again after Retry.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failures = () =>
      warn.mock.calls.filter((c) => String(c[0]).includes('source "buildings" failed')).length;
    const broken = { ...manifest, buildingsTiles: `${FIXTURE}missing-buildings.pmtiles` };
    const { map } = await mount({ manifest: broken, historyLots: [P] });
    const retry = page.getByRole('button', { name: 'Retry' });
    await expect.element(retry).toBeVisible();
    const before = failures();
    expect(before).toBeGreaterThan(0);
    await retry.click();
    expect(map.getLayer(BUILDINGS_LAYER)).toBeDefined();
    expect(map.getLayer(HISTORY_BUILDINGS_LAYER)).toBeDefined();
    expect(map.getLayer(HISTORY_DEPTH_LAYER)).toBeDefined();
    expect(map.getFilter(BUILDINGS_LAYER)).not.toBeNull();
    const ids = layerIds(map);
    expect(ids.indexOf(HISTORY_DEPTH_LAYER)).toBe(ids.indexOf(BUILDINGS_LAYER) - 1);
    expect(ids.indexOf(HISTORY_BUILDINGS_LAYER)).toBe(ids.indexOf(BUILDINGS_LAYER) + 1);
    await expect.poll(failures).toBeGreaterThan(before);
  });
});
