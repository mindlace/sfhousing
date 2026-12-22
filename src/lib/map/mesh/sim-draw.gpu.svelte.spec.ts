// GPU tests of the mesh layer's sim cells (spec sec-shader): the port of the deck timelapse GPU
// spec (timelapse/timelapse-extension.gpu.svelte.spec.ts) onto the gpu-map harness. Fog is off
// unless a test asks for it; the part grid stands about 1 km north of the fixture's buildings.
// The pixel at each part's centre must fall in the class that evalPart (the CPU oracle) gives
// for the part built from its project row: evalPart(rowPartAttrs(row, revision, tallGround)).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appearanceColor } from '../appearance';
import { TOKENS } from '../palette';
import {
  floorsTopM,
  TYPOLOGY_ORDER,
  type CameraFrame,
  type Theme,
  type TimedPackedCell
} from '../types';
import { createMapGround, type MapGroundOwner } from '../ground/map-ground';
import { hillGrid, offset } from '../test/hill-grid';
import { timelineLookups } from '../fixtures/timeline-lookups';
import { GHOST_ALPHA, PULSE_FRONT_MS, PULSE_MS, PULSE_RISE } from '../timelapse/constants';
import { TALL_GROUND } from '../timelapse/encode';
import { evalPart } from '../timelapse/state';
import type { PartAttrs, PartEval, TimelineClock } from '../timelapse/types';
import { easeOutCubic, RISE_MS } from '../generated-controller';
import { packTimedCell } from '../pack-timed';
import { localFrame } from '$lib/generator/geo';
import { GROUND_FTF_M } from '$lib/generator/constants';
import type { GroundGrid } from '$lib/data/ground-codec';
import type { ModelMesh } from './lot-control';
import { createLotRuntime } from './lot-control';
import { fadeForZoom, lightUniform, meshLook, type Vec3 } from './look';
import { revisionsOf, rowPartAttrs } from './project-rows';
import { groundBody } from './test/ground-vertices';
import { mountMeshMap, type MeshMap } from './test/gpu-map';
import {
  B,
  SIM_CENTRE,
  STATE_CELL,
  STATE_DAYS,
  bigCell,
  building,
  item,
  square,
  stateItems
} from './test/sim-cells';

type Rgb = [number, number, number];
type PixelClass = 'hidden' | 'planning' | 'permit' | 'ready' | 'palette' | 'dying' | 'dying-floor';

/** Per-channel tolerance (0–255) for a pixel to match its class prototype. */
const TOL = 6;
const TOP: CameraFrame = { center: SIM_CENTRE, zoom: 16, pitch: 0, bearing: 0 };
const PARTS = STATE_CELL.partCount;
const REVISION = revisionsOf(STATE_CELL).partRevision;

const hexRgb = (hex: string): Rgb => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
};
const land = (theme: Theme): Rgb => hexRgb(TOKENS[theme].land);
const diff = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i])));
const to01 = (c: Rgb): Vec3 => c.map((v) => v / 255) as Vec3;
const to255 = (c: Vec3): Rgb => c.map((v) => v * 255) as Rgb;

/**
 * The shader's fill-extrusion lighting (shaders.ts FILL_EXTRUSION_LIGHT_GLSL) of a 0–1 colour on
 * a face with outward normal n (tile frame: x east, y south); a wall's gradient is the clamp's
 * floor, as for every part under about 100 m.
 */
function lit(rgb: Vec3, n: Vec3, bearing: number): Vec3 {
  const { dir, intensity } = lightUniform(undefined, bearing);
  const lum = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  const d = Math.min(1, Math.max(0, -n[0] * dir[0] - n[1] * dir[1] + n[2] * dir[2]));
  let directional = 1 - intensity + (Math.max(1 - lum + intensity, 1) - (1 - intensity)) * d;
  if (Math.abs(n[2]) < 0.01) directional *= 0.7 + (0.98 - 0.7) * (1 - intensity);
  return rgb.map((v) => Math.min(1, Math.max(0, (v + 0.03) * directional))) as Vec3;
}
const ROOF: Vec3 = [0, 0, 1];

/** `c` (0–1) at alpha `a` over the opaque background `bg` (0–255). */
const over = (c: Vec3, a: number, bg: Rgb): Rgb =>
  c.map((v, i) => a * v * 255 + (1 - a) * bg[i]) as Rgb;

function fillOf(theme: Theme, cell: TimedPackedCell, k: number): Vec3 {
  const rgba = appearanceColor(theme, TYPOLOGY_ORDER[cell.partTypology[k]], cell.partAppearance[k]);
  return to01(rgba.slice(0, 3) as Rgb);
}

/** Each class's expected pixel for part k on a face with normal n, where evalPart gives e. */
function prototypes(
  theme: Theme,
  bg: Rgb,
  cell: TimedPackedCell,
  k: number,
  e: PartEval,
  n: Vec3 = ROOF,
  bearing = 0,
  looks: Theme = theme
): Record<PixelClass, Rgb> {
  const t = TOKENS[looks];
  const a = GHOST_ALPHA[looks];
  const f = e.state === 'dying' ? e.alpha : 1;
  const fill = lit(fillOf(looks, cell, k), n, bearing);
  const tint = (name: 'planning' | 'permit' | 'ready' | 'dying') =>
    to01(hexRgb(t[`tl-ghost-${name}`]));
  const dying = tint('dying');
  return {
    hidden: bg,
    planning: over(lit(tint('planning'), n, bearing), a, bg),
    permit: over(lit(tint('permit'), n, bearing), a, bg),
    ready: over(lit(tint('ready'), n, bearing), a, bg),
    palette: to255(fill),
    dying: over(lit(dying, n, bearing), 1.5 * a * f, bg),
    'dying-floor': over(fill.map((v, i) => 0.4 * v + 0.6 * dying[i]) as Vec3, f, bg)
  };
}

function classify(px: readonly number[], protos: Record<PixelClass, Rgb>): string {
  let best = 'unmatched';
  let bestD = Infinity;
  for (const [name, p] of Object.entries(protos)) {
    const d = diff(p, px);
    if (d < bestD) [best, bestD] = [name, d];
  }
  return bestD <= TOL ? best : 'unmatched';
}

/** The class seen top-down: a constructing part shows its ghost (ready) roof above zCut. */
function expectedClass(e: PartEval): PixelClass {
  if (e.state === 'constructing') return 'ready';
  if (e.state === 'complete') return 'palette';
  return e.state;
}

/** The class of a side-wall point h metres up, seen from outside. */
function expectedSideClass(e: PartEval, h: number): PixelClass {
  if (e.state === 'constructing') return h < e.zCutM ? 'palette' : 'ready';
  if (e.state === 'dying' && h < e.zCutM) return 'dying-floor';
  return expectedClass(e);
}

