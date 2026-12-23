// Deterministic synthetic history at the history page's scale (2005 to 2026) for its budgets and
// bench:map (docs/dev/map-perf.md "History scale cases"). Tier 4: every share, gap and count
// below is a test value made up to load the renderer as hard as the record would, never data.
import type { GeneratedBuilding } from '$lib/generator';
import type { ParcelRecord } from '$lib/data/parcel';
import { toLngLat } from '$lib/generator/geo';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import type { Schedule } from '$lib/sim/world/input/types';
import { OPEN_DAY, type Day } from '$lib/timelapse/time';
import type { Stage } from '$lib/timelapse/types';
import { compositionDistrict } from '../fixtures/composition-district';
import { packTimedCell, type TimedPackInput } from '../pack-timed';
import { lookGeometry, type LookPaths, type LookPoints } from '../timelapse/lot-looks';
import { lookShown } from '../timelapse/look-state';
import {
  LOT_LOOK,
  floorsTopM,
  type HideEntry,
  type LotLookKind,
  type LotLooks,
  type TimedPackedCell,
  type TimelineUpdate
} from '../types';
import { mulberry32, placeBuilding } from './synthetic-city';

/** The ruler: 2005-01-01 to the record's date, 2026-12-04. */
export const HISTORY_FROM: Day = 12784;
export const HISTORY_TO: Day = 20791;

/** The fixture-0 lots whose surveyed buildings the buildings tiles draw (the Mission). */
export const FIXTURE_SURVEYED_LOTS = [
  '3512001',
  '3512002',
  '3512005',
  '3512006',
  '3512007',
  '3512008',
  '3512009',
  '3512010',
  '3512011',
  '3512012',
  '3512013',
  '3512014',
  '3512015',
  '3512016',
  '3512017',
  '3512018',
  '3512019',
  '3512020',
  '3512021',
  '3512022',
  '3512023',
  '3512024',
  '3513001'
] as const;

const SLOTS = 20_000;
/** Lots whose Planning outline left before a later building on the same lot (two slots each). */
const OUTLINE_PAIRS = 2_500;
/** Double lots with two buildings side by side (two slots each), one lot in DOUBLE_EVERY. */
const DOUBLE_EVERY = 41;
/** The stress feed's hide entries (`hides: 'stress'`): half with an end. */
const HIDES = 12_000;
/**
 * The record's own hide edges (counted from the committed history, 2026-12-16): lots hidden from
 * before the ruler and shown 90 days after delivery; hidden at a building's start and never shown
 * again; hidden at a demolition; shown at a demolition. 2,823 edges in all, 2,814 on the ruler; by
 * 60 Hz frame at 3 years/s a mean of 6.4, p95 14, max 37.
 */
export const RECORD_HIDE_MIX = {
  shownAfterDelivery: 2191,
  hiddenAtStart: 354,
  hiddenAtDemolition: 162,
  shownAtDemolition: 116
} as const;
/** The gate's feed is the record's mix times this (Task 4 ruling), about 4,200 edges. */
export const HIDE_SCALE = 1.5;
/** The record's frame figures the gate's feed must meet or beat (edges a frame at 3 years/s). */
export const RECORD_EDGES_PER_FRAME = { mean: 6.4, p95: 14, max: 37 } as const;
/** A delivered building's surveyed shape shows this many days after delivery. */
const SHOW_DELAY = 90;
/** The survey's date: buildings delivered by then are in the surveyed tiles (2023-07-01). */
const SURVEY_DAY: Day = 19539;
/** `'record'`: the record's mix times HIDE_SCALE (the gate); `'stress'`: 12,000; `'none'`. */
export type HideFeed = 'record' | 'stress' | 'none';
/** Lots with a stalled site: half floors, half slabs, each with its unbuilt outline and a mark. */
const STALLED = 2_000;
/** Alteration lots, one homes tag each. */
const TAGS = 1_500;
/** Lots cleared for their first building: before, tape and sand, each with its mark (6 records a
 * lot, one chain a lot). */
const CLEARED_LOTS = 3_750;
const TAG_DAYS = 180;
const PER_CELL = 1500;
/** Hide entries on each fixture lot: two with an end, two without, overlapping. */
const FIXTURE_ENTRIES = 4;

/** The spread of the other lots: about the city's land (lng/lat), so the cells number as the
 * record's would. */
const BBOX = { w: -122.51, s: 37.708, e: -122.37, n: 37.81 };
/** The dense quarter (the Mission and SoMa): DENSE_SHARE of the lots, close together. */
const DENSE = { w: -122.435, s: 37.748, e: -122.385, n: 37.79 };
const DENSE_SHARE = 0.4;
/** A block: two rows of lots back to back, each row this wide. */
const BLOCK_W_M = 100;
/**
 * The history page's cell: slots go into squares this many metres on a side by their anchor
 * (`h<col>_<row>`), split at PER_CELL slots; Task 8's feed uses the same value. Each cell is two
 * deck layers (solid and ghost), and at the desktop default (zoom 13) every cell is in view, so
 * each layer's fixed draw cost (luma's uniforms, about 0.2 ms at 4x CPU) adds up: 500 m squares
 * (575 cells) gave a p95 of 67 ms against the 16.7 ms bar. At 4x CPU, desktop playback, 1.5 km
 * cells (61 drawn) gave 50 ms and 3 km cells (28) 34 ms, beside the simulation's own citywide
 * playback at 50 to 51 ms; at full speed 3 km stays at 9 to 10 ms (2026-12-17, M5 Pro). The
 * hand-over steps close on bytes (HANDOVER_BYTES_PER_STEP), so 3 km cells keep the 50 ms frame
 * gap (docs/dev/map-perf.md "History scale cases").
 */
