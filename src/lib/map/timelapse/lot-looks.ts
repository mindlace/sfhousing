// Lot looks' geometry (docs/dev/map-interfaces.md "Lot looks"): pure, built once per
// `setLotLooks`, never per frame. Each record's ring becomes the paths, polygons and points of
// its look's sublayers, each tagged with its record, so a pick maps back and the window extension
// reads the record's days and zoom gate. One counting pass sizes every typed array, a second
// writes straight into them: no per-ring arrays, no growing lists.
import { dashPath } from '../dash';
import { LOT_LOOK, type LotLookKind, type LotLooks } from '../types';
import { ZOOM_UNBOUNDED, lookZoomRange } from './look-state';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';

/** The demolition tape: 2 m of yellow, 2 m of its dark base. */
export const TAPE_DASH_M = 2;
/** Height of every flat look above the ground, metres. */
export const LOOK_FLAT_Z = 0.25;
/** The unbuilt outline: dashes of 2.5 m with 2 m gaps, along its rings and up its corners. */
export const UNBUILT_DASH_M = 2.5;
export const UNBUILT_GAP_M = 2;
/** A corner turns by more than this, degrees; a ring keeps at most CORNERS_MAX. */
export const CORNER_TURN_DEG = 50;
export const CORNERS_MAX = 8;
/** A corner's turn is read between points at least this far along the ring either side, metres. */
const CORNER_REACH_M = 1;
/** Of two corners closer than this, metres, only the sharper is kept. */
const CORNER_APART_M = 3;

type Ring = [number, number][];
type Path3 = [number, number, number][];

/** The ring as dashes of TAPE_DASH_M with gaps of TAPE_DASH_M, from its first vertex (reference). */
export function tapeDashes(ring: Ring): Ring[] {
  return dashPath(ring, TAPE_DASH_M, TAPE_DASH_M, true) as Ring[];
}

/** Paths or polygons of one sublayer: xyz vertices, one record per path. */
export interface LookPaths {
  length: number;
  startIndices: Uint32Array; // length + 1
  positions: Float64Array; // lng, lat, z
  record: Uint32Array; // the record each path comes from
}

/** Points of one sublayer, one record each. */
export interface LookPoints {
  length: number;
  positions: Float64Array; // lng, lat, z
  record: Uint32Array;
}

/** Typed arrays per sublayer, each with its record index; the records' days and gates. */
export interface LookGeometry {
  records: number;
  /** Per record: from, to. */
  window: Float32Array;
  /**
   * Per record: the gate's lng, lat and its zoom range [min, max) (`lookZoomRange`,
   * ±ZOOM_UNBOUNDED for no bound).
   */
  gate: Float32Array;
  /** Per record: the gate point in double precision (the sand's dots are laid from it). */
  point: Float64Array;
  /** Before: the lot's outline. */
  outlines: LookPaths;
  /** Demolition: the ring under the tape, in its dark colour. */
  tapeBase: LookPaths;
  /** Demolition: the tape's yellow dashes. */
  tapeDashes: LookPaths;
  /** Cleared: the lot in sand (its dots are drawn in the fragment shader). */
  sand: LookPaths;
  /** Slab: the lot in concrete grey, and its edge (the same rings). */
  slabs: LookPaths;
  /** Marks, at their anchors; `markOf` as float for the shader. */
  marks: LookPoints & { markOf: Float32Array };
  /** Stalled floors: the lot's ring at its base, extruded by `floorHeight`. */
  floors: LookPaths;
  /** Per floors polygon: topM less baseM. */
  floorHeight: Float32Array;
  /** Stalled floors: a ring at each floor's top and a solid edge up each corner. */
  floorLines: LookPaths;
  /** The unbuilt outline: `unbuiltWire`'s dashes. */
  wire: LookPaths;
  /** Tags: their text at the anchor, at topM. */
  tags: LookPoints & { text: string[] };
  /** Each tag's stem, at the same point; `markOf` is TAG_STEM for the mark layer. */
  tagStems: LookPoints & { markOf: Float32Array };
}

/** The mark layer's shape for a tag's stem (beyond every look a mark stands for). */
export const TAG_STEM = 8;