/** Part k's ring as lng/lat. */
function ringOf(cell: TimedPackedCell, k: number): [number, number][] {
  const out: [number, number][] = [];
  for (let v = cell.startIndices[k]; v < cell.startIndices[k + 1]; v++)
    out.push([cell.positions[2 * v], cell.positions[2 * v + 1]]);
  return out;
}
const lo = (r: [number, number][], i: 0 | 1) => Math.min(...r.map((v) => v[i]));
const hi = (r: [number, number][], i: 0 | 1) => Math.max(...r.map((v) => v[i]));
const mid = (r: [number, number][], i: 0 | 1) => (lo(r, i) + hi(r, i)) / 2;
/** The centre of part k's bounding box: a closing duplicate vertex cannot bias it. */
const centreOf = (cell: TimedPackedCell, k: number): [number, number] => {
  const r = ringOf(cell, k);
  return [mid(r, 0), mid(r, 1)];
};

let open: MeshMap | null = null;
afterEach(() => {
  open?.destroy();
  open = null;
});

/** Frames until no sim op waits (every cell swapped in), then the map settles. */
async function simSettled(m: MeshMap): Promise<void> {
  for (let i = 0; i < 400 && m.runtime.simBuildings.pending > 0; i++) await m.frame();
  expect(m.runtime.simBuildings.pending).toBe(0);
  await m.settle();
}

interface Mount {
  theme?: Theme;
  camera?: CameraFrame;
  fog?: boolean;
  now?: () => number;
  cell?: TimedPackedCell | null;
}
async function mountSim(o: Mount = {}): Promise<MeshMap> {
  const runtime = createLotRuntime(o.now ? { now: o.now } : {});
  const m = await mountMeshMap({
    theme: o.theme ?? 'light',
    fog: o.fog ?? false,
    camera: o.camera ?? TOP,
    runtime
  });
  open = m;
  await m.settle();
  const cell = o.cell === undefined ? STATE_CELL : o.cell;
  if (cell) {
    runtime.simBuildings.setTimelineCell(cell, timelineLookups);
    await simSettled(m);
  }
  return m;
}

function setDay(m: MeshMap, day: number, theme: Theme, pulse: TimelineClock['pulse'] = null) {
  m.runtime.simBuildings.setClock({ day, theme, pulse });
}

/** What the shader builds for part k of the state cell from its live row. */
function attrsOf(m: MeshMap, cell: TimedPackedCell, k: number): PartAttrs {
  const s = cell.partSlot[k];
  const row = m.runtime.rows.rowOf(cell.slotProjectIds[s])!;
  const tall = TALL_GROUND.has(cell.partTypology[k]);
  return rowPartAttrs(m.runtime.rows.read(row), revisionsOf(cell).partRevision[k], tall);
}

/** Each part's class on `day`, as got and as evalPart wants it. */
async function classesOn(
  m: MeshMap,
  cell: TimedPackedCell,
  day: number,
  theme: Theme,
  bg: Rgb,
  looks: Theme = theme
): Promise<{ got: string[]; want: string[] }> {
  setDay(m, day, theme);
  await m.frame();
  const got: string[] = [];
  const want: string[] = [];
  for (let k = 0; k < cell.partCount; k++) {
    const e = evalPart(attrsOf(m, cell, k), day);
    const px = m.pixelAt(centreOf(cell, k), cell.partTopM[k]);
    got.push(
      `${day - B} part ${k}: ${classify(px, prototypes(theme, bg, cell, k, e, ROOF, 0, looks))} rgb(${px})`
    );
    want.push(`${day - B} part ${k}: ${expectedClass(e)} rgb(${px})`);
  }
  return { got, want };
}