export const HISTORY_CELL_M = 3000;
/** One lot in this many is large and curved (a Mission Bay site). */
const CURVED_EVERY = 40;
const CURVED = { wM: 72, dM: 56, bulgeM: 10, segments: 20, insetM: 4 };

/** Storeys of the exemplar buildings and the weight each is drawn with. */
const STOREY_WEIGHTS: [stories: number, weight: number][] = [
  [1, 10],
  [2, 15],
  [3, 15],
  [5, 15],
  [6, 10],
  [8, 10],
  [12, 8],
  [20, 7],
  [40, 6],
  [50, 4]
];
/** The spec's medians from start to delivery, days, by storeys (1-3, 4-7, 8-12, above 12). */
function medianBuildDays(stories: number): number {
  return stories <= 3 ? 570 : stories <= 7 ? 662 : stories <= 12 ? 763 : 963;
}

/** Shares of the slots that are Planning outlines that left, and permits never started. */
const LEFT_SHARE = 0.08;
const UNSTARTED_SHARE = 0.05;
const DISCRETIONARY_SHARE = 0.4;
/** A Planning outline leaves after two years with no event (the spec). */
const OUTLINE_DAYS = 730;
/** Of the hide entries on slot lots, the share whose lot carries both kinds. */
const BOTH_SHARE = 0.1;

const int = (rnd: () => number, n: number) => Math.floor(rnd() * n);
const between = (rnd: () => number, lo: number, hi: number) => lo + int(rnd, hi - lo + 1);

interface Exemplar {
  building: GeneratedBuilding;
  /** A double lot's second building, and the lng/lat offset that sets it beside the first. */
  second?: { building: GeneratedBuilding; offset: [number, number] };
  /** The lot's ring, lng/lat, closed and clockwise, around the exemplar's own label point. */
  ring: [number, number][];
  sw: [number, number];
  wM: number;
  dM: number;
}

let exemplarCache: Map<number, Exemplar[]> | null = null;
/** Real generated buildings on their parcels, by storeys (compositionDistrict). */
function exemplars(): Map<number, Exemplar[]> {
  if (exemplarCache) return exemplarCache;
  exemplarCache = new Map();
  for (const [stories] of STOREY_WEIGHTS) {
    const { parcels, buildings } = compositionDistrict(42, stories);
    const byId = new Map<string, ParcelRecord>(parcels.map((p) => [p.id, p]));
    const list = buildings
      .filter((b) => b.stories === stories)
      .map((building) => {
        const p = byId.get(building.parcelId)!;
        return exemplarOf(building, clockwise(toLngLat(p.polygon[0], p.labelPoint)));
      });
    if (list.length === 0) throw new Error(`no ${stories}-storey exemplar`);
    exemplarCache.set(stories, list);
  }
  return exemplarCache;
}

function exemplarOf(building: GeneratedBuilding, ring: [number, number][]): Exemplar {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    w = Math.min(w, x);
    e = Math.max(e, x);
    s = Math.min(s, y);
    n = Math.max(n, y);
  }
  return {
    building,
    ring,
    sw: [w, s],
    wM: (e - w) * M_PER_DEG_LNG,
    dM: (n - s) * M_PER_DEG_LAT
  };
}

/** Closed, clockwise in lng/lat (y up). */
function clockwise(ring: [number, number][]): [number, number][] {
  const r = ring.map(([x, y]) => [x, y] as [number, number]);
  const [a, b] = [r[0], r[r.length - 1]];
  if (a[0] !== b[0] || a[1] !== b[1]) r.push([a[0], a[1]]);
  let area = 0;
  for (let i = 0; i + 1 < r.length; i++) area += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1];
  return area > 0 ? r.reverse() : r;
}

/** A large lot whose north side is an arc, with a tower's exemplar set in from its south-west. */
function curvedExemplar(tower: Exemplar): Exemplar {
  const [x0, y0] = tower.sw;
  const dx = (m: number) => m / M_PER_DEG_LNG;
  const dy = (m: number) => m / M_PER_DEG_LAT;
  const { wM, dM, bulgeM, segments, insetM } = CURVED;
  const sw: [number, number] = [x0 - dx(insetM), y0 - dy(insetM)];
  const ring: [number, number][] = [sw, [sw[0], sw[1] + dy(dM)]];
  for (let k = 1; k < segments; k++) {
    const t = k / segments;
    ring.push([sw[0] + dx(wM * t), sw[1] + dy(dM + bulgeM * Math.sin(Math.PI * t))]);
  }
  ring.push([sw[0] + dx(wM), sw[1] + dy(dM)], [sw[0] + dx(wM), sw[1]], [sw[0], sw[1]]);
  return { building: tower.building, ring: clockwise(ring), sw, wM, dM: dM + bulgeM };
}

