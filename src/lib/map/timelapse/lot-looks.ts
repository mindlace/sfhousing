// Lot looks' geometry (docs/dev/map-interfaces.md "Lot looks"): pure, built once per
// `setLotLooks`, never per frame. Each record's ring becomes the paths, polygons and points of
// its look's sublayers, each tagged with its record, so a pick maps back and the window extension
// reads the record's days and zoom gate. One counting pass sizes every typed array, a second
// writes straight into them: no per-ring arrays, no growing lists.
import { dashPath } from '../dash';
import { LOT_LOOK, type LotLookKind, type LotLooks } from '../types';
import { ZOOM_UNBOUNDED, lookZoomRange } from './look-state';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

/** The demolition tape: 2 m of yellow, 2 m of its dark base. */
export const TAPE_DASH_M = 2;
/** Height of every flat look above the ground, metres. */
export const LOOK_FLAT_Z = 0.25;

type Ring = [number, number][];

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
}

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
  vertex(x: number, y: number): void {
    const o = 3 * this.v++;
    this.positions[o] = x;
    this.positions[o + 1] = y;
    this.positions[o + 2] = LOOK_FLAT_Z;
  }
  /** Copies vertices [a, b) of `p` (lng, lat pairs) as one path of `record`. */
  ring(p: Float64Array, a: number, b: number, record: number): void {
    for (let k = a; k < b; k++) this.vertex(p[2 * k], p[2 * k + 1]);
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
 * The ring [a, b) of `p` as tape dashes (`dashPath`'s rule, closed): with `out`, written as
 * paths of `record`; without, only counted. Returns [dashes, vertices].
 */
function dashRing(
  p: Float64Array,
  a: number,
  b: number,
  out: Paths | null,
  record: number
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
    out.vertex(px(seg) + (px(seg + 1) - px(seg)) * t, py(seg) + (py(seg + 1) - py(seg)) * t);
  };
  for (let s = 0; s < total; s += 2 * TAPE_DASH_M) {
    const e = Math.min(s + TAPE_DASH_M, total);
    at(s);
    vertices++;
    for (let i = seg + 1; i < m - 1; i++) {
      if (cum[i] >= e) break;
      if (cum[i] > s) {
        out?.vertex(px(i), py(i));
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

/**
 * Every record's sublayer geometry. Before: an outline; demolition: the tape's base and dashes;
 * cleared: sand; slab: a slab and its edge; mark: a point at its anchor. The stalled floors, the
 * unbuilt outline and the tags draw nothing here. A record's gate point is its anchor when it has
 * one (finite, not 0, 0), else its ring's vertex mean.
 */
export function lookGeometry(l: LotLooks): LookGeometry {
  const n = l.kind.length;
  const { positions: p, startIndices: si } = l;
  // Pass 1: count.
  const count = { outlines: [0, 0], tapeBase: [0, 0], dashes: [0, 0], sand: [0, 0], slabs: [0, 0] };
  let marks = 0;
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
    marks: { length: marks, positions: markPositions, record: markRecord, markOf }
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