/** A sublayer's arrays while they are written. */
class Paths {
  readonly startIndices: Uint32Array;
  readonly positions: Float64Array;
  readonly record: Uint32Array;
  private n = 0;
  private v = 0;
  constructor(paths: number, vertices: number) {
    this.startIndices = new Uint32Array(paths + 1);
    this.positions = new Float64Array(3 * vertices);
    this.record = new Uint32Array(paths);
  }
  vertex(x: number, y: number, z = LOOK_FLAT_Z): void {
    const o = 3 * this.v++;
    this.positions[o] = x;
    this.positions[o + 1] = y;
    this.positions[o + 2] = z;
  }
  /** Copies vertices [a, b) of `p` (lng, lat pairs) at height `z` as one path of `record`. */
  ring(p: Float64Array, a: number, b: number, record: number, z = LOOK_FLAT_Z): void {
    for (let k = a; k < b; k++) this.vertex(p[2 * k], p[2 * k + 1], z);
    this.end(record);
  }
  end(record: number): void {
    this.record[this.n++] = record;
    this.startIndices[this.n] = this.v;
  }
  done(): LookPaths {
    return {
      length: this.record.length,
      startIndices: this.startIndices,
      positions: this.positions,
      record: this.record
    };
  }
}

/** Grown, never shrunk: cumulative metres along the ring being dashed. */
let cum = new Float64Array(64);

/**
 * The ring [a, b) of `p` as dashes of `on` metres with `off` gaps, measured along the ground from
 * its first vertex (`dashPath`'s rule, closed), at height `z`: with `out`, written as paths of
 * `record`; without, only counted. Returns [dashes, vertices].
 */
function dashRing(
  p: Float64Array,
  a: number,
  b: number,
  out: Paths | null,
  record: number,
  on = TAPE_DASH_M,
  off = TAPE_DASH_M,
  z = LOOK_FLAT_Z
): [number, number] {
  const n = b - a;
  if (n < 2) return [0, 0];
  const closed = p[2 * a] === p[2 * (b - 1)] && p[2 * a + 1] === p[2 * (b - 1) + 1];
  const m = closed ? n : n + 1; // points, the closing one included
  const px = (i: number) => p[2 * (a + (i % n))];
  const py = (i: number) => p[2 * (a + (i % n)) + 1];
  if (cum.length < m) cum = new Float64Array(2 * m);
  cum[0] = 0;
  for (let i = 1; i < m; i++)
    cum[i] =
      cum[i - 1] +
      Math.hypot((px(i) - px(i - 1)) * M_PER_DEG_LNG, (py(i) - py(i - 1)) * M_PER_DEG_LAT);
  const total = cum[m - 1];
  let dashes = 0;
  let vertices = 0;
  let seg = 0;
  const at = (d: number) => {
    while (seg < m - 2 && cum[seg + 1] < d) seg++;
    if (!out) return;
    const span = cum[seg + 1] - cum[seg];
    const t = span === 0 ? 0 : (d - cum[seg]) / span;
    out.vertex(px(seg) + (px(seg + 1) - px(seg)) * t, py(seg) + (py(seg + 1) - py(seg)) * t, z);
  };
  for (let s = 0; s < total; s += on + off) {
    const e = Math.min(s + on, total);
    at(s);
    vertices++;
    for (let i = seg + 1; i < m - 1; i++) {
      if (cum[i] >= e) break;
      if (cum[i] > s) {
        out?.vertex(px(i), py(i), z);
        vertices++;
      }
    }
    at(e);
    vertices++;
    out?.end(record);
    dashes++;
  }
  return [dashes, vertices];
}

/** Vertices [a, end) of the ring [a, b): its closing vertex, when it repeats the first, left out. */
function ringEnd(p: Float64Array, a: number, b: number): number {
  return b - a > 1 && p[2 * a] === p[2 * (b - 1)] && p[2 * a + 1] === p[2 * (b - 1) + 1]
    ? b - 1
    : b;
}

/**
 * The vertex indices of the ring [a, b)'s corners, in ring order: where it turns by more than
 * CORNER_TURN_DEG, read between the vertices at least CORNER_REACH_M away either side (so a corner
 * drawn as a short bevel still counts and a curve of short segments does not), the sharper of two
 * within CORNER_APART_M, at most CORNERS_MAX, the sharpest.
 */
