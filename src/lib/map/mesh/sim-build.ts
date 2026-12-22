// Sim cells and lot looks → one mesh each, in the cell's own int16 frame. Vertex layout
// (SIM_STRIDE 20 bytes): int16 x, y at 0 (frame steps, y south); uint16 z (dm) at 4; uint16
// slot at 6 (a cell's slot; a look's part-local record); int8×3 normal at 8; uint8 gradient at
// 11; uint16 revision index at 12; uint8 at 14 (typology · 8 + appearance code; a look's kind);
// uint8 tall ground at 15; int16 base (dm) at 16, the level z counts from; uint16 sink (dm) at 18,
// how far under its base a foot (z 0) is drawn. Base and sink are zero with no ground.
import { LOT_LOOK } from '../types';
import { LOOK_FLAT_Z } from '../timelapse/lot-looks';
import { TALL_GROUND } from '../timelapse/encode';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { drapeSheet, splitEdge } from '../ground/drape';
import { extrudePolygon, flatPolygon, wallLight, type VertexSink } from './build';
import { frameOf, toFrame, type CellFrame } from './sim-frame';
import {
  SIM_STRIDE,
  type LooksInput,
  type LooksMesh,
  type LooksPart,
  type SimCellInput,
  type SimCellMesh
} from './types';

/** The looks' square, metres: the history feed's CELL_M (kept equal by a test). */
export const SIM_CELL_M = 3000;
/** The feed's south-west origin; only the squares' edges depend on it. */
const CELL_ORIGIN: [number, number] = [-122.51, 37.708];
/** The most records a looks part holds: its vertices address them by a uint16. */
const MAX_RECORDS_PER_PART = 65_535;

type Point = { x: number; y: number };

/** Growable 20-byte vertex buffer; the per-part attributes are set before each polygon. */
class SimWriter implements VertexSink {
  buf = new ArrayBuffer(1024 * SIM_STRIDE);
  dv = new DataView(this.buf);
  n = 0;
  idx: number[] = [];
  slot = 0;
  revision = 0;
  tag = 0;
  tall = 0;
  baseM = 0;
  sinkM = 0;

  v(x: number, y: number, zM: number, nx: number, ny: number, nz: number, _lot: number, g: number) {
    if ((this.n + 1) * SIM_STRIDE > this.buf.byteLength) {
      const next = new ArrayBuffer(this.buf.byteLength * 2);
      new Uint8Array(next).set(new Uint8Array(this.buf));
      this.buf = next;
      this.dv = new DataView(next);
    }
    const o = this.n * SIM_STRIDE;
    const dv = this.dv;
    dv.setInt16(o, Math.round(x), true);
    dv.setInt16(o + 2, Math.round(y), true);
    dv.setUint16(o + 4, Math.max(0, Math.min(65535, Math.round(zM * 10))), true);
    dv.setUint16(o + 6, this.slot, true);
    dv.setInt8(o + 8, Math.round(nx * 127));
    dv.setInt8(o + 9, Math.round(ny * 127));
    dv.setInt8(o + 10, Math.round(nz * 127));
    dv.setUint8(o + 11, Math.round(Math.max(0, Math.min(1, g)) * 255));
    dv.setUint16(o + 12, this.revision, true);
    dv.setUint8(o + 14, this.tag);
    dv.setUint8(o + 15, this.tall);
    dv.setInt16(o + 16, Math.round(this.baseM * 10), true);
    dv.setUint16(o + 18, zM === 0 ? Math.round(this.sinkM * 10) : 0, true);
    return this.n++;
  }

  vertices(): ArrayBuffer {
    return this.buf.slice(0, this.n * SIM_STRIDE);
  }

  indices(first: number[] = []): Uint16Array | Uint32Array {
    const all = first.length ? first.concat(this.idx) : this.idx;
    return this.n < 65_536 ? new Uint16Array(all) : new Uint32Array(all);
  }
}

/** One ring's vertices (lng/lat from `from` to `to`) in the frame, as a one-ring polygon. */
function ringIn(f: CellFrame, pos: Float64Array, from: number, to: number): Point[][] {
  const ring: Point[] = [];
  for (let i = from; i < to; i++) {
    const [x, y] = toFrame(f, pos[2 * i], pos[2 * i + 1]);
    ring.push({ x, y });
  }
  return [ring];
}

/** Twice a lng/lat ring's area: above 0 counter-clockwise. */
function signedArea(ring: [number, number][]): number {
  return ring.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = ring[(i + 1) % ring.length];
    return sum + (x - ring[0][0]) * (nextY - ring[0][1]) - (nextX - ring[0][0]) * (y - ring[0][1]);
  }, 0);
}

