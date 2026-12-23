// Lot looks' geometry (docs/dev/map-interfaces.md "Lot looks"): pure, built once per
// `setLotLooks`, never per frame. Each record's ring becomes the paths, polygons and points of
// its look's sublayers, each tagged with its record, so a pick maps back and the window extension
// reads the record's days and zoom gate. One counting pass sizes every typed array, a second
// writes straight into them: on a flat map no per-ring arrays and no growing lists. On the ground,
// a flat look's ring is first laid on the slope (`layRings`: an array a ring and one list that
// grows), and what stands keeps its floors level on its lot's base.
import { dashPath } from '../dash';
import { drapePath } from '../ground/drape';
import { standsOf } from '../ground/stand';
import { LOT_LOOK, floorsTopM, type LotLookKind, type LotLooks } from '../types';
import { ZOOM_UNBOUNDED, lookZoomRange } from './look-state';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';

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
  /** Per record: the ground at its gate point, metres; 0 on a flat map. */
  gateGroundM: Float32Array;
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
  /** Stalled floors: the ring at the building's base, extruded by `floorHeight`. */
  floors: LookPaths;
  /** Per floors polygon: topM less baseM. */
  floorHeight: Float32Array;
  /** Stalled floors: a ring at each floor's top and a solid edge up each corner. */
  floorLines: LookPaths;
  /** The unbuilt outline: `unbuiltWire`'s dashes, less those in `wireFeet`. */
  wire: LookPaths;
  /** An unbuilt outline over a slab: its lower ring's dashes, on the ground. None on a flat map. */
  wireFeet: LookPaths;
  /** Tags: their text at the anchor, topM above the base. */
  tags: LookPoints & { text: string[] };
  /** Each tag's stem, at the same point; `markOf` is TAG_STEM for the mark layer. */
  tagStems: LookPoints & { markOf: Float32Array };
}

/** The mark layer's shape for a tag's stem (beyond every look a mark stands for). */
export const TAG_STEM = 8;