function cornerIndices(p: Float64Array, a: number, b: number): number[] {
  const n = ringEnd(p, a, b) - a;
  if (n < 3) return [];
  const xm = (i: number) => p[2 * (a + (((i % n) + n) % n))] * M_PER_DEG_LNG;
  const ym = (i: number) => p[2 * (a + (((i % n) + n) % n)) + 1] * M_PER_DEG_LAT;
  const min = Math.cos((CORNER_TURN_DEG * Math.PI) / 180);
  const found: { i: number; cos: number }[] = [];
  for (let i = 0; i < n; i++) {
    const x = xm(i);
    const y = ym(i);
    let j = i - 1;
    while (j > i - n + 1 && Math.hypot(xm(j) - x, ym(j) - y) < CORNER_REACH_M) j--;
    let k = i + 1;
    while (k < i + n - 1 && Math.hypot(xm(k) - x, ym(k) - y) < CORNER_REACH_M) k++;
    const ax = x - xm(j);
    const ay = y - ym(j);
    const bx = xm(k) - x;
    const by = ym(k) - y;
    const len = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (len === 0) continue;
    const cos = (ax * bx + ay * by) / len;
    if (cos < min) found.push({ i, cos });
  }
  found.sort((u, v) => u.cos - v.cos || u.i - v.i);
  const kept: number[] = [];
  for (const { i } of found) {
    if (kept.some((q) => Math.hypot(xm(q) - xm(i), ym(q) - ym(i)) < CORNER_APART_M)) continue;
    kept.push(i);
    if (kept.length === CORNERS_MAX) break;
  }
  return kept.sort((u, v) => u - v).map((i) => a + i);
}

/** Packs a ring into lng, lat pairs, as `LotLooks.positions` holds it. */
const pack = (ring: Ring): Float64Array => Float64Array.from(ring.flat());

/** Paths written by `into` as xyz arrays (the reference functions' form). */
function collect(count: [number, number], into: (out: Paths) => void): Path3[] {
  const out = new Paths(count[0], count[1]);
  into(out);
  const g = out.done();
  const paths: Path3[] = [];
  for (let d = 0; d < g.length; d++) {
    const path: Path3 = [];
    for (let v = g.startIndices[d]; v < g.startIndices[d + 1]; v++)
      path.push([g.positions[3 * v], g.positions[3 * v + 1], g.positions[3 * v + 2]]);
    paths.push(path);
  }
  return paths;
}

/** A ring's corners (lng, lat): at most CORNERS_MAX, where it turns by over CORNER_TURN_DEG. */
export function corners(ring: Ring): Ring {
  const p = pack(ring);
  return cornerIndices(p, 0, ring.length).map((k): [number, number] => [p[2 * k], p[2 * k + 1]]);
}

/** Dashes of a vertical from `z0` to `z1` at vertex `k`: [dashes, vertices], written to `out`. */
function dashUp(
  p: Float64Array,
  k: number,
  z0: number,
  z1: number,
  out: Paths | null,
  record: number
): [number, number] {
  let dashes = 0;
  for (let z = z0; z < z1; z += UNBUILT_DASH_M + UNBUILT_GAP_M) {
    if (out) {
      out.vertex(p[2 * k], p[2 * k + 1], z);
      out.vertex(p[2 * k], p[2 * k + 1], Math.min(z + UNBUILT_DASH_M, z1));
      out.end(record);
    }
    dashes++;
  }
  return [dashes, 2 * dashes];
}

/**
 * The unbuilt outline of the ring [a, b): dashed rings at `baseM` (lifted to LOOK_FLAT_Z, over a
 * slab) and `topM`, dashed verticals at its corners; counted, or written to `out`.
 */
function wireInto(
  p: Float64Array,
  a: number,
  b: number,
  baseM: number,
  topM: number,
  out: Paths | null,
  record: number,
  at: number[] = cornerIndices(p, a, b)
): [number, number] {
  const base = Math.max(baseM, LOOK_FLAT_Z);
  let dashes = 0;
  let vertices = 0;
  const add = ([d, v]: [number, number]) => {
    dashes += d;
    vertices += v;
  };
  add(dashRing(p, a, b, out, record, UNBUILT_DASH_M, UNBUILT_GAP_M, base));
  add(dashRing(p, a, b, out, record, UNBUILT_DASH_M, UNBUILT_GAP_M, topM));
  for (const k of at) add(dashUp(p, k, base, topM, out, record));
  return [dashes, vertices];
}