/**
 * A flat ring's top, `zM` over the ground at every point and lit as level; its triangles go to
 * `tops`. Returns the lowest and highest ground it lies on.
 */
function layTop(
  w: SimWriter,
  tops: number[],
  frame: CellFrame,
  grid: GroundGrid,
  ring: [number, number][],
  zM: number
): [lowM: number, highM: number] {
  const { positions, indices } = drapeSheet(grid, [ring], 0);
  const first = w.n;
  let lowM = Infinity;
  let highM = -Infinity;
  w.sinkM = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y] = toFrame(frame, positions[i], positions[i + 1]);
    w.baseM = positions[i + 2];
    lowM = Math.min(lowM, w.baseM);
    highM = Math.max(highM, w.baseM);
    w.v(x, y, zM, 0, 0, 1, 0, 1);
  }
  // counter-clockwise in lng/lat, and the frame's y runs south
  for (let i = 0; i < indices.length; i += 3)
    tops.push(first + indices[i], first + indices[i + 2], first + indices[i + 1]);
  return [lowM, highM];
}

/** The lng/lat pairs from `from` to `to`. */
const pairsOf = (pos: Float64Array, from: number, to: number) =>
  Array.from({ length: to - from }, (_, i): [number, number] => [
    pos[2 * (from + i)],
    pos[2 * (from + i) + 1]
  ]);

/**
 * A flat part's ring (`from` to `to`): its box, bent over the ground. Every vertex is on its own
 * base; the top is lit as level, and the sides run down to the ground along the top's own points.
 * The triangles go to `sheet`. Returns the lowest and highest ground it lies on.
 */
function laySheet(
  w: SimWriter,
  sheet: { sides: number[]; tops: number[] },
  frame: CellFrame,
  grid: GroundGrid,
  pos: Float64Array,
  [from, to]: [number, number],
  topM: number
): [lowM: number, highM: number] {
  const ring = pairsOf(pos, from, to);
  const s = Math.sign(signedArea(ring)) || 1;
  w.sinkM = 0;
  const gTop = wallLight(topM);
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]];
    const corners = [a, ...splitEdge(grid, a, b), b];
    const [ax, ay] = toFrame(frame, ...a);
    const [bx, by] = toFrame(frame, ...b);
    const len = Math.hypot(bx - ax, by - ay);
    if (len === 0) continue;
    // `signedArea` is in lng/lat, whose y runs the other way
    const nx = (-s * (by - ay)) / len;
    const ny = (s * (bx - ax)) / len;
    const foot = corners.map(([lng, lat]) => {
      const [x, y] = toFrame(frame, lng, lat);
      w.baseM = groundAt(grid, lng, lat);
      w.v(x, y, 0, nx, ny, 0, 0, 0);
      return w.v(x, y, topM, nx, ny, 0, 0, gTop) - 1;
    });
    for (let k = 1; k < foot.length; k++) {
      const [p, q] = s > 0 ? [foot[k], foot[k - 1]] : [foot[k - 1], foot[k]];
      sheet.sides.push(p, q, q + 1, p, q + 1, p + 1);
    }
  }
  return layTop(w, sheet.tops, frame, grid, ring, topM);
}

/** `ground`: the grid flat parts are laid on; with none they are boxes. */
export function meshSimCell(c: SimCellInput, ground: GroundGrid | null = null): SimCellMesh {
  const frame = frameOf(c.positions, 1);
  if (c.partStand?.length) {
    frame.lowM = Infinity;
    frame.topM = -Infinity;
  }
  const w = new SimWriter();
  const sheet = { sides: [] as number[], tops: [] as number[] };
  for (let k = 0; k < c.partTopM.length; k++) {
    const t = c.partTypology[k];
    w.slot = c.partSlot[k];
    w.revision = c.partRevision[k];
    w.tag = t * 8 + c.partAppearance[k];
    w.tall = TALL_GROUND.has(t) ? 1 : 0;
    const topM = c.partTopM[k] > 0 ? c.partTopM[k] : 1;
    const standM = c.partStand?.[2 * k] ?? 0;
    const footM = c.partStand?.[2 * k + 1] ?? 0;
    const flat = Number.isNaN(footM);
    if (flat && ground) {
      const span: [number, number] = [c.startIndices[k], c.startIndices[k + 1]];
      const [lowM, highM] = laySheet(w, sheet, frame, ground, c.positions, span, topM);
      frame.lowM = Math.min(frame.lowM, lowM);
      frame.topM = Math.max(frame.topM, highM + topM);
      continue;
    }
    w.baseM = standM;
    w.sinkM = flat ? 0 : standM - footM;
    frame.lowM = Math.min(frame.lowM, standM - w.sinkM);
    frame.topM = Math.max(frame.topM, standM + topM);
    extrudePolygon(
      w,
      ringIn(frame, c.positions, c.startIndices[k], c.startIndices[k + 1]),
      0,
      topM,
      0
    );
  }
  // Sheets leave no depth, so their own order counts: a top is drawn over the sides beyond it.
  const sheets = sheet.sides.concat(sheet.tops);
  const indices = w.indices(sheets);
  return {
    key: c.key,
    seq: c.seq,
    frame,
    vertices: w.vertices(),
    indices,
    sheetIndices: sheets.length,
    triangles: indices.length / 3
  };
}