/** Two low-rise lots side by side as one lot (a rectangle round both) with both buildings. */
function doubleExemplar(a: Exemplar, b: Exemplar): Exemplar {
  const offset: [number, number] = [a.sw[0] + a.wM / M_PER_DEG_LNG - b.sw[0], a.sw[1] - b.sw[1]];
  const wM = a.wM + b.wM;
  const dM = Math.max(a.dM, b.dM);
  const [x0, y0] = a.sw;
  const [x1, y1] = [x0 + wM / M_PER_DEG_LNG, y0 + dM / M_PER_DEG_LAT];
  const ring = clockwise([
    [x0, y0],
    [x0, y1],
    [x1, y1],
    [x1, y0],
    [x0, y0]
  ]);
  return { building: a.building, second: { building: b.building, offset }, ring, sw: a.sw, wM, dM };
}

interface Lot {
  id: string;
  ex: Exemplar;
  /** Lng/lat offset from the exemplar's place to the lot's. */
  dx: number;
  dy: number;
  ring: [number, number][];
  anchor: [number, number];
}

/** Lays `n` lots in blocks: DENSE_SHARE in the dense quarter, the rest across the city. */
function layLots(seed: number, n: number, rnd: () => number): Lot[] {
  const ex = exemplars();
  const towers = [20, 40, 50].flatMap((s) => ex.get(s)!);
  const low = [1, 2, 3, 5, 6].flatMap((s) => ex.get(s)!);
  const total = STOREY_WEIGHTS.reduce((a, [, w]) => a + w, 0);
  const pickStories = () => {
    let r = rnd() * total;
    for (const [s, w] of STOREY_WEIGHTS) if ((r -= w) < 0) return s;
    return STOREY_WEIGHTS[STOREY_WEIGHTS.length - 1][0];
  };
  // First pass: each lot's exemplar and its place in its group's blocks (block, row, metres).
  const drawn: { ex: Exemplar; dense: boolean; block: number; row: number; xM: number }[] = [];
  const fill = [
    { block: 0, row: 0, xM: 0, blocks: 1 },
    { block: 0, row: 0, xM: 0, blocks: 1 }
  ];
  for (let i = 0; i < n; i++) {
    const e =
      i % DOUBLE_EVERY === DOUBLE_EVERY - 2
        ? doubleExemplar(low[int(rnd, low.length)], low[int(rnd, low.length)])
        : i % CURVED_EVERY === CURVED_EVERY - 1
          ? curvedExemplar(towers[int(rnd, towers.length)])
          : (() => {
              const list = ex.get(pickStories())!;
              return list[int(rnd, list.length)];
            })();
    const dense = rnd() < DENSE_SHARE;
    const f = fill[dense ? 0 : 1];
    if (f.xM > 0 && f.xM + e.wM > BLOCK_W_M) {
      f.xM = 0;
      if (++f.row === 2) {
        f.row = 0;
        f.block++;
        f.blocks = f.block + 1;
      }
    }
    drawn.push({ ex: e, dense, block: f.block, row: f.row, xM: f.xM });
    f.xM += e.wM;
  }
  // Second pass: block sites on a grid over each group's area; a row's depth is its deepest lot.
  const sites = (blocks: number, a: typeof BBOX) => {
    const cols = Math.ceil(Math.sqrt(blocks));
    const rows = Math.ceil(blocks / cols);
    return (b: number): [number, number] => [
      a.w + ((b % cols) + 0.5) * ((a.e - a.w) / cols),
      a.s + (Math.floor(b / cols) + 0.5) * ((a.n - a.s) / rows)
    ];
  };
  const site = [sites(fill[0].blocks, DENSE), sites(fill[1].blocks, BBOX)];
  const depth = new Map<string, number>();
  for (const d of drawn) {
    const k = `${d.dense}:${d.block}`;
    if (d.row === 0) depth.set(k, Math.max(depth.get(k) ?? 0, d.ex.dM));
  }
  return drawn.map((d, i) => {
    const [bx, by] = site[d.dense ? 0 : 1](d.block);
    const yM = d.row === 0 ? 0 : depth.get(`${d.dense}:${d.block}`)!;
    const x = bx - BLOCK_W_M / 2 / M_PER_DEG_LNG + d.xM / M_PER_DEG_LNG;
    const y = by + yM / M_PER_DEG_LAT;
    const dx = x - d.ex.sw[0];
    const dy = y - d.ex.sw[1];
    const ring = d.ex.ring.map(([px, py]) => [px + dx, py + dy] as [number, number]);
    const anchor: [number, number] = [
      x + d.ex.wM / 2 / M_PER_DEG_LNG,
      y + Math.min(d.ex.dM, 30) / 2 / M_PER_DEG_LAT
    ];
    return { id: `H${seed}-${String(i).padStart(6, '0')}`, ex: d.ex, dx, dy, ring, anchor };
  });
}

/**
 * Real lots' weights by where the record's changes are dense: the Mission and SoMa (DENSE) and
 * the western streets (WEST: the Richmond and the Sunset). Tier 4: test values, never data.
 */