describe('the mesh layer draws sim cells', () => {
  it('the 12 days cover every evalPart rule', () => {
    // The oracle as the GPU test reads it: the row the store holds for each project.
    const runtime = createLotRuntime();
    runtime.simBuildings.setTimelineCell(STATE_CELL, timelineLookups);
    const attrs = (k: number) => {
      const s = STATE_CELL.partSlot[k];
      const row = runtime.rows.rowOf(STATE_CELL.slotProjectIds[s])!;
      const tall = TALL_GROUND.has(STATE_CELL.partTypology[k]);
      return rowPartAttrs(runtime.rows.read(row), REVISION[k], tall);
    };
    expect(PARTS).toBe(5);
    expect([...STATE_CELL.partSlot]).toEqual([0, 1, 1, 2, 3]);
    const seen = new Set<string>();
    for (const day of STATE_DAYS)
      for (let k = 0; k < PARTS; k++) {
        const a = attrs(k);
        const e = evalPart(a, day);
        seen.add(e.state);
        if (e.state === 'hidden' && day < a.ghostFrom) seen.add('hidden:before');
        if (e.state === 'hidden' && a.endKind === 2 && day >= a.endDay) seen.add('hidden:dead');
        const byWindow = day >= a.ghostFrom && (day < a.partFrom || day >= a.partTo);
        const sibling = [...STATE_CELL.partSlot].some(
          (s, j) =>
            j !== k && s === STATE_CELL.partSlot[k] && evalPart(attrs(j), day).state !== 'hidden'
        );
        if (e.state === 'hidden' && byWindow && sibling)
          seen.add(day < a.partFrom ? 'window:before' : 'window:after');
        if (e.state === 'constructing') seen.add(e.zCutM === 0 ? 'cut:zero' : 'cut:floors');
        if (
          e.state === 'constructing' &&
          e.zCutM > 0 &&
          (day - a.constructionDay) / a.constructionTypicalDays > 0.9
        )
          seen.add('cut:cap');
        if (e.state === 'dying') seen.add(e.alpha === 1 ? 'dying:hold' : 'dying:fade');
        if (e.state === 'dying' && e.zCutM > 0) seen.add('dying:floors');
        if (a.stories === 0 && day >= a.completeDay) seen.add(`footprint-complete:${e.state}`);
      }
    expect([...seen].sort()).toEqual(
      [
        'complete',
        'constructing',
        'cut:cap',
        'cut:floors',
        'cut:zero',
        'dying',
        'dying:fade',
        'dying:floors',
        'dying:hold',
        'footprint-complete:ready',
        'hidden',
        'hidden:before',
        'hidden:dead',
        'permit',
        'planning',
        'ready',
        'window:after',
        'window:before'
      ].sort()
    );
  });

  for (const theme of ['light', 'dark'] as const) {
    it(`each part's centre pixel has the evalPart class on all 12 days (${theme})`, async () => {
      const m = await mountSim({ theme });
      expect(m.layer!.stats().simCells).toBe(1);
      const got: string[] = [];
      const want: string[] = [];
      for (const day of STATE_DAYS) {
        const r = await classesOn(m, STATE_CELL, day, theme, land(theme));
        got.push(...r.got);
        want.push(...r.want);
      }
      expect(got).toEqual(want);
    });
  }

  // Seen from outside at pitch 60, a wall point h metres up shows the solid/ghost split at zCut.
  // fx-1 (SW) is seen on its west wall from the west (bearing 90); fx-3 (NW) on its north wall
  // from the north (bearing 180). The probe is the middle of the wall's bounding-box side.
  const SIDE_CASES: { k: number; bearing: 90 | 180; h: number; day: number }[] = [
    { k: 0, bearing: 90, h: 6, day: B + 320 }, // ready ghost
    { k: 0, bearing: 90, h: 6, day: B + 600 }, // constructing, zCut 3.1: ghost above the cut
    { k: 0, bearing: 90, h: 2, day: B + 600 }, // constructing, zCut 3.1: solid below the cut
    { k: 0, bearing: 90, h: 6, day: B + 1100 }, // constructing, capped zCut 12.4: solid
    { k: 0, bearing: 90, h: 6, day: B + 1250 }, // complete: solid
    { k: 3, bearing: 180, h: 3, day: B + 600 }, // constructing, zCut 4.5: solid
    { k: 3, bearing: 180, h: 9, day: B + 800 }, // dying above the frozen zCut 7.6: red ghost
    { k: 3, bearing: 180, h: 3, day: B + 800 }, // dying below the frozen zCut: red-tinted floors
    { k: 3, bearing: 180, h: 3, day: B + 950 }, // the same floors, fading
    { k: 3, bearing: 180, h: 3, day: B + 1100 } // hidden after death: vacant lot
  ];

  it('side walls split solid below zCut and ghost above it, as evalPart gives', async () => {
    const m = await mountSim();
    const got: string[] = [];
    const want: string[] = [];
    for (const { k, bearing, h, day } of SIDE_CASES) {
      m.map.jumpTo({ center: SIM_CENTRE, zoom: 16, pitch: 60, bearing });
      setDay(m, day, 'light');
      await m.frame();
      const ring = ringOf(STATE_CELL, k);
      // West wall: the smallest longitude, outward normal west; north wall: the largest latitude.
      const at: [number, number] =
        bearing === 90 ? [lo(ring, 0), mid(ring, 1)] : [mid(ring, 0), hi(ring, 1)];
      const n: Vec3 = bearing === 90 ? [-1, 0, 0] : [0, -1, 0];
      const [x, y] = m.screen(at, h);
      expect(x > 2 && x < 254 && y > 2 && y < 254).toBe(true);
      const e = evalPart(attrsOf(m, STATE_CELL, k), day);
      const px = m.pixelAt(at, h);
      const protos = prototypes('light', land('light'), STATE_CELL, k, e, n, bearing);
      const tag = `${day - B} part ${k} h ${h}`;
      got.push(`${tag}: ${classify(px, protos)} rgb(${px})`);
      want.push(`${tag}: ${expectedSideClass(e, h)} rgb(${px})`);
    }
    expect(got).toEqual(want);
  });

  /**
   * The roof's far edge in part k's column, seen from the south at pitch 60 centred on the part:
   * scanning up from the part's ground centre, the last row that is not background.
   */
  async function roofRow(
    m: MeshMap,
    cell: TimedPackedCell,
    k: number,
    day: number,
    pulse: TimelineClock['pulse']
  ): Promise<number> {
    const centre = centreOf(cell, k);
    m.map.jumpTo({ center: centre, zoom: 16, pitch: 60, bearing: 0 });
    setDay(m, day, 'light', pulse);
    await m.frame();
    const [x, y0] = m.screen(centre, 0);
    const buf = m.pixels();
    const w = Math.sqrt(buf.length / 4);
    const bg = land('light');
    let y = Math.floor(y0);
    for (; y > 0; y--) {
      const i = ((w - 1 - (y - 1)) * w + Math.floor(x)) * 4;
      if (diff([buf[i], buf[i + 1], buf[i + 2]], bg) <= TOL) break;
    }
    return y;
  }
  const pulseAt = (nowMs: number, centre: [number, number]) => ({
    centre,
    startMs: 0,
    durationMs: PULSE_MS,
    nowMs
  });

  it('the pulse raises a complete part, not a ghost one, and settles', async () => {
    const m = await mountSim();
    const times = Array.from({ length: PULSE_MS / 25 }, (_, i) => 25 * i);
    const c0 = centreOf(STATE_CELL, 0);
    const c3 = centreOf(STATE_CELL, 3);
    const completeRest = await roofRow(m, STATE_CELL, 0, B + 1250, null);
    let completeMid = Infinity;
    for (const t of times)
      completeMid = Math.min(
        completeMid,
        await roofRow(m, STATE_CELL, 0, B + 1250, pulseAt(t, c0))
      );
    const completeEnd = await roofRow(m, STATE_CELL, 0, B + 1250, pulseAt(PULSE_MS, c0));
    const ghostRest = await roofRow(m, STATE_CELL, 3, B + 320, null);
    const ghostRows = new Set<number>();
    for (const t of times) ghostRows.add(await roofRow(m, STATE_CELL, 3, B + 320, pulseAt(t, c3)));
    expect(completeRest).toBeGreaterThan(0);
    expect(completeRest).toBeLessThan(256);
    expect(ghostRest).toBeLessThan(256);
    // Rows count down from the top: a taller part's roof is a smaller row.
    expect(completeMid).toBeLessThan(completeRest - 1);
    expect(completeEnd).toBe(completeRest);
    expect([...ghostRows]).toEqual([ghostRest]);
  });

  it('the pulse sweeps out from its centre', async () => {
    const m = await mountSim();
    const c0 = centreOf(STATE_CELL, 0);
    const away: [number, number] = [c0[0] + 0.05, c0[1] + 0.05];
    const rest = await roofRow(m, STATE_CELL, 0, B + 1250, null);
    const near = (t: number) => roofRow(m, STATE_CELL, 0, B + 1250, pulseAt(t, c0));
    const far = (t: number) => roofRow(m, STATE_CELL, 0, B + 1250, pulseAt(t, away));
    expect(await near(300)).toBeLessThan(rest - 1);
    expect(await far(300)).toBe(rest);
    expect(await near(600)).toBe(rest);
    expect(await far(600)).toBeLessThan(rest - 1);
  });

  it("a rising /p part grows over RISE_MS from its row's rise start", async () => {
    let now = 5000;
    const m = await mountSim({ cell: null, now: () => now });
    const cell = bigCell(10, 'gen-rise');
    const T0 = 5000;
    m.runtime.simBuildings.setGeneratedCell(cell, { fromSlot: 0, startMs: T0 });
    await simSettled(m);
    const ring = ringOf(cell, 0);
    const far: [number, number] = [mid(ring, 0), hi(ring, 1)];
    const topM = cell.partTopM[0];
    const rows: string[] = [];
    const want: string[] = [];
    for (const dt of [50, 100, 200, 300, 400, 800]) {
      now = T0 + dt;
      const got = await roofRow(m, cell, 0, B, null);
      const h = topM * easeOutCubic(Math.min(1, dt / RISE_MS));
      const expected = Math.round(m.screen(far, h)[1]);
      rows.push(`${dt}: ${Math.abs(got - expected) <= 2 ? 'ok' : `row ${got}`}`);
      want.push(`${dt}: ok`);
    }
    expect(rows).toEqual(want);
    // Grown: still at full height long after.
    now = T0 + 10 * RISE_MS;
    expect(
      Math.abs((await roofRow(m, cell, 0, B, null)) - Math.round(m.screen(far, topM)[1]))
    ).toBeLessThanOrEqual(2);
  });

  it('the map keeps drawing while a /p rise grows, and stops once it has grown', async () => {
    let now = 5000;
    const m = await mountSim({ cell: null, now: () => now });
    const cell = bigCell(10, 'gen-rise-repaint');
    m.runtime.simBuildings.setGeneratedCell(cell, { fromSlot: 0, startMs: now });
    await simSettled(m);
    let renders = 0;
    const count = () => renders++;
    m.map.on('render', count);
    const frames = async (n: number) => {
      for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
    };
    // The rise swapped in at 5000; the clock holds inside it, so nothing else asks for frames.
    now = 5000 + RISE_MS / 2;
    m.map.triggerRepaint();
    await frames(6);
    expect(renders).toBeGreaterThanOrEqual(4);
    // Grown: one more frame draws it at full height, then the map rests.
    now = 5000 + RISE_MS;
    await frames(2);
    const settledAt = renders;
    await frames(6);
    expect(renders - settledAt).toBe(0);
    m.map.off('render', count);
  });

  it('the preview draws at its opacity', async () => {
    const m = await mountSim({ cell: null });
    const cell = bigCell(10, 'preview');
    m.runtime.simBuildings.setPreview({ pack: cell, opacity: 0.5 });
    await simSettled(m);
    const at = centreOf(cell, 0);
    const fill = lit(fillOf('light', cell, 0), ROOF, 0);
    const half = m.pixelAt(at, cell.partTopM[0]);
    expect(diff(half, over(fill, 0.5, land('light'))), `${half}`).toBeLessThanOrEqual(TOL);
    const uploads = vi.spyOn(m.runtime.simBuildings, 'takeSwaps');
    m.runtime.simBuildings.setPreview({ pack: cell, opacity: 0.25 });
    await m.frame();
    const quarter = m.pixelAt(at, cell.partTopM[0]);
    expect(diff(quarter, over(fill, 0.25, land('light'))), `${quarter}`).toBeLessThanOrEqual(TOL);
    expect(uploads.mock.results.every((r) => (r.value as unknown[]).length === 0)).toBe(true);
  });

  it('a date-only change redraws from the row: no cell upload', async () => {
    const m = await mountSim();
    const before = await classesOn(m, STATE_CELL, B + 1250, 'light', land('light'));
    expect(before.got).toEqual(before.want);
    const sim = m.runtime.simBuildings;
    const remeshes = sim.stats().remeshes;
    const cells = m.layer!.stats().simCells;
    const uploads = vi.spyOn(sim, 'takeSwaps');
    const shifted = packTimedCell(STATE_CELL.cellId, stateItems(700));
    sim.setTimelineCell(shifted, timelineLookups);
    expect(sim.pending).toBe(0);
    expect(sim.stats().remeshes).toBe(remeshes);
    const after = await classesOn(m, shifted, B + 1250, 'light', land('light'));
    expect(after.got).toEqual(after.want);
    // The classes did follow the new dates: fx-1 is no longer complete on the same day.
    expect(after.want).not.toEqual(before.want);
    expect(m.layer!.stats().simCells).toBe(cells);
    expect(uploads.mock.results.length).toBeGreaterThan(0);
    expect(uploads.mock.results.every((r) => (r.value as unknown[]).length === 0)).toBe(true);
  });

  it('at zoom 11.5 sim parts draw whole while the tiles are faded out', async () => {
    const cell = bigCell(300, 'gpu-far-zoom');
    const m = await mountSim({
      cell,
      camera: { center: SIM_CENTRE, zoom: 11.5, pitch: 0, bearing: 0 }
    });
    expect(fadeForZoom(11.5)).toBe(0);
    setDay(m, B + 10, 'light');
    await m.frame();
    expect(m.layer!.stats().simCellsDrawn).toBe(1);
    const want = to255(lit(fillOf('light', cell, 0), ROOF, 0));
    const [cx, cy] = m.screen(SIM_CENTRE, cell.partTopM[0]);
    const buf = m.pixels();
    const w = Math.sqrt(buf.length / 4);
    const off: string[] = [];
    // A 6×6 block: no screen-door dither drops any of it.
    for (let dy = -3; dy < 3; dy++)
      for (let dx = -3; dx < 3; dx++) {
        const x = Math.floor(cx) + dx;
        const y = Math.floor(cy) + dy;
        const i = ((w - 1 - y) * w + x) * 4;
        const px = [buf[i], buf[i + 1], buf[i + 2]];
        if (diff(px, want) > TOL) off.push(`${dx},${dy}: ${px}`);
      }
    expect(off).toEqual([]);
  });

  it('past the draw distance a sim cell is not drawn', async () => {
    // At pitch 80 a part 1.5 km north of the map centre is on screen but past the draw distance
    // (5 camera-to-centre distances); 100 m north it is well inside it.
    const cell = bigCell(10, 'gpu-draw-distance');
    const south = (m: number) => [SIM_CENTRE[0], SIM_CENTRE[1] - m / 111_320] as [number, number];
    const camera = (m: number): CameraFrame => ({
      center: south(m),
      zoom: 17,
      pitch: 80,
      bearing: 0
    });
    const m = await mountSim({ cell, fog: true, camera: camera(1500) });
    setDay(m, B + 10, 'light');
    await m.frame();
    const [x, y] = m.screen(SIM_CENTRE, 0);
    expect(x > 0 && x < 256 && y > 0 && y < 256, `${x}, ${y}`).toBe(true);
    expect(m.centreMultiple(SIM_CENTRE)).toBeGreaterThan(5);
    expect(m.layer!.stats().simCellsDrawn).toBe(0);
    // With fog off nothing limits the draw: the same view draws it.
    m.layer!.setFog(false);
    await m.frame();
    expect(m.layer!.stats().simCellsDrawn).toBe(1);
    m.layer!.setFog(true);
    m.map.jumpTo(camera(100));
    await m.frame();
    expect(m.layer!.stats().simCellsDrawn).toBe(1);
  });

  it('a theme switch recolours sim parts with no upload', async () => {
    const m = await mountSim();
    const uploads = vi.spyOn(m.runtime.simBuildings, 'takeSwaps');
    const remeshes = m.runtime.simBuildings.stats().remeshes;
    m.layer!.setTheme('dark');
    // The background stays light: only the sim colours change.
    const r = await classesOn(m, STATE_CELL, B + 1250, 'light', land('light'), 'dark');
    expect(r.got).toEqual(r.want);
    const px = m.pixelAt(centreOf(STATE_CELL, 0), STATE_CELL.partTopM[0]);
    expect(diff(px, to255(lit(fillOf('dark', STATE_CELL, 0), ROOF, 0)))).toBeLessThanOrEqual(TOL);
    expect(m.runtime.simBuildings.stats().remeshes).toBe(remeshes);
    expect(uploads.mock.results.every((x) => (x.value as unknown[]).length === 0)).toBe(true);
  });

  // Ruling S15: the ghost pass runs at the end of the mesh layer's render, after the tiles, the
  // models and the sim solids, so a ghost in front of a building blends over it and one behind it
  // is hidden by the building's depth. Fixture parcel 3512014 is a 60 m tower with nothing north.
  it('the ghost pass draws after every opaque draw: over a building before it, hidden behind it', async () => {
    const AT: [number, number] = [-122.4179679, 37.7601348];
    const local = localFrame(AT);
    const box = (y: number) =>
      [
        [-10, y - 10],
        [-10, y + 10],
        [10, y + 10],
        [10, y - 10]
      ].map(([x, yy]) => local.to(x, yy));
    const planned = (id: string, y: number) =>
      item(id, 'discretionary', { filed: B + 100, entitled: B + 200 }, { kind: 'open' }, [
        building('tower', 23, box(y), id)
      ]);
    const camera: CameraFrame = { center: AT, zoom: 16, pitch: 60, bearing: 0 };
    const m = await mountSim({ cell: null, camera });
    const tower = m.pixelAt(AT, 30);
    expect(diff(tower, land('light'))).toBeGreaterThan(20);
    const front = packTimedCell('gpu-front', [planned('gh-front', -50)]);
    const behind = packTimedCell('gpu-behind', [planned('gh-behind', 50)]);
    setDay(m, B + 120, 'light');
    m.runtime.simBuildings.setTimelineCell(behind, timelineLookups);
    await simSettled(m);
    expect(evalPart(attrsOf(m, behind, 0), B + 120).state).toBe('planning');
    // Behind the tower: the tower's depth hides it.
    expect(diff(m.pixelAt(AT, 30), tower)).toBeLessThanOrEqual(2);
    m.runtime.simBuildings.setTimelineCell(front, timelineLookups);
    await simSettled(m);
    const blended = m.pixelAt(AT, 30);
    // In front: the ghost tints the tower, not the ground behind it.
    const ghostOverLand = over(
      lit(to01(hexRgb(TOKENS.light['tl-ghost-planning'])), [0, 1, 0], 0),
      GHOST_ALPHA.light,
      land('light')
    );
    expect(diff(blended, tower), `${blended} vs tower ${tower}`).toBeGreaterThan(8);
    expect(diff(blended, ghostOverLand), `${blended}`).toBeGreaterThan(8);
  });
});