/** The unbuilt outline: dashed rings at base and top, dashed verticals at the corners (xyz). */
export function unbuiltWire(ring: Ring, baseM: number, topM: number): Path3[] {
  const p = pack(ring);
  const n = ring.length;
  return collect(wireInto(p, 0, n, baseM, topM, null, 0), (out) =>
    wireInto(p, 0, n, baseM, topM, out, 0)
  );
}

/** Floor `k`'s top above its base, metres: the generator's ground storey, then its storeys. */
const floorTopM = (k: number) => GROUND_FTF_M + (k - 1) * FTF_M;

/** One ring at each floor's top, from `baseM` (xyz). */
export function floorRings(ring: Ring, baseM: number, floors: number): Path3[] {
  const out: Path3[] = [];
  for (let k = 1; k <= floors; k++) {
    const z = baseM + floorTopM(k);
    out.push(ring.map(([x, y]): [number, number, number] => [x, y, z]));
  }
  return out;
}

/** A homes tag's text: '+4', '−1' (a true minus, U+2212), thousands grouped. */
export function tagText(homes: number): string {
  const n = Math.abs(homes).toLocaleString('en-US');
  return homes < 0 ? `−${n}` : `+${n}`;
}

/**
 * Every record's sublayer geometry. Before: an outline; demolition: the tape's base and dashes;
 * cleared: sand; slab: a slab and its edge; mark: a point at its anchor; stalled floors: a solid
 * from baseM to topM, a line at each floor's top and up each corner; unbuilt: `unbuiltWire`'s
 * dashes; tag: its text and stem at its gate point, at topM. A record's gate point is its anchor
 * when it has one (finite, not 0, 0), else its ring's vertex mean.
 */