const WEST = { w: -122.51, s: 37.735, e: -122.455, n: 37.785 };
const REAL_WEIGHT = { dense: 6, west: 3, other: 1 };
const inBox = (b: typeof BBOX, [x, y]: readonly [number, number]) =>
  x >= b.w && x <= b.e && y >= b.s && y <= b.n;

/**
 * `n` of the dataset's own lots with a surveyed building (`existingHeightM` above 0; not under
 * water, not road-like), drawn without replacement by REAL_WEIGHT, so hides, buildings and looks
 * fall on lots the buildings tiles draw. Each keeps its id, its ring and its label point as the
 * anchor; its exemplar building is centred on the label point.
 */
function realLots(n: number, parcels: readonly ParcelRecord[], rnd: () => number): Lot[] {
  const ex = exemplars();
  const low = [1, 2, 3, 5, 6].flatMap((s) => ex.get(s)!);
  const total = STOREY_WEIGHTS.reduce((a, [, w]) => a + w, 0);
  const pickStories = () => {
    let r = rnd() * total;
    for (const [s, w] of STOREY_WEIGHTS) if ((r -= w) < 0) return s;
    return STOREY_WEIGHTS[STOREY_WEIGHTS.length - 1][0];
  };
  // Weighted sampling without replacement: the n largest rnd()^(1/weight).
  const keyed = parcels
    .filter((p) => p.existingHeightM > 0 && !p.underwater && !p.roadLike && p.polygon.length > 0)
    .map((p) => {
      const w = inBox(DENSE, p.labelPoint)
        ? REAL_WEIGHT.dense
        : inBox(WEST, p.labelPoint)
          ? REAL_WEIGHT.west
          : REAL_WEIGHT.other;
      return { p, key: Math.pow(rnd(), 1 / w) };
    });
  if (keyed.length < n) throw new Error(`${keyed.length} surveyed lots, ${n} needed`);
  keyed.sort((a, b) => b.key - a.key || (a.p.id < b.p.id ? -1 : 1));
  return keyed.slice(0, n).map(({ p }, i) => {
    const e =
      i % DOUBLE_EVERY === DOUBLE_EVERY - 2
        ? doubleExemplar(low[int(rnd, low.length)], low[int(rnd, low.length)])
        : (() => {
            const list = ex.get(pickStories())!;
            return list[int(rnd, list.length)];
          })();
    const [lng, lat] = p.labelPoint;
    const dx = lng - (e.sw[0] + e.wM / 2 / M_PER_DEG_LNG);
    const dy = lat - (e.sw[1] + e.dM / 2 / M_PER_DEG_LAT);
    const ring = clockwise(toLngLat(p.polygon[0], p.labelPoint));
    return { id: p.id, ex: e, dx, dy, ring, anchor: [lng, lat] };
  });
}

/** One slot's schedule and build days; units and storeys come from its building. */
function slotSchedule(
  projectId: string,
  parcelId: string,
  b: GeneratedBuilding,
  rnd: () => number
): { schedule: Schedule; buildDays: number; start: Day | null; done: Day | null } {
  const buildDays = Math.round(medianBuildDays(b.stories) * (0.6 + 0.8 * rnd()));
  const r = rnd();
  const entered: Partial<Record<Stage, Day>> = {};
  let end: Schedule['end'];
  let pathway: Schedule['pathway'] = rnd() < DISCRETIONARY_SHARE ? 'discretionary' : 'permitOnly';
  let start: Day | null = null;
  let done: Day | null = null;
  if (r < LEFT_SHARE) {
    pathway = 'discretionary';
    entered.filed = between(rnd, HISTORY_FROM - OUTLINE_DAYS, HISTORY_TO - 30);
    const left = entered.filed + OUTLINE_DAYS;
    end =
      left <= HISTORY_TO
        ? { kind: 'exit', stage: 'filed', reason: 'withdrawn', day: left }
        : { kind: 'open' };
  } else if (r < LEFT_SHARE + UNSTARTED_SHARE) {
    pathway = 'permitOnly';
    entered.permitIssued = between(rnd, HISTORY_TO - 1500, HISTORY_TO - 10);
    entered.permitFiled = entered.permitIssued - between(rnd, 60, 500);
    end = { kind: 'open' };
  } else {
    start = between(rnd, Math.round(HISTORY_FROM - 0.9 * buildDays), HISTORY_TO - 30);
    entered.construction = start;
    entered.permitIssued = start - between(rnd, 30, 400);
    entered.permitFiled = entered.permitIssued - between(rnd, 60, 500);
    if (pathway === 'discretionary') {
      entered.filed = entered.permitFiled - between(rnd, 200, 900);
      entered.entitled = entered.filed + between(rnd, 100, entered.permitFiled - entered.filed - 1);
    }
    if (start + buildDays <= HISTORY_TO) {
      done = start + buildDays;
      entered.complete = done;
      end = { kind: 'complete', day: done };
    } else end = { kind: 'open' };
  }
  const first = Math.min(...Object.values(entered));
  return {
    schedule: {
      projectId,
      origin: 'pipeline',
      parcelIds: [parcelId],
      pathway,
      entered,
      end,
      revisions: [{ day: first, units: b.units, stories: b.stories }],
      existingUnits: 0,
      multiPhase: false,
      phase: null
    },
    buildDays,
    start,
    done
  };
}