// ---- stage models (spec sec-models) ----

/** A box `half` metres each side of its anchor and `h` tall, in model metres (x east, y north). */
function boxModel(half: number, h: number): ModelMesh {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[]) => {
    const i = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    for (let k = 0; k < 4; k++) normals.push(...n);
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  const s = half;
  quad([-s, -s, h], [s, -s, h], [s, s, h], [-s, s, h], [0, 0, 1]);
  quad([-s, -s, 0], [s, -s, 0], [s, -s, h], [-s, -s, h], [0, -1, 0]);
  quad([s, -s, 0], [s, s, 0], [s, s, h], [s, -s, h], [1, 0, 0]);
  quad([s, s, 0], [-s, s, 0], [-s, s, h], [s, s, h], [0, 1, 0]);
  quad([-s, s, 0], [-s, -s, 0], [-s, -s, h], [-s, s, h], [-1, 0, 0]);
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices)
  };
}

/** The part a row model is: its row's revisions spanned first to last, a tall ground storey. */
function modelAttrsOf(m: MeshMap, projectId: string): PartAttrs {
  const r = m.runtime.rows.read(m.runtime.rows.rowOf(projectId)!);
  const a = rowPartAttrs(r, 0, true);
  return {
    ...a,
    partFrom: Math.min(...r.revisions.map((w) => w.from)),
    partTo: Math.max(...r.revisions.map((w) => w.to)),
    groundFtfM: Math.fround(GROUND_FTF_M)
  };
}

