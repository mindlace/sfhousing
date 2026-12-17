// Lot looks' geometry (docs/dev/map-interfaces.md "Lot looks"): pure, built once per
// `setLotLooks`, never per frame. Each record's ring becomes the paths, polygons and points of
// its look's sublayers, each tagged with its record, so a pick maps back and the window extension
// reads the record's days and zoom gate.
import { dashPath } from '../dash';
import { LOT_LOOK, type LotLookKind, type LotLooks } from '../types';
import { ZOOM_UNBOUNDED, lookZoomRange } from './look-state';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

/** The demolition tape: 2 m of yellow, 2 m of its dark base. */
export const TAPE_DASH_M = 2;
/** The cleared lot's dots: one each 2.2 m, rows offset by half a step. */
export const SAND_DOT_STEP_M = 2.2;
/** Height of every flat look above the ground, metres. */
export const LOOK_FLAT_Z = 0.25;

type Ring = [number, number][];

/** The ring as dashes of TAPE_DASH_M with gaps of TAPE_DASH_M, from its first vertex. */
export function tapeDashes(ring: Ring): Ring[] {
  return dashPath(ring, TAPE_DASH_M, TAPE_DASH_M, true) as Ring[];
}

/** Even-odd point in ring. */
function inside(ring: Ring, x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

/**
 * Dots on a grid `stepM` metres apart inside the ring, each row offset by half a step: rows from
 * half a step above the ring's south edge, columns from its west edge.
 */
export function stipple(ring: Ring, stepM: number): Ring {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [x, y] of ring) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const dx = stepM / M_PER_DEG_LNG;
  const dy = stepM / M_PER_DEG_LAT;
  const out: Ring = [];
  let row = 0;
  for (let y = y0 + dy / 2; y < y1; y += dy, row++)
    for (let x = x0 + (row % 2 ? dx / 2 : 0); x < x1; x += dx)
      if (inside(ring, x, y)) out.push([x, y]);
  return out;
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
  /** Per record: the gate's lng, lat and its zoom range [min, max) (`lookZoomRange`, ±ZOOM_UNBOUNDED for no bound). */
  gate: Float32Array;
  /** Before: the lot's outline. */
  outlines: LookPaths;
  /** Demolition: the ring under the tape, in its dark colour. */
  tapeBase: LookPaths;
  /** Demolition: the tape's yellow dashes. */
  tapeDashes: LookPaths;
  /** Cleared: the lot in sand. */
  sand: LookPaths;
  /** Cleared: the dots on the sand. */
  sandDots: LookPoints;
  /** Slab: the lot in concrete grey, and its edge (the same rings). */
  slabs: LookPaths;
  /** Marks, at their anchors. */
  marks: LookPoints & { markOf: Uint8Array };
}

class PathsBuilder {
  private starts: number[] = [0];
  private xyz: number[] = [];
  private recs: number[] = [];
  add(path: readonly (readonly number[])[], record: number): void {
    for (const p of path) this.xyz.push(p[0], p[1], LOOK_FLAT_Z);
    this.starts.push(this.xyz.length / 3);
    this.recs.push(record);
  }
  done(): LookPaths {
    return {
      length: this.recs.length,
      startIndices: Uint32Array.from(this.starts),
      positions: Float64Array.from(this.xyz),
      record: Uint32Array.from(this.recs)
    };
  }
}

class PointsBuilder {
  private xyz: number[] = [];
  readonly recs: number[] = [];
  add(x: number, y: number, record: number): void {
    this.xyz.push(x, y, LOOK_FLAT_Z);
    this.recs.push(record);
  }
  done(): LookPoints {
    return {
      length: this.recs.length,
      positions: Float64Array.from(this.xyz),
      record: Uint32Array.from(this.recs)
    };
  }
}

/**
 * Every record's sublayer geometry. Before: an outline; demolition: the tape's base and dashes;
 * cleared: sand and its dots; slab: a slab and its edge; mark: a point at its anchor. The stalled
 * floors, the unbuilt outline and the tags draw nothing here. A record's gate point is its anchor
 * when it has one (finite, not 0, 0), else its ring's vertex mean.
 */
export function lookGeometry(l: LotLooks): LookGeometry {
  const n = l.kind.length;
  const window = new Float32Array(2 * n);
  const gate = new Float32Array(4 * n);
  const outlines = new PathsBuilder();
  const tapeBase = new PathsBuilder();
  const dashes = new PathsBuilder();
  const sand = new PathsBuilder();
  const dots = new PointsBuilder();
  const slabs = new PathsBuilder();
  const marks = new PointsBuilder();
  const markOf: number[] = [];
  for (let i = 0; i < n; i++) {
    const kind = l.kind[i] as LotLookKind;
    const ring: Ring = [];
    for (let v = l.startIndices[i]; v < l.startIndices[i + 1]; v++)
      ring.push([l.positions[2 * v], l.positions[2 * v + 1]]);
    window[2 * i] = l.from[i];
    window[2 * i + 1] = l.to[i];
    const [ax, ay] = gatePoint(l, i, ring);
    const [min, max] = lookZoomRange(kind);
    const bound = (z: number) => Math.max(-ZOOM_UNBOUNDED, Math.min(ZOOM_UNBOUNDED, z));
    gate.set([ax, ay, bound(min), bound(max)], 4 * i);
    switch (kind) {
      case LOT_LOOK.before:
        outlines.add(ring, i);
        break;
      case LOT_LOOK.demolition:
        tapeBase.add(ring, i);
        for (const d of tapeDashes(ring)) dashes.add(d, i);
        break;
      case LOT_LOOK.cleared:
        sand.add(ring, i);
        for (const [x, y] of stipple(ring, SAND_DOT_STEP_M)) dots.add(x, y, i);
        break;
      case LOT_LOOK.slab:
        slabs.add(ring, i);
        break;
      case LOT_LOOK.mark:
        marks.add(l.anchor[2 * i], l.anchor[2 * i + 1], i);
        markOf.push(l.markOf[i]);
        break;
    }
  }
  return {
    records: n,
    window,
    gate,
    outlines: outlines.done(),
    tapeBase: tapeBase.done(),
    tapeDashes: dashes.done(),
    sand: sand.done(),
    sandDots: dots.done(),
    slabs: slabs.done(),
    marks: { ...marks.done(), markOf: Uint8Array.from(markOf) }
  };
}

function gatePoint(l: LotLooks, i: number, ring: Ring): [number, number] {
  const x = l.anchor[2 * i];
  const y = l.anchor[2 * i + 1];
  if (ring.length === 0 || (Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0)))
    return [x, y];
  // The closing vertex repeats the first: leave it out of the mean.
  const m = Math.max(ring.length - 1, 1);
  let sx = 0;
  let sy = 0;
  for (let k = 0; k < m; k++) {
    sx += ring[k][0];
    sy += ring[k][1];
  }
  return [sx / m, sy / m];
}