/**
 * A Planning outline of `b` on the same lot that left (after OUTLINE_DAYS with no event) before
 * the later building's first stage, so the two never overlap.
 */
function outlineBefore(
  projectId: string,
  parcelId: string,
  b: GeneratedBuilding,
  later: ReturnType<typeof slotSchedule>,
  rnd: () => number
): ReturnType<typeof slotSchedule> {
  const first = later.schedule.revisions[0].day;
  const filed = first - OUTLINE_DAYS - between(rnd, 30, 1500);
  return {
    schedule: {
      projectId,
      origin: 'pipeline',
      parcelIds: [parcelId],
      pathway: 'discretionary',
      entered: { filed },
      end: { kind: 'exit', stage: 'filed', reason: 'withdrawn', day: filed + OUTLINE_DAYS },
      revisions: [{ day: filed, units: b.units, stories: b.stories }],
      existingUnits: 0,
      multiPhase: false,
      phase: null
    },
    buildDays: later.buildDays,
    start: null,
    done: null
  };
}

interface LookRow {
  kind: LotLookKind;
  lot: Lot;
  from: Day;
  to: Day;
  markOf?: LotLookKind;
  baseM?: number;
  topM?: number;
  floors?: number;
  homes?: number;
}

function lotLooksFrom(rows: LookRow[]): LotLooks {
  const n = rows.length;
  const verts = rows.reduce((a, r) => a + r.lot.ring.length, 0);
  const l: LotLooks = {
    kind: new Uint8Array(n),
    from: new Float32Array(n),
    to: new Float32Array(n),
    startIndices: new Uint32Array(n + 1),
    positions: new Float64Array(2 * verts),
    baseM: new Float32Array(n),
    topM: new Float32Array(n),
    floors: new Uint8Array(n),
    anchor: new Float32Array(2 * n),
    homes: new Int16Array(n),
    markOf: new Uint8Array(n),
    projectId: [],
    parcelId: []
  };
  let v = 0;
  rows.forEach((r, i) => {
    l.kind[i] = r.kind;
    l.from[i] = r.from;
    l.to[i] = r.to;
    l.startIndices[i] = v;
    for (const [x, y] of r.lot.ring) {
      l.positions[2 * v] = x;
      l.positions[2 * v + 1] = y;
      v++;
    }
    l.baseM[i] = r.baseM ?? 0;
    l.topM[i] = r.topM ?? 0;
    l.floors[i] = r.floors ?? 0;
    l.anchor[2 * i] = r.lot.anchor[0];
    l.anchor[2 * i + 1] = r.lot.anchor[1];
    l.homes[i] = r.homes ?? 0;
    l.markOf[i] = r.markOf ?? 0;
    l.projectId.push(`hist-${r.lot.id}`);
    l.parcelId.push(r.lot.id);
  });
  l.startIndices[n] = v;
  return l;
}

/** A look and its mark, on the same lot and days. */
function withMark(row: LookRow): LookRow[] {
  return [row, { kind: LOT_LOOK.mark, lot: row.lot, from: row.from, to: row.to, markOf: row.kind }];
}

/**
 * The synthetic history: 20,000 slots on lots in blocks (two fifths in the dense quarter around
 * the Mission, one lot in 40 large and curved), real generated buildings of 1 to 50 storeys, build
 * days on every slot from the spec's medians, starts and completions in every year 2005 to 2026,
 * in `cellM` cells (HISTORY_CELL_M). 2,500 lots carry a Planning outline that left before a later
 * building, and one lot in DOUBLE_EVERY two buildings side by side. Hide entries by `hides`: the
 * record's mix times HIDE_SCALE (4,235, bunched as the record's; the gate), the 12,000 of the
 * stress feed, or none; on the fixture's surveyed lots first in the synthetic form. 30,000 look
 * records:
 * 3,750 lots before, taped and cleared ahead of their slot's start, 2,000 stalled sites over time
 * (half floors, half slabs, each with its unbuilt outline), 1,500 tags of 180 days, and a mark for
 * every flat and stalled look. Every record of a lot shares its anchor. Deterministic for a seed,
 * cell size and feed. With `parcels` (a dataset's decoded chunks) every lot is one of them with a
 * surveyed building (`realLots`) and every hide entry is on one; without, the lots are laid in
 * synthetic blocks and only the fixture's surveyed lots carry drawn buildings.
 */