export function lookGeometry(l: LotLooks): LookGeometry {
  const n = l.kind.length;
  const { positions: p, startIndices: si } = l;
  // Pass 1: count.
  const count = {
    outlines: [0, 0],
    tapeBase: [0, 0],
    dashes: [0, 0],
    sand: [0, 0],
    slabs: [0, 0],
    floors: [0, 0],
    floorLines: [0, 0],
    wire: [0, 0]
  };
  let marks = 0;
  let tags = 0;
  /** Each stalled or unbuilt record's corners, found once. */
  const cornersOf: number[][] = [];
  const sum = (c: number[], [d, v]: [number, number]) => {
    c[0] += d;
    c[1] += v;
  };
  for (let i = 0; i < n; i++) {
    const a = si[i];
    const b = si[i + 1];
    const add = (c: number[]) => {
      c[0]++;
      c[1] += b - a;
    };
    switch (l.kind[i]) {
      case LOT_LOOK.before:
        add(count.outlines);
        break;
      case LOT_LOOK.demolition: {
        add(count.tapeBase);
        const [d, v] = dashRing(p, a, b, null, i);
        count.dashes[0] += d;
        count.dashes[1] += v;
        break;
      }
      case LOT_LOOK.cleared:
        add(count.sand);
        break;
      case LOT_LOOK.slab:
        add(count.slabs);
        break;
      case LOT_LOOK.mark:
        marks++;
        break;
      case LOT_LOOK.stalledFloors: {
        add(count.floors);
        const at = (cornersOf[i] = cornerIndices(p, a, b));
        const floors = l.floors[i];
        sum(count.floorLines, [floors + at.length, floors * (b - a) + 2 * at.length]);
        break;
      }
      case LOT_LOOK.unbuilt: {
        const at = (cornersOf[i] = cornerIndices(p, a, b));
        sum(count.wire, wireInto(p, a, b, l.baseM[i], l.topM[i], null, i, at));
        break;
      }
      case LOT_LOOK.tag:
        tags++;
        break;
    }
  }
  // Pass 2: write.
  const outlines = new Paths(count.outlines[0], count.outlines[1]);
  const tapeBase = new Paths(count.tapeBase[0], count.tapeBase[1]);
  const dashes = new Paths(count.dashes[0], count.dashes[1]);
  const sand = new Paths(count.sand[0], count.sand[1]);
  const slabs = new Paths(count.slabs[0], count.slabs[1]);
  const markPositions = new Float64Array(3 * marks);
  const markRecord = new Uint32Array(marks);
  const markOf = new Float32Array(marks);
  const floors = new Paths(count.floors[0], count.floors[1]);
  const floorHeight = new Float32Array(count.floors[0]);
  const floorLines = new Paths(count.floorLines[0], count.floorLines[1]);
  const wire = new Paths(count.wire[0], count.wire[1]);
  const tagPositions = new Float64Array(3 * tags);
  const tagRecord = new Uint32Array(tags);
  const texts: string[] = [];
  const stemOf = new Float32Array(tags).fill(TAG_STEM);
  let f = 0;
  let t = 0;
  const window = new Float32Array(2 * n);
  const gate = new Float32Array(4 * n);
  const point = new Float64Array(2 * n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const a = si[i];
    const b = si[i + 1];
    const kind = l.kind[i] as LotLookKind;
    window[2 * i] = l.from[i];
    window[2 * i + 1] = l.to[i];
    gatePoint(l, i, a, b, point);
    gate[4 * i] = point[2 * i];
    gate[4 * i + 1] = point[2 * i + 1];
    const [min, max] = lookZoomRange(kind);
    gate[4 * i + 2] = Math.max(-ZOOM_UNBOUNDED, Math.min(ZOOM_UNBOUNDED, min));
    gate[4 * i + 3] = Math.max(-ZOOM_UNBOUNDED, Math.min(ZOOM_UNBOUNDED, max));
    switch (kind) {
      case LOT_LOOK.before:
        outlines.ring(p, a, b, i);
        break;
      case LOT_LOOK.demolition:
        tapeBase.ring(p, a, b, i);
        dashRing(p, a, b, dashes, i);
        break;
      case LOT_LOOK.cleared:
        sand.ring(p, a, b, i);
        break;
      case LOT_LOOK.slab:
        slabs.ring(p, a, b, i);
        break;
      case LOT_LOOK.mark:
        markPositions[3 * k] = l.anchor[2 * i];
        markPositions[3 * k + 1] = l.anchor[2 * i + 1];
        markPositions[3 * k + 2] = LOOK_FLAT_Z;
        markRecord[k] = i;
        markOf[k++] = l.markOf[i];
        break;
      case LOT_LOOK.stalledFloors: {
        const base = l.baseM[i];
        const top = l.topM[i];
        floors.ring(p, a, b, i, base);
        floorHeight[f++] = top - base;
        for (let n = 1; n <= l.floors[i]; n++) floorLines.ring(p, a, b, i, base + floorTopM(n));
        for (const c of cornersOf[i]) {
          floorLines.vertex(p[2 * c], p[2 * c + 1], base);
          floorLines.vertex(p[2 * c], p[2 * c + 1], top);
          floorLines.end(i);
        }
        break;
      }
      case LOT_LOOK.unbuilt:
        wireInto(p, a, b, l.baseM[i], l.topM[i], wire, i, cornersOf[i]);
        break;
      case LOT_LOOK.tag:
        tagPositions[3 * t] = point[2 * i];
        tagPositions[3 * t + 1] = point[2 * i + 1];
        tagPositions[3 * t + 2] = l.topM[i];
        tagRecord[t++] = i;
        texts.push(tagText(l.homes[i]));
        break;
    }
  }
  return {
    records: n,
    window,
    gate,
    point,
    outlines: outlines.done(),
    tapeBase: tapeBase.done(),
    tapeDashes: dashes.done(),
    sand: sand.done(),
    slabs: slabs.done(),
    marks: { length: marks, positions: markPositions, record: markRecord, markOf },
    floors: floors.done(),
    floorHeight,
    floorLines: floorLines.done(),
    wire: wire.done(),
    tags: { length: tags, positions: tagPositions, record: tagRecord, text: texts },
    tagStems: { length: tags, positions: tagPositions, record: tagRecord, markOf: stemOf }
  };
}

/** Writes record `i`'s gate point into `point[2 i]`, `point[2 i + 1]`. */
function gatePoint(l: LotLooks, i: number, a: number, b: number, point: Float64Array): void {
  let x = l.anchor[2 * i];
  let y = l.anchor[2 * i + 1];
  if (b > a && !(Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0))) {
    // The vertex mean; a closing vertex that repeats the first is left out.
    const p = l.positions;
    const closed = b - a > 1 && p[2 * a] === p[2 * (b - 1)] && p[2 * a + 1] === p[2 * (b - 1) + 1];
    const end = closed ? b - 1 : b;
    x = 0;
    y = 0;
    for (let k = a; k < end; k++) {
      x += p[2 * k];
      y += p[2 * k + 1];
    }
    x /= end - a;
    y /= end - a;
  }
  point[2 * i] = x;
  point[2 * i + 1] = y;
}
