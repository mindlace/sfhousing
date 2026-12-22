// Strokes over real drawn ground: what a hill hides is not painted.
import { afterEach, expect, it, vi } from 'vitest';
import type { GroundGrid } from '$lib/data/ground-codec';
import { groundAt } from '$lib/data/ground-codec';
import { sightLiftM } from '$lib/map/ground/depth';
import { createMapGround } from '$lib/map/ground/map-ground';
import { groundAtPixel, groundInSight } from '$lib/map/ground/pixel';
import { mountMeshMap, type MeshMap } from '$lib/map/mesh/test/gpu-map';
import { hillGrid, offset, RUSSIAN_HILL } from '$lib/map/test/hill-grid';
import { emptyPlan, project, type PlanOp } from '$lib/plan';
import { BrushController, type ControllerMap } from './BrushController.svelte';
import { createEditor } from './editor.svelte';
import { loadOverlayCtors } from './overlay';
import { BrushState } from './state.svelte';

const SIZE = { width: 1200, height: 800 };
const RADIUS_M = 20;

let open: (() => void) | null = null;
afterEach(() => {
  open?.();
  open = null;
});

interface Stage {
  m: MeshMap;
  /** The canvas point of the ground that many metres north of the centre. */
  at(northM: number): [x: number, y: number];
  /** A pressed drag through the canvas points; the ops it commits. */
  drag(points: [number, number][]): PlanOp[];
  /** Every call of `groundInSight`. */
  looked: ReturnType<typeof vi.fn>;
}

/** Pitch 60, looking north from the south; the ground's height is that of the metres north. */
async function mount(heightAt: ((northM: number) => number) | null): Promise<Stage> {
  const grid: GroundGrid | null = heightAt && hillGrid((_, n) => heightAt(n), { spanM: 4000 });
  const m = await mountMeshMap({
    camera: { center: RUSSIAN_HILL, zoom: 16, pitch: 60, bearing: 0 },
    size: [SIZE.width, SIZE.height],
    ...(grid ? { terrain: grid } : {})
  });
  await m.settle();
  const ground = createMapGround(grid ? { terrain: 't', ground: 'g' } : null);
  if (grid) ground.arrive(grid);
  const clipOf = (p: [number, number, number]) => m.layer!.clipOf(p);
  const looked = vi.fn((lng: number, lat: number) => {
    const heightM = groundAt(grid!, lng, lat) + sightLiftM(m.map.getZoom());
    return groundInSight(m.map, SIZE, [lng, lat, heightM], clipOf);
  });
  const ops: PlanOp[] = [];
  const state = new BrushState({ fine: true, storage: null });
  state.phase = 'ready';
  state.setRadius(RADIUS_M);
  const ctl = new BrushController({
    handle: {
      ground,
      groundAtPixel: (x, y) => groundAtPixel(m.map, x, y, clipOf)?.lngLat ?? null,
      groundInSight: looked,
      setPanEnabled: () => {},
      setOverlayLayers: () => {}
    },
    map: m.map as unknown as ControllerMap,
    client: {
      datasetVersion: 'fixture-0',
      commit: (op) => ops.push(op),
      undo: () => 0,
      prefetch: () => {}
    },
    editor: createEditor(emptyPlan('fixture-0')),
    state,
    layers: await loadOverlayCtors(),
    raf: () => 0,
    cancelRaf: () => {}
  });
  ctl.attach();
  open = () => {
    ctl.destroy();
    state.destroy();
    m.destroy();
  };
  const box = m.map.getCanvasContainer();
  const event = (type: string, [x, y]: [number, number]) => {
    const { left, top } = box.getBoundingClientRect();
    m.map.getCanvas().dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: left + x,
        clientY: top + y,
        pointerId: 1,
        pointerType: 'mouse',
        button: type === 'pointermove' ? -1 : 0,
        isPrimary: true
      })
    );
  };
  return {
    m,
    looked,
    at(northM) {
      const [x, y] = m.screen(offset(0, northM), heightAt ? heightAt(northM) : 0);
      return [x, y];
    },
    drag(points) {
      ops.length = 0;
      event('pointerdown', points[0]);
      for (const p of points.slice(1)) event('pointermove', p);
      event('pointerup', points[points.length - 1]);
      return [...ops];
    }
  };
}

