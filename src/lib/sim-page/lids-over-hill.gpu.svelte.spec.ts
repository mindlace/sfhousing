// The limits through a drag over a hill, on a real map with terrain: the mesh layer holds the zoom,
// the page's view asks for the lids by it, and the limits layer fades by it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Deck, Layer } from '@deck.gl/core';
import { MapLibreOverlay } from '@deck.gl/maplibre';
import { createMapGround } from '$lib/map/ground/map-ground';
import { LIMITS_LAYER_ID, heightLimitsLayer } from '$lib/map/height/limits-layer';
import { LIDS_FADE } from '$lib/map/height/limits-style';
import { tinyLimits, toLngLat } from '$lib/map/height/test/fixtures';
import type { HeightLids } from '$lib/map/height/types';
import { createLotRuntime } from '$lib/map/mesh/lot-control';
import { coreWorker } from '$lib/map/mesh/test/core-worker';
import { mountMeshMap, type MeshMap } from '$lib/map/mesh/test/gpu-map';
import { groundBody } from '$lib/map/mesh/test/ground-vertices';
import { hillGrid } from '$lib/map/test/hill-grid';
import { LidRequest } from './lid-request';
import { watchMapView } from './map-view';

const AT = toLngLat(11.43, 70.96);
/** Rises east, 1 in 5, from 0 at AT to 200 m and no more. */
const RAMP = hillGrid((e) => Math.min(200, Math.max(0, e / 5)), { at: AT, spanM: 2600 });

describe('the limits over a hill', () => {
  let m: MeshMap | null = null;
  let url = '';
  afterEach(() => {
    m?.destroy();
    m = null;
    URL.revokeObjectURL(url);
  });

  /** Drags the mouse east by that many px, the map after it, and lets go. */
  async function dragEast({ map, frame, settle }: MeshMap, px: number) {
    const canvas = map.getCanvas();
    const { left, top, width, height } = canvas.getBoundingClientRect();
    const send = (type: string, dx: number, buttons: number) =>
      canvas.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons,
          clientX: left + width / 2 + dx,
          clientY: top + height / 2
        })
      );
    const ended = new Promise<void>((r) => map.once('moveend', () => r()));
    send('mousedown', 0, 1);
    for (const share of [0.1, 0.4, 0.7, 1]) {
      send('mousemove', px * share, 1);
      await frame();
    }
    send('mouseup', px, 0);
    await ended;
    await settle();
  }

  it('a pan over a hill at 14.6 keeps its lids, and how strong they are', async () => {
    url = URL.createObjectURL(new Blob([await groundBody(RAMP)]));
    const ground = createMapGround({ terrain: 't', ground: 'g' });
    // from the top down: the zoom comes out lower
    const from = toLngLat(11.43 + 700, 70.96);
    m = await mountMeshMap({
      camera: { center: from, zoom: 14.6, pitch: 60, bearing: 0 },
      terrain: RAMP,
      interactive: true,
      runtime: createLotRuntime({ ground }),
      layerOptions: {
        meshArchiveUrl: 'mesh',
        ground,
        groundUrl: url,
        createWorker: coreWorker([])
      }
    });
    const { map } = m;
    const errors: unknown[] = [];
    const overlay = new MapLibreOverlay({
      interleaved: true,
      layers: [],
      onError: (e: Error) => void errors.push(e)
    });
    map.addControl(overlay);
    const { city, lids } = tinyLimits();
    const show = vi.fn((l: HeightLids | null) =>
      overlay.setProps({
        layers: [
          heightLimitsLayer({ city, lids: l, mode: { kind: 'plain' }, theme: 'light', ground })
        ]
      })
    );
    const request = vi.fn(async () => ({ ok: true as const, lids, missing: 0 }));
    const asks = new LidRequest({ request, show });
    const stop = watchMapView(map, ground, ({ zoom, bbox }) =>
      asks.want(zoom >= LIDS_FADE[0] ? bbox : null)
    );
    const glaze = () => {
      const { layerManager } = (
        overlay as unknown as {
          _deck: Deck & { layerManager: { getLayers(): Layer[] } | null };
        }
      )._deck;
      return layerManager?.getLayers().find((l) => l.id === `${LIMITS_LAYER_ID}-glaze`)?.props;
    };
    // deck starts, the ground comes and the lids are draped, all by frames
    for (let i = 0; i < 600 && !glaze()?.visible; i++) await m.frame();
    expect(glaze()?.visible).toBe(true);
    const { opacity } = glaze()!;
    expect(opacity).toBeGreaterThan(0);
    await dragEast(m, 90);
    expect(map.getZoom()).toBeLessThan(LIDS_FADE[0]);
    expect(map.getZoom() + ground.view.gateShift).toBeCloseTo(14.6, 6);
    expect(request).toHaveBeenCalledTimes(2);
    expect(show).not.toHaveBeenCalledWith(null);
    expect(glaze()).toMatchObject({ visible: true });
    expect(glaze()!.opacity).toBeCloseTo(opacity, 4);
    expect(errors).toEqual([]);
    stop();
  });
});