export function makeSyntheticHistory(
  seed: number,
  cellM = HISTORY_CELL_M,
  parcels?: readonly ParcelRecord[],
  hides: HideFeed = 'record'
): {
  update: TimelineUpdate;
  looks: LotLooks;
  from: Day;
  to: Day;
} {
  const rnd = mulberry32(seed);
  // Lots: one slot each, two on a double lot or an outline pair; the count of double lots
  // (every DOUBLE_EVERY-th lot) depends on the lot count, so settle the two together.
  let doubles = 0;
  let nLots = 0;
  for (let k = 0; k < 4; k++) {
    nLots = SLOTS - OUTLINE_PAIRS - doubles + STALLED + TAGS;
    doubles = Math.floor((nLots + 1) / DOUBLE_EVERY);
  }
  const slotLots = SLOTS - OUTLINE_PAIRS - doubles;
  const lots = parcels ? realLots(nLots, parcels, rnd) : layLots(seed, nLots, rnd);
  // Roles by a seeded shuffle, so slots, stalled sites and tags mix on the same blocks; double
  // lots are slot lots, and the first OUTLINE_PAIRS single slot lots carry an outline pair.
  const order = lots.map((_, i) => i).filter((i) => !lots[i].ex.second);
  for (let i = order.length - 1; i > 0; i--) {
    const j = int(rnd, i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const singles = slotLots - doubles;
  const role = new Uint8Array(lots.length); // 0 slot, 1 stalled, 2 tag, 3 outline pair
  order.forEach(
    (lot, k) =>
      (role[lot] = k < OUTLINE_PAIRS ? 3 : k < singles ? 0 : k < singles + STALLED ? 1 : 2)
  );

  const items = new Map<string, TimedPackInput[]>();
  const slotDays: SlotDays[] = [];
  const looks: LookRow[] = [];
  let stalled = 0;
  /** `primary`: the lot's first building, the one its cleared chain and hides follow. */
  const addSlot = (
    lot: Lot,
    b: GeneratedBuilding,
    primary: boolean,
    s: ReturnType<typeof slotSchedule>
  ) => {
    const key = cellKey(lot.anchor, cellM);
    const list = items.get(key) ?? [];
    list.push({
      schedule: s.schedule,
      massings: [b],
      pickParcelId: lot.id,
      buildDays: s.buildDays
    });
    items.set(key, list);
    if (primary) slotDays.push({ lot, start: s.start, done: s.done, buildDays: s.buildDays });
  };
  const place = (lot: Lot, b: GeneratedBuilding, [ox, oy]: [number, number]) =>
    placeBuilding(
      b,
      lot.id,
      b.parts[0].footprint[0][0] + lot.dx + ox,
      b.parts[0].footprint[0][1] + lot.dy + oy
    );
  lots.forEach((lot, i) => {
    if (role[i] === 0 || role[i] === 3) {
      const b = place(lot, lot.ex.building, [0, 0]);
      const s = slotSchedule(`hist-${lot.id}`, lot.id, b, rnd);
      addSlot(lot, b, true, s);
      if (lot.ex.second) {
        const b2 = place(lot, lot.ex.second.building, lot.ex.second.offset);
        const s2 = slotSchedule(`hist-${lot.id}-b`, lot.id, b2, rnd);
        addSlot(lot, b2, false, s2);
      }
      if (role[i] === 3)
        addSlot(lot, b, false, outlineBefore(`hist-${lot.id}-a`, lot.id, b, s, rnd));
    } else if (role[i] === 1) {
      const planned = between(rnd, 3, 24);
      const from = between(rnd, HISTORY_FROM + 300, HISTORY_TO - 60);
      const resumed = from + between(rnd, 200, 1500);
      const to = stalled % 4 < 2 || resumed > HISTORY_TO ? OPEN_DAY : resumed;
      if (stalled++ % 2 === 0) {
        const floors = between(rnd, 1, Math.min(8, planned - 1));
        const top = floorsTopM(floors);
        looks.push(
          ...withMark({ kind: LOT_LOOK.stalledFloors, lot, from, to, topM: top, floors }),
          { kind: LOT_LOOK.unbuilt, lot, from, to, baseM: top, topM: floorsTopM(planned) }
        );
      } else
        looks.push(...withMark({ kind: LOT_LOOK.slab, lot, from, to }), {
          kind: LOT_LOOK.unbuilt,
          lot,
          from,
          to,
          topM: floorsTopM(planned)
        });
    } else {
      const from = between(rnd, HISTORY_FROM - 90, HISTORY_TO - 1);
      const gain = rnd() < 0.85 ? between(rnd, 1, 12) : -between(rnd, 1, 3);
      looks.push({
        kind: LOT_LOOK.tag,
        lot,
        from,
        to: from + TAG_DAYS,
        topM: floorsTopM(lot.ex.building.stories),
        homes: gain
      });
    }
  });

  // Lots cleared ahead of their slot's start: the old building's outline, its tape, the sand.
  const cleared = slotDays.filter((s) => s.start !== null && s.start >= HISTORY_FROM + 400);
  for (const s of cleared.slice(0, CLEARED_LOTS)) {
    const sand = s.start! - between(rnd, 30, 720);
    const tape = sand - between(rnd, 20, 120);
    looks.push(
      ...withMark({ kind: LOT_LOOK.before, lot: s.lot, from: 0, to: tape }),
      ...withMark({ kind: LOT_LOOK.demolition, lot: s.lot, from: tape, to: sand }),
      ...withMark({ kind: LOT_LOOK.cleared, lot: s.lot, from: sand, to: s.start! })
    );
  }

  const demolish =
    hides === 'record'
      ? recordHides(slotDays, parcels ? [] : FIXTURE_SURVEYED_LOTS, rnd)
      : hides === 'stress'
        ? stressHides(slotDays, parcels ? [] : FIXTURE_SURVEYED_LOTS, rnd)
        : [];

  const cells: TimedPackedCell[] = [];
  for (const key of [...items.keys()].sort()) {
    const list = items.get(key)!;
    for (let k = 0; k * PER_CELL < list.length; k++)
      cells.push(
        packTimedCell(k === 0 ? key : `${key}-${k}`, list.slice(k * PER_CELL, (k + 1) * PER_CELL))
      );
  }
  return {
    update: { revision: 0, cells, removedCells: [], demolish },
    looks: lotLooksFrom(looks),
    from: HISTORY_FROM,
    to: HISTORY_TO
  };
}

interface SlotDays {
  lot: Lot;
  start: Day | null;
  done: Day | null;
  buildDays: number;
}

/** `xs` shuffled in place by `rnd`. */
function shuffle<T>(xs: T[], rnd: () => number): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = int(rnd, i + 1);
    [xs[i], xs[j]] = [xs[j], xs[i]];
  }
  return xs;
}