/**
 * A model pixel's classes on a face with normal n: as a part's, lit as the model shader lights
 * (gradient 1: no wall darkening), solid in the mesh's existing colour.
 */
function modelProtos(e: PartEval, n: Vec3, bearing: number): Record<PixelClass, Rgb> {
  const bg = land('light');
  const t = TOKENS.light;
  const a = GHOST_ALPHA.light;
  const f = e.state === 'dying' ? e.alpha : 1;
  const flatLit = (rgb: Vec3): Vec3 => {
    const { dir, intensity } = lightUniform(undefined, bearing);
    const lum = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    const d = Math.min(1, Math.max(0, -n[0] * dir[0] - n[1] * dir[1] + n[2] * dir[2]));
    const directional = 1 - intensity + (Math.max(1 - lum + intensity, 1) - (1 - intensity)) * d;
    return rgb.map((v) => Math.min(1, Math.max(0, (v + 0.03) * directional))) as Vec3;
  };
  const tint = (name: 'planning' | 'permit' | 'ready' | 'dying') =>
    to01(hexRgb(t[`tl-ghost-${name}`]));
  const solid = flatLit(meshLook('light').existing);
  const dying = tint('dying');
  return {
    hidden: bg,
    planning: over(flatLit(tint('planning')), a, bg),
    permit: over(flatLit(tint('permit')), a, bg),
    ready: over(flatLit(tint('ready')), a, bg),
    palette: to255(solid),
    dying: over(flatLit(dying), 1.5 * a * f, bg),
    'dying-floor': over(solid.map((v, i) => 0.4 * v + 0.6 * dying[i]) as Vec3, f, bg)
  };
}

