// Sim cells and lot looks → one mesh each, in the cell's own int16 frame. Vertex layout
// (SIM_STRIDE 20 bytes): int16 x, y at 0 (frame steps, y south); uint16 z (dm) at 4; uint16
// slot at 6 (a cell's slot; a look's part-local record); int8×3 normal at 8; uint8 gradient at
// 11; uint16 revision index at 12; uint8 at 14 (typology · 8 + appearance code; a look's kind);
// uint8 tall ground at 15; zero at 16–19.
import { LOT_LOOK } from '../types';
import { LOOK_FLAT_Z } from '../timelapse/lot-looks';
import { TALL_GROUND } from '../timelapse/encode';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { extrudePolygon, flatPolygon, type VertexSink } from './build';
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
    return this.n++;
  }

  vertices(): ArrayBuffer {
    return this.buf.slice(0, this.n * SIM_STRIDE);
  }

  indices(): Uint16Array | Uint32Array {
    return this.n < 65_536 ? new Uint16Array(this.idx) : new Uint32Array(this.idx);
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

export function meshSimCell(c: SimCellInput): SimCellMesh {
  let top = 1;
  for (const t of c.partTopM) top = Math.max(top, t);
  const frame = frameOf(c.positions, top);
  const w = new SimWriter();
  for (let k = 0; k < c.partTopM.length; k++) {
    const t = c.partTypology[k];
    w.slot = c.partSlot[k];
    w.revision = c.partRevision[k];
    w.tag = t * 8 + c.partAppearance[k];
    w.tall = TALL_GROUND.has(t) ? 1 : 0;
    const topM = c.partTopM[k] > 0 ? c.partTopM[k] : 1;
    extrudePolygon(
      w,
      ringIn(frame, c.positions, c.startIndices[k], c.startIndices[k + 1]),
      0,
      topM,
      0
    );
  }
  return {
    key: c.key,
    seq: c.seq,
    frame,
    vertices: w.vertices(),
    indices: w.indices(),
    triangles: w.idx.length / 3
  };
}

const squareOf = (lng: number, lat: number): string =>
  `${Math.floor(((lng - CELL_ORIGIN[0]) * M_PER_DEG_LNG) / SIM_CELL_M)}_${Math.floor(
    ((lat - CELL_ORIGIN[1]) * M_PER_DEG_LAT) / SIM_CELL_M
  )}`;

export function meshLooks(l: LooksInput): LooksMesh {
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
      const w = new SimWriter();
      const records = new Uint32Array(chunk.length);
      chunk.forEach((r, local) => {
        records[local] = l.record[r];
        w.slot = local;
        w.tag = l.kind[r];
        const rings = ringIn(frame, l.positions, l.startIndices[r], l.startIndices[r + 1]);
        if (l.kind[r] === LOT_LOOK.stalledFloors)
          extrudePolygon(w, rings, l.baseM[r], l.topM[r], 0);
        else flatPolygon(w, rings, LOOK_FLAT_Z, 0);
      });
      parts.push({ frame, vertices: w.vertices(), indices: w.indices(), records });
    }
  }
  return { seq: l.seq, parts };
}