/** Whether a lot that many metres north, on the line of the stroke, lies under one of the ops. */
function paints(ops: PlanOp[], northM: number): boolean {
  const [px, py] = project(...offset(0, northM));
  return ops.some(({ path, radiusM }) =>
    path.some((b, i) => {
      const [ax, ay] = project(...(path.at(i && i - 1) ?? b));
      const [bx, by] = project(...b);
      const [dx, dy] = [bx - ax, by - ay];
      const len = dx * dx + dy * dy;
      const t = len ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
      return Math.hypot(px - ax - t * dx, py - ay - t * dy) <= radiusM;
    })
  );
}
const between = (from: number, to: number) =>
  Array.from({ length: Math.floor((to - from) / 20) + 1 }, (_, i) => from + 20 * i);
/** Points from one canvas point to another, `stepPx` apart or a little less. */
function line(a: [number, number], b: [number, number], stepPx: number): [number, number][] {
  const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / stepPx);
  return Array.from({ length: n + 1 }, (_, i) => [
    a[0] + ((b[0] - a[0]) * i) / n,
    a[1] + ((b[1] - a[1]) * i) / n
  ]);
}

/** Up to a crest of 150 m, down 1 in 1 to a floor at 20 m, up the far hill from 350 m. */
const ridge = (n: number) => {
  if (n < 0) return Math.max(0, 150 + 0.3 * n);
  if (n < 130) return 150 - n;
  return n < 350 ? 20 : Math.min(180, 20 + 0.4 * (n - 350));
};

it('leaves out the valley behind a crest the stroke goes over', async () => {
  const { at, drag } = await mount(ridge);
  for (const stepPx of [4, 25]) {
    const ops = drag(line(at(-200), at(500), stepPx));
    const lots = between(-200, 500);
    // the crest's far side is out of sight to where the view over it comes down, 220 m or so on
    expect(
      lots.filter((n) => n >= 40 && n <= 180 && paints(ops, n)),
      `${stepPx} px a move`
    ).toEqual([]);
    expect(lots.filter((n) => (n <= -40 || n >= 300) && !paints(ops, n))).toEqual([]);
    expect(ops).toHaveLength(2);
  }
});

it('paints the near brow and the far slope of a jump over a valley, and not the valley', async () => {
  // a brow that falls 1 in 10 for 80 m, 1 in 1 to a floor, then the far hill
  const { at, drag } = await mount((n) => {
    if (n < 0) return Math.max(0, 150 + 0.3 * n);
    if (n < 80) return 150 - 0.1 * n;
    if (n < 200) return 142 - (n - 80);
    return n < 350 ? 22 : Math.min(180, 22 + 0.4 * (n - 350));
  });
  const ops = drag([at(-100), at(500)]);
  expect(ops).toHaveLength(2);
  const lots = between(-100, 500);
  expect(lots.filter((n) => (n <= 60 || n >= 320) && !paints(ops, n))).toEqual([]);
  expect(lots.filter((n) => n >= 120 && n <= 240 && paints(ops, n))).toEqual([]);
});

it('joins a fast move up a plain slope and one down into a valley in sight', async () => {
  const up = await mount((n) => Math.max(0, 80 + 0.3 * n));
  const climb = up.drag([up.at(-200), up.at(400)]);
  expect(climb).toHaveLength(1);
  expect(between(-200, 400).every((n) => paints(climb, n))).toBe(true);
  expect(up.looked).toHaveBeenCalled();
  open!();
  const down = await mount((n) => (n < 300 ? Math.min(150, 110 - 0.3 * n) : 20));
  const descent = down.drag([down.at(-100), down.at(450)]);
  expect(descent).toHaveLength(1);
  expect(between(-100, 440).every((n) => paints(descent, n))).toBe(true);
});

it('looks for nothing on a flat map, and joins every move', async () => {
  const { m, at, drag, looked } = await mount(null);
  const ends = [at(-200), at(500)];
  const [op, ...more] = drag(ends);
  expect(more).toEqual([]);
  op.path.forEach((p, i) => {
    const { lng, lat } = m.map.unproject(ends[i]);
    expect(p[0]).toBeCloseTo(lng, 5);
    expect(p[1]).toBeCloseTo(lat, 5);
  });
  expect(op.path).toHaveLength(2);
  expect(looked).not.toHaveBeenCalled();
});