describe('the mesh layer draws stage models from project rows', () => {
  const MODEL_H = 30;

  it("a project model takes the row's state: hidden, ghost, cut, solid, dying", async () => {
    const m = await mountSim();
    const sim = m.runtime.simBuildings;
    const model = m.runtime.control.registerModel(boxModel(6, MODEL_H));
    const at1 = centreOf(STATE_CELL, 0);
    const at3 = centreOf(STATE_CELL, 3);
    sim.assignProjectModel('fx-1', model, { anchor: at1 });
    sim.assignProjectModel('fx-3', model, { anchor: at3 });
    await m.frame();
    const got: string[] = [];
    const want: string[] = [];
    // Top down: the roof, MODEL_H up, above every cut.
    for (const [id, at] of [
      ['fx-1', at1],
      ['fx-3', at3]
    ] as const)
      for (const day of STATE_DAYS) {
        setDay(m, day, 'light');
        await m.frame();
        const e = evalPart(modelAttrsOf(m, id), day);
        const px = m.pixelAt(at, MODEL_H);
        got.push(`${id} ${day - B}: ${classify(px, modelProtos(e, ROOF, 0))} rgb(${px})`);
        want.push(`${id} ${day - B}: ${expectedClass(e)} rgb(${px})`);
      }
    // From the west at pitch 60: fx-1's west wall, solid below its cut and ghost above.
    m.map.jumpTo({ center: at1, zoom: 16, pitch: 60, bearing: 90 });
    const west: [number, number] = [
      at1[0] - 6 / (111_320 * Math.cos((at1[1] * Math.PI) / 180)),
      at1[1]
    ];
    for (const day of [B + 600, B + 1100]) {
      setDay(m, day, 'light');
      await m.frame();
      const e = evalPart(modelAttrsOf(m, 'fx-1'), day);
      expect(e.state).toBe('constructing');
      expect(e.zCutM).toBeGreaterThan(2);
      for (const h of [1, e.zCutM + 3]) {
        const px = m.pixelAt(west, h);
        const tag = `fx-1 wall ${day - B} h ${h.toFixed(1)}`;
        got.push(`${tag}: ${classify(px, modelProtos(e, [-1, 0, 0], 90))} rgb(${px})`);
        want.push(`${tag}: ${expectedSideClass(e, h)} rgb(${px})`);
      }
    }
    expect(got).toEqual(want);
  });

  it('the massing draws nothing while a project model stands in', async () => {
    const m = await mountSim();
    const sim = m.runtime.simBuildings;
    setDay(m, B + 1250, 'light');
    await m.frame();
    const c0 = centreOf(STATE_CELL, 0);
    const c3 = centreOf(STATE_CELL, 3);
    const palette0 = to255(lit(fillOf('light', STATE_CELL, 0), ROOF, 0));
    expect(diff(m.pixelAt(c0, STATE_CELL.partTopM[0]), palette0)).toBeLessThanOrEqual(TOL);
    const model = m.runtime.control.registerModel(boxModel(3, 5));
    // The model stands 200 m east of the grid: nothing of it covers the massing.
    sim.assignProjectModel('fx-1', model, { anchor: [SIM_CENTRE[0] + 0.0025, SIM_CENTRE[1]] });
    await m.frame();
    expect(diff(m.pixelAt(c0, STATE_CELL.partTopM[0]), land('light'))).toBeLessThanOrEqual(TOL);
    // Another project's massing still draws: fx-3 is planned on day 120.
    setDay(m, B + 120, 'light');
    await m.frame();
    expect(diff(m.pixelAt(c3, STATE_CELL.partTopM[3]), land('light'))).toBeGreaterThan(TOL);
    setDay(m, B + 1250, 'light');
    // A date-only change keeps the model standing in (ruling B2).
    sim.setTimelineCell(packTimedCell(STATE_CELL.cellId, stateItems(5)), timelineLookups);
    expect(sim.pending).toBe(0);
    await m.frame();
    expect(diff(m.pixelAt(c0, STATE_CELL.partTopM[0]), land('light'))).toBeLessThanOrEqual(TOL);
    sim.removeProjectModel('fx-1');
    await m.frame();
    expect(diff(m.pixelAt(c0, STATE_CELL.partTopM[0]), palette0)).toBeLessThanOrEqual(TOL);
  });

  it('the construction model shows only while its row constructs', async () => {
    const m = await mountSim();
    const sim = m.runtime.simBuildings;
    const H = 60;
    const model = m.runtime.control.registerModel(boxModel(3, H));
    sim.setConstructionModel(model);
    await m.frame();
    const c0 = centreOf(STATE_CELL, 0);
    const crane = to255(lit(meshLook('light').existing, ROOF, 0));
    const got: string[] = [];
    const want: string[] = [];
    for (const day of STATE_DAYS) {
      setDay(m, day, 'light');
      await m.frame();
      const e = evalPart(modelAttrsOf(m, 'fx-1'), day);
      const px = m.pixelAt(c0, H);
      got.push(`${day - B}: ${diff(px, crane) <= TOL ? 'crane' : 'none'}`);
      want.push(`${day - B}: ${e.state === 'constructing' ? 'crane' : 'none'}`);
    }
    expect(got).toEqual(want);
    expect(want).toContain(`${600}: crane`);
    setDay(m, B + 600, 'light');
    await m.frame();
    expect(diff(m.pixelAt(c0, H), crane)).toBeLessThanOrEqual(TOL);
    sim.setConstructionModel(null);
    setDay(m, B + 600, 'light');
    await m.frame();
    expect(diff(m.pixelAt(c0, H), crane)).toBeGreaterThan(TOL);
  });
});

// ---- the ground: the same cells on a made hill (the canvas itself stays bare) -------------------