/**
 * `n` days in [lo, hi] bunched as the record's are: most alone, some on one day in groups (a
 * building on several lots, a day many certificates are issued), the first group CLUSTER_MAX
 * strong so one frame always carries at least that many edges. At seed 1 the feed's frames read a
 * p95 of 23 and a max of 72 (the record's times 1.5: 21 and 56).
 */
function bunchedDays(n: number, lo: Day, hi: Day, rnd: () => number): Day[] {
  const out: Day[] = [];
  let first = true;
  while (out.length < n) {
    const r = rnd();
    const size = first
      ? CLUSTER_MAX
      : r < 0.65
        ? 1
        : r < 0.9
          ? between(rnd, 2, 4)
          : r < 0.99
            ? between(rnd, 5, 10)
            : between(rnd, 11, 25);
    first = false;
    const day = between(rnd, lo, hi);
    for (let k = 0; k < size && out.length < n; k++) out.push(day);
  }
  return out;
}
/** The largest group of edges on one day: the record's busiest frame (37) times HIDE_SCALE. */
const CLUSTER_MAX = 56;

/**
 * The record's mix of hide entries times HIDE_SCALE, one entry a lot, each with one edge on the
 * ruler, its days bunched (`bunchedDays`): hidden from before the ruler until 90 days after a
 * delivery by the survey's date; hidden from a building's start (from about two and a half years
 * before the survey) or a demolition after the survey, never shown again; hidden from before the
 * ruler until a demolition before the survey. The fixture's drawn lots (`drawn`) take the first
 * entries, then slot lots in a shuffled order.
 */
function recordHides(slots: SlotDays[], drawn: readonly string[], rnd: () => number): HideEntry[] {
  const n = (k: number) => Math.round(k * HIDE_SCALE);
  const lots = [
    ...drawn,
    ...shuffle(
      slots.map((s) => s.lot.id),
      rnd
    )
  ];
  let next = 0;
  const lot = () => {
    if (next >= lots.length) throw new Error('too few lots for the hide entries');
    return lots[next++];
  };
  const out: HideEntry[] = [];
  const m = RECORD_HIDE_MIX;
  for (const d of bunchedDays(n(m.shownAfterDelivery), HISTORY_FROM - SHOW_DELAY, SURVEY_DAY, rnd))
    out.push({ parcelId: lot(), day: 0, until: d + SHOW_DELAY });
  for (const d of bunchedDays(n(m.hiddenAtStart), SURVEY_DAY - 900, HISTORY_TO, rnd))
    out.push({ parcelId: lot(), day: d });
  for (const d of bunchedDays(n(m.hiddenAtDemolition), SURVEY_DAY + 1, HISTORY_TO, rnd))
    out.push({ parcelId: lot(), day: d });
  for (const d of bunchedDays(n(m.shownAtDemolition), HISTORY_FROM, SURVEY_DAY, rnd))
    out.push({ parcelId: lot(), day: 0, until: d });
  return out;
}

/**
 * The stress feed: 12,000 entries, half with an end. The fixture's drawn lots (`drawn`) take four
 * overlapping entries each, then slot lots in a shuffled order: hidden from a while before the
 * start until delivery, or from the start on; one lot in ten both.
 */
function stressHides(slots: SlotDays[], drawn: readonly string[], rnd: () => number): HideEntry[] {
  const demolish: HideEntry[] = [];
  const span = HISTORY_TO - HISTORY_FROM;
  for (const id of drawn)
    for (let k = 0; k < FIXTURE_ENTRIES; k++) {
      const day = HISTORY_FROM + int(rnd, span);
      demolish.push(
        k % 2 === 0
          ? { parcelId: id, day, until: day + between(rnd, 90, 2000) }
          : { parcelId: id, day }
      );
    }
  let needUntil = HIDES / 2 - demolish.filter((e) => e.until !== undefined).length;
  let needOpen = HIDES - demolish.length - needUntil;
  const started = shuffle(
    slots.filter((s) => s.start !== null),
    rnd
  );
  for (const s of started) {
    if (needUntil === 0 && needOpen === 0) break;
    const id = s.lot.id;
    const start = s.start!;
    const until = (): HideEntry => ({
      parcelId: id,
      day: start - int(rnd, 366),
      until: s.done ?? start + s.buildDays
    });
    if (needUntil > 0 && needOpen > 0 && rnd() < BOTH_SHARE) {
      demolish.push(until(), { parcelId: id, day: start });
      needUntil--;
      needOpen--;
    } else if (needUntil >= needOpen) {
      demolish.push(until());
      needUntil--;
    } else {
      demolish.push({ parcelId: id, day: start });
      needOpen--;
    }
  }
  if (needUntil + needOpen > 0) throw new Error('too few started slots for the hide entries');
  return demolish;
}