/** One height for a whole path, or one per vertex of the array it is read from. */
type Heights = number | Float64Array;
const heightAt = (z: Heights, k: number): number => (typeof z === 'number' ? z : z[k]);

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
  ring(p: Float64Array, a: number, b: number, record: number, z: Heights = LOOK_FLAT_Z): void {
    for (let k = a; k < b; k++) this.vertex(p[2 * k], p[2 * k + 1], heightAt(z, k));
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
  z: Heights = LOOK_FLAT_Z
): [number, number] {
  const n = b - a;
  if (n < 2) return [0, 0];
  const closed = p[2 * a] === p[2 * (b - 1)] && p[2 * a + 1] === p[2 * (b - 1) + 1];
  const m = closed ? n : n + 1; // points, the closing one included
  const px = (i: number) => p[2 * (a + (i % n))];
  const py = (i: number) => p[2 * (a + (i % n)) + 1];
  const pz = (i: number) => heightAt(z, a + (i % n));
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
    out.vertex(
      px(seg) + (px(seg + 1) - px(seg)) * t,
      py(seg) + (py(seg + 1) - py(seg)) * t,
      pz(seg) + (pz(seg + 1) - pz(seg)) * t
    );
  };
  for (let s = 0; s < total; s += on + off) {
    const e = Math.min(s + on, total);
    at(s);
    vertices++;
    for (let i = seg + 1; i < m - 1; i++) {
      if (cum[i] >= e) break;
      if (cum[i] > s) {
        out?.vertex(px(i), py(i), pz(i));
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

/** A ring of the unbuilt outline, dashed, at height `z`; counted, or written to `out`. */
const wireRing = (
  p: Float64Array,
  a: number,
  b: number,
  z: Heights,
  out: Paths | null,
  record: number
) => dashRing(p, a, b, out, record, UNBUILT_DASH_M, UNBUILT_GAP_M, z);

/**
 * The unbuilt outline of the ring [a, b): dashed rings at `top` and, unless it lies on the ground
 * (`onGround`: `wireFeet` has it), at `base`, dashed verticals at its corners; counted, or written
 * to `out`.
 */
function wireInto(
  p: Float64Array,
  a: number,
  b: number,
  base: Heights,
  top: number,
  out: Paths | null,
  record: number,
  at: number[] = cornerIndices(p, a, b),
  onGround = false
): [number, number] {
  let dashes = 0;
  let vertices = 0;
  const add = ([d, v]: [number, number]) => {
    dashes += d;
    vertices += v;
  };
  if (!onGround) add(wireRing(p, a, b, base, out, record));
  add(wireRing(p, a, b, top, out, record));
  for (const k of at) add(dashUp(p, k, heightAt(base, k), top, out, record));
  return [dashes, vertices];
}

/** An outline's base over a slab is lifted to the flat looks. */
const wireBase = (baseM: number) => Math.max(baseM, LOOK_FLAT_Z);

/** The unbuilt outline: dashed rings at base and top, dashed verticals at the corners (xyz). */
export function unbuiltWire(ring: Ring, baseM: number, topM: number): Path3[] {
  const p = pack(ring);
  const n = ring.length;
  return collect(wireInto(p, 0, n, wireBase(baseM), topM, null, 0), (out) =>
    wireInto(p, 0, n, wireBase(baseM), topM, out, 0)
  );
}

/** One ring at each floor's top, from `baseM` (xyz). */
export function floorRings(ring: Ring, baseM: number, floors: number): Path3[] {
  const out: Path3[] = [];
  for (let k = 1; k <= floors; k++) {
    const z = baseM + floorsTopM(k);
    out.push(ring.map(([x, y]): [number, number, number] => [x, y, z]));
  }
  return out;
}

/** A homes tag's text: '+4', '−1' (a true minus, U+2212), thousands grouped. */
export function tagText(homes: number): string {
  const n = Math.abs(homes).toLocaleString('en-US');
  return homes < 0 ? `−${n}` : `+${n}`;
}

const STANDING: ReadonlySet<number> = new Set([LOT_LOOK.stalledFloors, LOT_LOOK.unbuilt]);

/** The last stands worked out for a set of looks: the deck lines and the mesh both read them. */
const standsHeld = new WeakMap<LotLooks, { grid: GroundGrid; stands: Float32Array }>();

/**
 * Two floats a record, baseM and footM, as `standsOf`: the stalled floors and unbuilt outlines of
 * a project's lot that touch are one building; sand and slab are flat (footM NaN). A mark or tag
 * has the base of the building that stalls on its lot in its days, its own project's first, else
 * the ground at its anchor; an outline or tape, which is only ever laid point by point, the ground
 * at its gate point. A stored `groundM` wins.
 */
export function lookStands(l: LotLooks, g: GroundGrid): Float32Array {
  const held = standsHeld.get(l);
  if (held?.grid === g) return held.stands;
  const n = l.kind.length;
  const stands = new Float32Array(2 * n);
  const slots = new Map<string, number>();
  const stalled = new Map<string, number[]>();
  const points: number[] = [];
  const rings: number[] = [];
  for (let i = 0; i < n; i++) {
    const kind = l.kind[i];
    const standing = STANDING.has(kind);
    if (!standing && kind !== LOT_LOOK.cleared && kind !== LOT_LOOK.slab) {
      points.push(i);
      continue;
    }
    rings.push(i);
    if (!standing) continue;
    const lot = stalled.get(l.parcelId[i]);
    if (lot) lot.push(i);
    else stalled.set(l.parcelId[i], [i]);
  }
  const startIndices = new Uint32Array(rings.length + 1);
  rings.forEach(
    (i, k) => (startIndices[k + 1] = startIndices[k] + l.startIndices[i + 1] - l.startIndices[i])
  );
  const positions = new Float64Array(2 * startIndices[rings.length]);
  rings.forEach((i, k) =>
    positions.set(
      l.positions.subarray(2 * l.startIndices[i], 2 * l.startIndices[i + 1]),
      2 * startIndices[k]
    )
  );
  const two = (of: (i: number, end: 0 | 1) => number) =>
    Float32Array.from({ length: 2 * rings.length }, (_, k) => of(rings[k >> 1], (k & 1) as 0 | 1));
  const { groundM } = l;
  const own = standsOf(g, {
    partCount: rings.length,
    startIndices,
    positions,
    partTopM: Float32Array.from(rings, (i) => (STANDING.has(l.kind[i]) ? l.topM[i] : 0)),
    partSlot: Uint32Array.from(rings, (i) => {
      const key = `${l.projectId[i]} ${l.parcelId[i]}`;
      if (!slots.has(key)) slots.set(key, slots.size);
      return slots.get(key)!;
    }),
    partWindow: two((i, end) => (end ? l.to : l.from)[i]),
    partGroundM: groundM && two((i, end) => groundM[2 * i + end])
  });
  rings.forEach((i, k) => stands.set(own.subarray(2 * k, 2 * k + 2), 2 * i));

  const point = new Float64Array(2 * n);
  for (const i of points) {
    const isSign = l.kind[i] === LOT_LOOK.mark || l.kind[i] === LOT_LOOK.tag;
    const building = ((isSign && stalled.get(l.parcelId[i])) || [])
      .filter((b) => l.from[b] < l.to[i] && l.from[i] < l.to[b])
      .sort(
        (a, b) =>
          Number(l.projectId[b] === l.projectId[i]) - Number(l.projectId[a] === l.projectId[i])
      )[0];
    gatePoint(l, i, l.startIndices[i], l.startIndices[i + 1], point);
    const storedM = groundM?.[2 * i] ?? NaN;
    const baseM = Number.isFinite(storedM)
      ? storedM
      : building === undefined
        ? groundAt(g, point[2 * i], point[2 * i + 1])
        : stands[2 * building];
    stands.set([baseM, NaN], 2 * i);
  }
  standsHeld.set(l, { grid: g, stands });
  return stands;
}

/** The records' rings, those that lie on the ground laid LOOK_FLAT_Z over it. */
interface LaidRings {
  positions: Float64Array;
  startIndices: Uint32Array;
  /** Per vertex; one height on a flat map. */
  z: Heights;
}

/** The flat looks deck draws as lines. */
const LAID: ReadonlySet<number> = new Set([LOT_LOOK.before, LOT_LOOK.demolition, LOT_LOOK.slab]);

/** An unbuilt outline over a slab: it starts on the ground, with no floors under it. */
const isWireOnGround = (l: LotLooks, i: number) =>
  l.kind[i] === LOT_LOOK.unbuilt && l.baseM[i] <= LOOK_FLAT_Z;

function layRings(l: LotLooks, g: GroundGrid): LaidRings {
  const startIndices = new Uint32Array(l.kind.length + 1);
  const xyz: number[] = [];
  for (let i = 0; i < l.kind.length; i++) {
    const ring: [number, number][] = [];
    for (let k = l.startIndices[i]; k < l.startIndices[i + 1]; k++)
      ring.push([l.positions[2 * k], l.positions[2 * k + 1]]);
    const laid =
      LAID.has(l.kind[i]) || isWireOnGround(l, i) ? drapePath(g, ring, LOOK_FLAT_Z) : ring;
    for (const [x, y, z = 0] of laid) xyz.push(x, y, z);
    startIndices[i + 1] = xyz.length / 3;
  }
  const vertices = xyz.length / 3;
  const positions = new Float64Array(2 * vertices);
  const z = new Float64Array(vertices);
  for (let v = 0; v < vertices; v++) {
    positions[2 * v] = xyz[3 * v];
    positions[2 * v + 1] = xyz[3 * v + 1];
    z[v] = xyz[3 * v + 2];
  }
  return { positions, startIndices, z };
}

/**
 * Every record's sublayer geometry. Before: an outline; demolition: the tape's base and dashes;
 * cleared: sand; slab: a slab and its edge; mark: a point at its anchor; stalled floors: a solid
 * from baseM to topM, a line at each floor's top and up each corner; unbuilt: `unbuiltWire`'s
 * dashes; tag: its text and stem at its gate point, at topM. A record's gate point is its anchor
 * when it has one (finite, not 0, 0), else its ring's vertex mean. With a ground the flat looks
 * follow it and the rest stands at `lookStands`' bases; with none, all is at height 0.
 */
export function lookGeometry(l: LotLooks, g: GroundGrid | null = null): LookGeometry {
  const n = l.kind.length;
  const stands = g ? lookStands(l, g) : null;
  const {
    positions: p,
    startIndices: si,
    z: flatZ
  }: LaidRings = g
    ? layRings(l, g)
    : { positions: l.positions, startIndices: l.startIndices, z: LOOK_FLAT_Z };
  // Pass 1: count.
  const count = {
    outlines: [0, 0],
    tapeBase: [0, 0],
    dashes: [0, 0],
    sand: [0, 0],
    slabs: [0, 0],
    floors: [0, 0],
    floorLines: [0, 0],
    wire: [0, 0],
    wireFeet: [0, 0]
  };
  /** Record `i`'s unbuilt outline, counted or written: its lower ring apart when on the ground. */
  const addWire = (i: number, wire: Paths | null, feet: Paths | null) => {
    const [a, b] = [si[i], si[i + 1]];
    const standM = stands?.[2 * i] ?? 0;
    const onGround = g !== null && isWireOnGround(l, i);
    const base = onGround ? flatZ : standM + wireBase(l.baseM[i]);
    const top = standM + l.topM[i];
    return {
      wire: wireInto(p, a, b, base, top, wire, i, cornersOf[i], onGround),
      feet: onGround ? wireRing(p, a, b, flatZ, feet, i) : ([0, 0] as [number, number])
    };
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
        cornersOf[i] = cornerIndices(p, a, b);
        const { wire, feet } = addWire(i, null, null);
        sum(count.wire, wire);
        sum(count.wireFeet, feet);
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
  const wireFeet = new Paths(count.wireFeet[0], count.wireFeet[1]);
  const tagPositions = new Float64Array(3 * tags);
  const tagRecord = new Uint32Array(tags);
  const texts: string[] = [];
  const stemOf = new Float32Array(tags).fill(TAG_STEM);
  let f = 0;
  let t = 0;
  const window = new Float32Array(2 * n);
  const gate = new Float32Array(4 * n);
  const point = new Float64Array(2 * n);
  const gateGroundM = new Float32Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const a = si[i];
    const b = si[i + 1];
    const standM = stands?.[2 * i] ?? 0;
    const kind = l.kind[i] as LotLookKind;
    window[2 * i] = l.from[i];
    window[2 * i + 1] = l.to[i];
    gatePoint(l, i, l.startIndices[i], l.startIndices[i + 1], point);
    if (g) gateGroundM[i] = groundAt(g, point[2 * i], point[2 * i + 1]);
    gate[4 * i] = point[2 * i];
    gate[4 * i + 1] = point[2 * i + 1];
    const [min, max] = lookZoomRange(kind, l.markOf[i]);
    gate[4 * i + 2] = Math.max(-ZOOM_UNBOUNDED, Math.min(ZOOM_UNBOUNDED, min));
    gate[4 * i + 3] = Math.max(-ZOOM_UNBOUNDED, Math.min(ZOOM_UNBOUNDED, max));
    switch (kind) {
      case LOT_LOOK.before:
        outlines.ring(p, a, b, i, flatZ);
        break;
      case LOT_LOOK.demolition:
        tapeBase.ring(p, a, b, i, flatZ);
        dashRing(p, a, b, dashes, i, TAPE_DASH_M, TAPE_DASH_M, flatZ);
        break;
      case LOT_LOOK.cleared:
        sand.ring(p, a, b, i, standM + LOOK_FLAT_Z);
        break;
      case LOT_LOOK.slab:
        slabs.ring(p, a, b, i, flatZ);
        break;
      case LOT_LOOK.mark:
        markPositions[3 * k] = l.anchor[2 * i];
        markPositions[3 * k + 1] = l.anchor[2 * i + 1];
        markPositions[3 * k + 2] = standM + LOOK_FLAT_Z;
        markRecord[k] = i;
        markOf[k++] = l.markOf[i];
        break;
      case LOT_LOOK.stalledFloors: {
        const base = standM + l.baseM[i];
        const top = standM + l.topM[i];
        floors.ring(p, a, b, i, base);
        floorHeight[f++] = l.topM[i] - l.baseM[i];
        for (let n = 1; n <= l.floors[i]; n++) floorLines.ring(p, a, b, i, base + floorsTopM(n));
        for (const c of cornersOf[i]) {
          floorLines.vertex(p[2 * c], p[2 * c + 1], base);
          floorLines.vertex(p[2 * c], p[2 * c + 1], top);
          floorLines.end(i);
        }
        break;
      }
      case LOT_LOOK.unbuilt:
        addWire(i, wire, wireFeet);
        break;
      case LOT_LOOK.tag:
        tagPositions[3 * t] = point[2 * i];
        tagPositions[3 * t + 1] = point[2 * i + 1];
        tagPositions[3 * t + 2] = standM + l.topM[i];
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
    gateGroundM,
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
    wireFeet: wireFeet.done(),
    tags: { length: tags, positions: tagPositions, record: tagRecord, text: texts },
    tagStems: { length: tags, positions: tagPositions, record: tagRecord, markOf: stemOf }
  };
}

/**
 * Writes record `i`'s gate point into `point[2 i]`, `point[2 i + 1]`: its anchor when it has one
 * (finite, not 0, 0), else its ring's vertex mean.
 */
export function gatePoint(l: LotLooks, i: number, a: number, b: number, point: Float64Array): void {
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