describe('sim cells on the ground', () => {
  /** Rises north, 1 in 4, from 80 m at SIM_CENTRE. */
  const hill = hillGrid((_, n) => 80 + n / 4, { at: SIM_CENTRE });
  const SOUTH: CameraFrame = { center: SIM_CENTRE, zoom: 15.5, pitch: 60, bearing: 0 };
  /** Built on the days after B: a midrise, 20 m each way round SIM_CENTRE. */
  const HOUSE_DAYS = {
    filed: B,
    entitled: B + 1,
    permitIssued: B + 2,
    construction: B + 100,
    complete: B + 200
  };
  const house = (northM = 0, stories = 5) =>
    packTimedCell(`house-${northM}`, [
      {
        ...item('house', 'discretionary', HOUSE_DAYS, { kind: 'complete', day: B + 200 }, [
          building('midrise', stories, square(0, northM))
        ]),
        // a floor each 20 days, the first on the 20th
        buildDays: 100
      }
    ]);
  const HOUSE = house();
  const ROOF_M = HOUSE.partTopM[0];
  const DONE = B + 300;

  let urls: string[] = [];
  afterEach(() => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    vi.restoreAllMocks();
  });

  type Lifted = MeshMap & { ground: MapGroundOwner };
  /** The mesh layer on the ground `grid`, meshed by its real worker; null: on a flat map. */
  async function mountOn(
    grid: GroundGrid | null,
    {
      camera = SOUTH,
      now,
      terrain
    }: { camera?: CameraFrame; now?: () => number; terrain?: GroundGrid } = {}
  ): Promise<Lifted> {
    const ground = createMapGround(grid ? { terrain: 't', ground: 'g' } : null);
    let groundUrl: string | null = null;
    if (grid) urls.push((groundUrl = URL.createObjectURL(new Blob([await groundBody(grid)]))));
    const m = await mountMeshMap({
      fog: false,
      camera,
      terrain,
      runtime: createLotRuntime({ ground, ...(now ? { now } : {}) }),
      layerOptions: { ground, groundUrl }
    });
    open = m;
    return Object.assign(m, { ground });
  }
  async function withCell(m: Lifted, cell: TimedPackedCell, day = DONE): Promise<Lifted> {
    m.runtime.simBuildings.setTimelineCell(cell, null);
    await simSettled(m);
    setDay(m, day, 'light');
    await m.frame();
    return m;
  }

  /** The first and last canvas rows something is drawn in, top down. */
  function rowsOf(m: MeshMap): [top: number, bottom: number] {
    const px = m.pixels();
    const w = Math.sqrt(px.length / 4);
    const rows = new Set<number>();
    for (let i = 0; i < px.length; i += 4)
      if (diff([px[i], px[i + 1], px[i + 2]], land('light')) > 2)
        rows.add(w - 1 - Math.floor(i / 4 / w));
    return [Math.min(...rows), Math.max(...rows)];
  }
  const at = (northM: number) => offset(0, northM, SIM_CENTRE);
  /** The canvas y of a level edge that far north of SIM_CENTRE. */
  const rowAt = (m: MeshMap, northM: number, zM: number) => m.screen(at(northM), zM)[1];
  /** The lowest ground under the house is 77.5 m, and its walls run 10 m further down. */
  const FOOT_M = 77.5 - 10;
  const southWall = (bearing = 0): Rgb => to255(lit(fillOf('light', HOUSE, 0), [0, 1, 0], bearing));

  it('stands a building on its base, its walls down to its foot', async () => {
    const m = await withCell(await mountOn(hill), HOUSE);
    const [top, bottom] = rowsOf(m);
    expect(Math.abs(top - rowAt(m, 10, 80 + ROOF_M))).toBeLessThanOrEqual(0.6);
    expect(Math.abs(bottom + 1 - rowAt(m, -10, FOOT_M))).toBeLessThanOrEqual(0.6);
    // and picks there, not at sea level
    const row = m.runtime.rows.rowOf('house');
    expect(m.layer!.pick(...m.screen(SIM_CENTRE, 80 + ROOF_M), null)).toEqual({ kind: 'sim', row });
    expect(m.layer!.pick(...m.screen(SIM_CENTRE, ROOF_M), null)).toBeNull();
  });

  it('stands the preview on its base', async () => {
    const m = await mountOn(hill);
    m.runtime.simBuildings.setPreview({ pack: HOUSE, opacity: 0.5 });
    await simSettled(m);
    const roof = over(lit(fillOf('light', HOUSE, 0), ROOF, 0), 0.5, land('light'));
    const [top, bottom] = rowsOf(m);
    expect(Math.abs(top - rowAt(m, 10, 80 + ROOF_M))).toBeLessThanOrEqual(0.6);
    expect(Math.abs(bottom + 1 - rowAt(m, -10, FOOT_M))).toBeLessThanOrEqual(0.6);
    // the walls behind the roof show through it, darker
    const px = m.pixelAt(SIM_CENTRE, 80 + ROOF_M);
    expect(diff(px, land('light'))).toBeGreaterThan(TOL);
    expect(px[0]).toBeLessThanOrEqual(roof[0] + TOL);
  });

  /** The rows of the south wall's middle column drawn in its built colour, from the top down. */
  function solidRows(m: MeshMap): number[] {
    const px = m.pixels();
    const w = Math.sqrt(px.length / 4);
    const x = Math.floor(m.screen(at(-10), 80)[0]);
    const rows: number[] = [];
    for (let y = 0; y < w; y++) {
      const i = ((w - 1 - y) * w + x) * 4;
      if (diff([px[i], px[i + 1], px[i + 2]], southWall()) <= 2) rows.push(y);
    }
    return rows;
  }

  it('cuts floors by height above the base', async () => {
    const m = await withCell(await mountOn(hill), HOUSE, B + 100 + 70);
    const rows = solidRows(m);
    expect(Math.abs(rows[0] - rowAt(m, -10, 80 + floorsTopM(3)))).toBeLessThanOrEqual(0.6);
    expect(Math.abs(rows.at(-1)! + 1 - rowAt(m, -10, FOOT_M))).toBeLessThanOrEqual(0.6);
  });

  it('builds no foot before the first floor', async () => {
    const m = await withCell(await mountOn(hill), HOUSE, B + 100 + 10);
    expect(rowsOf(m)[1]).toBeGreaterThan(rowAt(m, -10, 80));
    expect(solidRows(m)).toEqual([]);
  });

  it('cuts a project model’s floors by height above its base, its foot with the first', async () => {
    const m = await withCell(await mountOn(hill), HOUSE, B + 100 + 70);
    const model = m.runtime.control.registerModel(boxModel(10, 30));
    m.runtime.simBuildings.assignProjectModel('house', model, { anchor: SIM_CENTRE });
    await m.frame();
    const e = evalPart(modelAttrsOf(m, 'house'), B + 100 + 70);
    expect(e.zCutM).toBeGreaterThan(4);
    const wall = to255(modelProtos(e, [0, 1, 0], 0).palette.map((v) => v / 255) as Vec3);
    const solid = (): number[] => {
      const px = m.pixels();
      const w = Math.sqrt(px.length / 4);
      const x = Math.floor(m.screen(at(-10), 80)[0]);
      return Array.from({ length: w }, (_, y) => y).filter((y) => {
        const i = ((w - 1 - y) * w + x) * 4;
        return diff([px[i], px[i + 1], px[i + 2]], wall) <= 2;
      });
    };
    const rows = solid();
    expect(Math.abs(rows[0] - rowAt(m, -10, 80 + e.zCutM))).toBeLessThanOrEqual(0.6);
    expect(Math.abs(rows.at(-1)! + 1 - rowAt(m, -10, FOOT_M))).toBeLessThanOrEqual(0.6);
    // no floor yet, no foot either: the ghost alone, the whole wall
    setDay(m, B + 100 + 10, 'light');
    await m.frame();
    expect(solid()).toEqual([]);
    expect(rowsOf(m)[1]).toBeGreaterThan(rowAt(m, -10, 80));
    // and picks at its height
    const row = m.runtime.rows.rowOf('house');
    expect(m.layer!.pick(...m.screen(SIM_CENTRE, 110), null)).toEqual({ kind: 'sim', row });
  });

  it('rises and pulses from its base', async () => {
    let now = 5000;
    const m = await mountOn(hill, { now: () => now });
    m.runtime.simBuildings.setGeneratedCell(HOUSE, { fromSlot: 0, startMs: now });
    await simSettled(m);
    const rowsAt = async (ms: number) => {
      now = 5000 + ms;
      await m.frame();
      return rowsOf(m);
    };
    const [grownTop, foot] = await rowsAt(RISE_MS);
    expect(Math.abs(grownTop - rowAt(m, 10, 80 + ROOF_M))).toBeLessThanOrEqual(0.6);
    expect(Math.abs(foot + 1 - rowAt(m, -10, FOOT_M))).toBeLessThanOrEqual(0.6);
    const half = RISE_MS * (1 - Math.cbrt(0.5));
    expect(easeOutCubic(half / RISE_MS)).toBeCloseTo(0.5, 9);
    const [halfTop, halfFoot] = await rowsAt(half);
    expect(Math.abs(halfTop - rowAt(m, 10, 80 + ROOF_M / 2))).toBeLessThanOrEqual(0.6);
    expect(halfFoot).toBe(foot);

    // the pulse's front is over its centre: all of its rise there, none 80 m up the screen
    now = 5000 + 10 * RISE_MS;
    const pulse = {
      centre: SIM_CENTRE,
      startMs: 0,
      durationMs: PULSE_MS,
      nowMs: PULSE_FRONT_MS / 2
    };
    setDay(m, DONE, 'light', pulse);
    await m.frame();
    const [pulseTop, pulseFoot] = rowsOf(m);
    expect(Math.abs(pulseTop - rowAt(m, 10, 80 + ROOF_M * (1 + PULSE_RISE)))).toBeLessThanOrEqual(
      0.8
    );
    expect(pulseFoot).toBe(foot);
  });

  it('draws a flat footprint on the slope, nearer by the view’s share, and a building not', async () => {
    const lot = packTimedCell('lot', [
      item('lot', 'permitOnly', { permitFiled: B }, { kind: 'open' }, [
        { footprint: square(0, 0, 30, 30) }
      ])
    ]);
    const m = await withCell(await mountOn(hill), lot);
    const [top, bottom] = rowsOf(m);
    expect(Math.abs(top - rowAt(m, 30, 87.5 + 1))).toBeLessThanOrEqual(0.7);
    expect(Math.abs(bottom + 1 - rowAt(m, -30, 72.5 + 1))).toBeLessThanOrEqual(0.7);

    m.destroy();

    // the ground is drawn 3 m over it
    const under = await mountOn(hill, {
      terrain: hillGrid((_, n) => 83 + n / 4, { at: SIM_CENTRE })
    });
    let share = 0;
    Object.defineProperty(under.ground.view, 'nearerShare', { get: () => share, set: () => {} });
    await withCell(under, lot);
    const middle = () => under.pixelAt(SIM_CENTRE, 81);
    expect(diff(middle(), land('light'))).toBeLessThanOrEqual(2);
    share = 0.2;
    await under.frame();
    expect(diff(middle(), land('light'))).toBeGreaterThan(TOL);
    under.runtime.simBuildings.removeTimelineCell('lot');
    await withCell(under, HOUSE);
    const nearer = under.pixels();
    share = 0;
    await under.frame();
    expect(under.pixels()).toEqual(nearer);
  });

  for (const [from, bearing] of [
    ['downhill', 0],
    ['uphill', 180]
  ] as const)
    for (const what of ['planned', 'finished'] as const)
      it(`a ${what} flat footprint does not cut through a building, seen from ${from}`, async () => {
        const footprint = { footprint: square(0, 0, 20, 20) };
        const lot = packTimedCell('lot', [
          what === 'planned'
            ? item('lot', 'permitOnly', { permitFiled: B }, { kind: 'open' }, [footprint])
            : item('lot', 'discretionary', HOUSE_DAYS, { kind: 'complete', day: B + 200 }, [
                footprint
              ])
        ]);
        const camera = { ...SOUTH, bearing };
        const m = await withCell(await mountOn(hill, { camera, terrain: hill }), lot);
        const flat = m.pixels();
        await withCell(m, HOUSE);
        const both = m.pixels();
        m.runtime.simBuildings.removeTimelineCell('lot');
        await simSettled(m);
        const alone = m.pixels();
        const want = flat.slice();
        for (let i = 0; i < alone.length; i += 4)
          if (diff([alone[i], alone[i + 1], alone[i + 2]], land('light')) > 2)
            want.set(alone.subarray(i, i + 4), i);
        expect(both).not.toEqual(alone);
        expect(both).toEqual(want);
      });

  it('is the same picture as today when flat', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const CLOSE = { ...SOUTH, zoom: 17, pitch: 30 };
    const flat = await withCell(await mountOn(null, { camera: CLOSE }), HOUSE);
    const want = flat.pixels();
    expect(Math.abs(rowsOf(flat)[0] - rowAt(flat, 10, ROOF_M))).toBeLessThanOrEqual(0.6);
    flat.destroy();
    // the ground goes with the cell over the camera's head, where it is not drawn
    const top = hillGrid(() => 289, { at: SIM_CENTRE });
    const m = await withCell(await mountOn(top, { camera: { ...CLOSE, zoom: 18 } }), HOUSE);
    expect(m.layer!.stats().simCellsDrawn).toBe(0);
    m.map.jumpTo(CLOSE);
    m.ground.fail('terrain failed');
    await m.frame();
    expect(m.pixels()).toEqual(want);
    m.map.jumpTo({ ...CLOSE, zoom: 18 });
    await m.frame();
    expect(m.layer!.stats().simCellsDrawn).toBe(1);
  });

  /** Loses the map's context, and gives it back once `meanwhile` is done. */
  async function loseContext(m: MeshMap, meanwhile?: Promise<void>): Promise<void> {
    const lose = m.map.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const event = (name: 'webglcontextlost' | 'webglcontextrestored') =>
      new Promise<void>((r) => m.map.once(name, () => r()));
    const lost = event('webglcontextlost');
    lose.loseContext();
    await lost;
    await meanwhile;
    const restored = event('webglcontextrestored');
    // Chromium restores a lost context only once the loss has run its course: a frame later.
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    lose.restoreContext();
    await restored;
    await m.settle();
  }

  it('draws a cell held for the ground when the context is lost before the ground is in', async () => {
    const want = (await withCell(await mountOn(hill), HOUSE)).pixels();
    open!.destroy();
    const m = await mountOn(hill);
    const ready = new Promise<void>((r) => m.ground.subscribe(() => r()));
    m.runtime.simBuildings.setTimelineCell(HOUSE, null);
    setDay(m, DONE, 'light');
    expect(m.ground.state).toBe('loading');
    await loseContext(m, ready);
    expect(m.ground.state).toBe('ready');
    await simSettled(m);
    expect(m.pixels()).toEqual(want);
  });

  it('comes back at its height after a context restore and a layer made again', async () => {
    const m = await withCell(await mountOn(hill), HOUSE);
    const want = m.pixels();
    await loseContext(m);
    expect(m.pixels()).toEqual(want);

    // a new worker, with a cell given while there is none
    m.map.removeLayer(m.layer!.id);
    m.runtime.simBuildings.setTimelineCell(house(30), null);
    m.runtime.simBuildings.removeTimelineCell(HOUSE.cellId);
    m.map.addLayer(m.layer!, 'gpu-map-probe');
    await simSettled(m);
    expect(Math.abs(rowsOf(m)[0] - rowAt(m, 40, 80 + 7.5 + ROOF_M))).toBeLessThanOrEqual(0.6);
  });
});