const squareOf = (lng: number, lat: number): string =>
  `${Math.floor(((lng - CELL_ORIGIN[0]) * M_PER_DEG_LNG) / SIM_CELL_M)}_${Math.floor(
    ((lat - CELL_ORIGIN[1]) * M_PER_DEG_LAT) / SIM_CELL_M
  )}`;

/** `ground`: the grid sand and slabs are laid on; with none they are level. */
export function meshLooks(l: LooksInput, ground: GroundGrid | null = null): LooksMesh {
  const groups = new Map<string, number[]>();
  for (let r = 0; r < l.kind.length; r++) {
    const k = l.kind[r];
    if (k !== LOT_LOOK.cleared && k !== LOT_LOOK.slab && k !== LOT_LOOK.stalledFloors) continue;
    const v = l.startIndices[r];
    if (l.startIndices[r + 1] - v < 3) continue;
    const sq = squareOf(l.positions[2 * v], l.positions[2 * v + 1]);
    const list = groups.get(sq);
    if (list) list.push(r);
    else groups.set(sq, [r]);
  }
  const parts: LooksPart[] = [];
  for (const rs of groups.values()) {
    for (let s = 0; s < rs.length; s += MAX_RECORDS_PER_PART) {
      const chunk = rs.slice(s, s + MAX_RECORDS_PER_PART);
      let n = 0;
      for (const r of chunk) n += l.startIndices[r + 1] - l.startIndices[r];
      const pos = new Float64Array(2 * n);
      let o = 0;
      let top = 1;
      for (const r of chunk) {
        const a = l.startIndices[r];
        const b = l.startIndices[r + 1];
        pos.set(l.positions.subarray(2 * a, 2 * b), o);
        o += 2 * (b - a);
        if (l.kind[r] === LOT_LOOK.stalledFloors) top = Math.max(top, l.topM[r]);
      }
      const frame = frameOf(pos, top);
      if (l.stand) {
        frame.lowM = Infinity;
        frame.topM = -Infinity;
      }
      const w = new SimWriter();
      const sheets: number[] = [];
      const records = new Uint32Array(chunk.length);
      chunk.forEach((r, local) => {
        records[local] = l.record[r];
        w.slot = local;
        w.tag = l.kind[r];
        const [from, to] = [l.startIndices[r], l.startIndices[r + 1]];
        const stalled = l.kind[r] === LOT_LOOK.stalledFloors;
        const standM = l.stand?.[2 * r] ?? 0;
        const reach = (lowM: number, highM: number) => {
          if (!l.stand) return;
          frame.lowM = Math.min(frame.lowM, lowM);
          frame.topM = Math.max(frame.topM, highM);
        };
        if (!stalled && l.stand && ground) {
          const ring = pairsOf(l.positions, from, to);
          const [lowM, highM] = layTop(w, sheets, frame, ground, ring, LOOK_FLAT_Z);
          reach(lowM, highM + LOOK_FLAT_Z);
          return;
        }
        const rings = ringIn(frame, l.positions, from, to);
        w.baseM = standM;
        w.sinkM = stalled && l.stand ? standM - l.stand[2 * r + 1] : 0;
        if (stalled) {
          extrudePolygon(w, rings, l.baseM[r], l.topM[r], 0);
          reach(standM - w.sinkM, standM + l.topM[r]);
          return;
        }
        const first = w.idx.length;
        flatPolygon(w, rings, LOOK_FLAT_Z, 0);
        reach(standM, standM + LOOK_FLAT_Z);
        if (l.stand) sheets.push(...w.idx.splice(first));
      });
      parts.push({
        frame,
        vertices: w.vertices(),
        indices: w.indices(sheets),
        sheetIndices: sheets.length,
        records
      });
    }
  }
  return { seq: l.seq, parts };
}