/**
 * Edges a 60 Hz frame crosses at 3 years/s over the ruler: each entry's day and end on the ruler,
 * binned by frame (only frames with an edge count, as the record's figures were taken).
 */
export function edgesPerFrame(demolish: readonly HideEntry[]): {
  edges: number;
  mean: number;
  p95: number;
  max: number;
} {
  const perFrame = 1095.7 / 60;
  const bins = new Map<number, number>();
  let edges = 0;
  for (const e of demolish)
    for (const d of [e.day, e.until])
      if (d !== undefined && d >= HISTORY_FROM && d <= HISTORY_TO) {
        edges++;
        const f = Math.floor((d - HISTORY_FROM) / perFrame);
        bins.set(f, (bins.get(f) ?? 0) + 1);
      }
  const v = [...bins.values()].sort((a, b) => a - b);
  const frames = (HISTORY_TO - HISTORY_FROM) / perFrame;
  return {
    edges,
    mean: edges / frames,
    p95: v[Math.floor(v.length * 0.95)] ?? 0,
    max: v[v.length - 1] ?? 0
  };
}

/** Every edge day of an update's hide entries (starts and ends), ascending. */
export function hideEdgeDays(update: TimelineUpdate): Float64Array {
  const out: number[] = [];
  for (const e of update.demolish) {
    out.push(e.day);
    if (e.until !== undefined) out.push(e.until);
  }
  return Float64Array.from(out).sort();
}

/** The `cellM` square a point falls in, `h<col>_<row>` from the spread's south-west corner. */
function cellKey([x, y]: [number, number], cellM: number): string {
  const col = Math.floor(((x - BBOX.w) * M_PER_DEG_LNG) / cellM);
  const row = Math.floor(((y - BBOX.s) * M_PER_DEG_LAT) / cellM);
  return `h${col}_${row}`;
}

/** [west, south, east, north]. */
export type Bounds = [number, number, number, number];
const inside = (b: Bounds | undefined, x: number, y: number) =>
  !b || (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]);

/**
 * What a day shows: buildings (slots from their first stage, until a Planning outline leaves) and
 * look records in time, with their first vertex or anchor in `bounds` (citywide without), and the
 * lots hidden (citywide). No zoom gate: the debug snapshot's `looksShown` has it.
 */
export function historyShownAt(
  h: { update: TimelineUpdate; looks: LotLooks },
  day: Day,
  bounds?: Bounds
): { buildings: number; looks: number; hiddenLots: number } {
  let buildings = 0;
  for (const c of h.update.cells) {
    const first = new Int32Array(c.slotProjectIds.length).fill(-1);
    for (let k = c.partCount - 1; k >= 0; k--) first[c.partSlot[k]] = c.startIndices[k];
    const ns = c.slotStages.length / c.slotProjectIds.length;
    c.slotProjectIds.forEach((_, s) => {
      let begun = Infinity;
      for (let j = 0; j < ns; j++) {
        const d = c.slotStages[ns * s + j];
        if (d < begun) begun = d;
      }
      const gone = c.slotEnd[2 * s + 1] === 2 && c.slotEnd[2 * s] <= day;
      const v = first[s];
      if (begun <= day && !gone && inside(bounds, c.positions[2 * v], c.positions[2 * v + 1]))
        buildings++;
    });
  }
  const l = h.looks;
  let looks = 0;
  for (let i = 0; i < l.kind.length; i++)
    if (lookShown(l.from[i], l.to[i], day) && inside(bounds, l.anchor[2 * i], l.anchor[2 * i + 1]))
      looks++;
  return { buildings, looks, hiddenLots: hiddenLotsAt(h.update, day).size };
}

/** The lots an update's hide entries hide on `day`. */
export function hiddenLotsAt(update: TimelineUpdate, day: Day): Set<string> {
  const hidden = new Set<string>();
  for (const e of update.demolish)
    if (e.day <= day && (e.until === undefined || day < e.until)) hidden.add(e.parcelId);
  return hidden;
}

/** The geometry the looks become: dashes of the tape and the unbuilt outline, and every vertex. */
export function lookGeometryCounts(l: LotLooks): {
  tapeDashes: number;
  unbuiltDashes: number;
  vertices: number;
} {
  const g = lookGeometry(l);
  const paths: LookPaths[] = [
    g.outlines,
    g.tapeBase,
    g.tapeDashes,
    g.sand,
    g.slabs,
    g.floors,
    g.floorLines,
    g.wire,
    g.wireFeet
  ];
  const points: LookPoints[] = [g.marks, g.tags, g.tagStems];
  const vertices =
    paths.reduce((a, p) => a + p.positions.length / 3, 0) +
    points.reduce((a, p) => a + p.positions.length / 3, 0);
  const unbuiltDashes = g.wire.length + g.wireFeet.length;
  return { tapeDashes: g.tapeDashes.length, unbuiltDashes, vertices };
}
