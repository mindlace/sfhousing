// Vector tile → mesh parts: the existing buildings as flat-shaded boxes, the geometry
// fill-extrusion drew (walls between baseM and heightM, an earcut roof), in tile units.
import { VectorTile, classifyRings } from '@mapbox/vector-tile';
import earcut from 'earcut';
import Pbf from 'pbf';
import type { GroundGrid } from '$lib/data/ground-codec';
import { buildingGround, standVertices, type TileGround } from './ground-bits';
import {
  DEFAULT_HEIGHT_M,
  MAX_LOTS_PER_PART,
  STRIDE,
  type MeshFeature,
  type MeshPart,
  type TileLot,
  type TileMeshData,
  type TileRef
} from './types';

const LAYER = 'buildings';

type Point = { x: number; y: number };

/** Where extrusion writes: the tile's 12-byte vertices or the sim's 20-byte ones. */
export interface VertexSink {
  /** Appends a vertex; returns its index. Normal in −1…1 (x east, y south, z up), gradient 0…1. */
  v(
    x: number,
    y: number,
    zM: number,
    nx: number,
    ny: number,
    nz: number,
    lot: number,
    g: number
  ): number;
  idx: number[];
  readonly n: number;
}

/**
 * Growable vertex buffer in the 12-byte tile vertex layout. The tile shader derives each face's
 * normal from its corners, so the normal given is not stored; bytes 8 to 10 are left zero for the
 * ground bits.
 */
class Writer implements VertexSink {
  buf = new ArrayBuffer(1024 * STRIDE);
  dv = new DataView(this.buf);
  n = 0;
  idx: number[] = [];

  /** Appends a vertex; gradient factor clamped to 0…1. */
  v(
    x: number,
    y: number,
    zM: number,
    _nx: number,
    _ny: number,
    _nz: number,
    lot: number,
    g: number
  ) {
    if ((this.n + 1) * STRIDE > this.buf.byteLength) {
      const next = new ArrayBuffer(this.buf.byteLength * 2);
      new Uint8Array(next).set(new Uint8Array(this.buf));
      this.buf = next;
      this.dv = new DataView(next);
    }
    const o = this.n * STRIDE;
    const dv = this.dv;
    dv.setInt16(o, Math.round(x), true);
    dv.setInt16(o + 2, Math.round(y), true);
    dv.setUint16(o + 4, Math.max(0, Math.min(65535, Math.round(zM * 10))), true);
    dv.setUint16(o + 6, lot, true);
    dv.setUint8(o + 11, Math.round(Math.max(0, Math.min(1, g)) * 255));
    return this.n++;
  }

  part(lots: TileLot[]): MeshPart {
    const indices = this.n < 65_536 ? new Uint16Array(this.idx) : new Uint32Array(this.idx);
    return { vertices: this.buf.slice(0, this.n * STRIDE), indices, lots };
  }
}

function signedArea(r: Point[]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j].x * r[i].y - r[i].x * r[j].y;
  return a / 2;
}

const isClosed = (r: Point[]) =>
  r.length > 1 && r[0].x === r[r.length - 1].x && r[0].y === r[r.length - 1].y;

/** The light at the top of a wall `topM` high standing on the ground: 1 at 150 m. */
export const wallLight = (topM: number): number => Math.sqrt(topM / 150);

/**
 * Extrudes one polygon (outer ring, then holes wound the other way) between baseM and topM.
 * Every face has its own vertices; each triangle is wound so cross(b − a, c − a), in the
 * (x, y-south, z) frame, points along its face normal.
 */
export function extrudePolygon(
  w: VertexSink,
  rings: Point[][],
  baseM: number,
  topM: number,
  lot: number
) {
  if (rings.length === 0 || rings[0].length < 3) return;
  // Outward from the solid, for the outer ring and its holes alike: holes run opposite to
  // the outer ring, so one orientation sign serves every ring of the polygon.
  const s = Math.sign(signedArea(rings[0])) || 1;
  const base = Math.max(0, baseM);
  const scale = wallLight(topM);
  const gBase = base * scale;
  const gTop = (1 + base) * scale;
  for (const ring of rings) {
    const m = isClosed(ring) ? ring.length - 1 : ring.length;
    if (m < 3) continue;
    for (let i = 0; i < m; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % m];
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const len = Math.hypot(dx, dy);
      if (len === 0) continue;
      const nx = (s * dy) / len;
      const ny = (-s * dx) / len;
      const a = w.v(p.x, p.y, baseM, nx, ny, 0, lot, gBase);
      const b = w.v(q.x, q.y, baseM, nx, ny, 0, lot, gBase);
      const c = w.v(q.x, q.y, topM, nx, ny, 0, lot, gTop);
      const d = w.v(p.x, p.y, topM, nx, ny, 0, lot, gTop);
      // cross(q − p, up) · n = s · len: positive when the ring runs with s.
      if (s > 0) w.idx.push(a, b, c, a, c, d);
      else w.idx.push(a, c, b, a, d, c);
    }
  }
  roofPolygon(w, rings, topM, lot);
}

/** A roof-only polygon at zM (the flat looks). */
export function flatPolygon(w: VertexSink, rings: Point[][], zM: number, lot: number) {
  if (rings.length === 0 || rings[0].length < 3) return;
  roofPolygon(w, rings, zM, lot);
}

/** The earcut roof of a polygon at topM, facing up. */
function roofPolygon(w: VertexSink, rings: Point[][], topM: number, lot: number) {
  const flat: number[] = [];
  const holes: number[] = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (r > 0) holes.push(flat.length / 2);
    const m = isClosed(ring) ? ring.length - 1 : ring.length;
    for (let i = 0; i < m; i++) flat.push(ring[i].x, ring[i].y);
  }
  const tri = earcut(flat, holes.length ? holes : null, 2);
  if (tri.length === 0) return;
  const first = w.n;
  for (let i = 0; i < flat.length; i += 2) w.v(flat[i], flat[i + 1], topM, 0, 0, 1, lot, 1);
  for (let i = 0; i < tri.length; i += 3) {
    const [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]];
    const ax = flat[2 * a];
    const ay = flat[2 * a + 1];
    const cz =
      (flat[2 * b] - ax) * (flat[2 * c + 1] - ay) - (flat[2 * b + 1] - ay) * (flat[2 * c] - ax);
    if (cz > 0) w.idx.push(first + a, first + b, first + c);
    else w.idx.push(first + a, first + c, first + b);
  }
}

const finite = (v: unknown): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** The buildings layer's polygon features, with their lot keys, boxes and bboxes. */
export function decodeFeatures(
  data: Uint8Array,
  { z, x, y }: TileRef
): { extent: number; features: MeshFeature[] } {
  const layer = new VectorTile(new Pbf(data)).layers[LAYER];
  if (!layer) return { extent: 4096, features: [] };
  const features: MeshFeature[] = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    if (f.type !== 3) continue;
    const props = f.properties;
    const parcelId =
      props.parcelId === undefined || props.parcelId === '' ? null : String(props.parcelId);
    const polygons = classifyRings(f.loadGeometry()).map((poly) =>
      poly.map((ring) => ring.map((p) => ({ x: p.x, y: p.y })))
    );
    const bbox: MeshFeature['bbox'] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const poly of polygons) {
      for (const p of poly[0] ?? []) {
        bbox[0] = Math.min(bbox[0], p.x);
        bbox[1] = Math.min(bbox[1], p.y);
        bbox[2] = Math.max(bbox[2], p.x);
        bbox[3] = Math.max(bbox[3], p.y);
      }
    }
    if (!(bbox[0] <= bbox[2])) continue;
    features.push({
      key: parcelId ?? `~${z}/${x}/${y}/${i}`,
      parcelId,
      heightM: finite(props.heightM) ?? DEFAULT_HEIGHT_M,
      baseM: finite(props.baseM) ?? 0,
      hs: finite(props.hs),
      groundM: finite(props.groundM),
      groundMinM: finite(props.groundMinM),
      polygons,
      bbox
    });
  }
  return { extent: layer.extent, features };
}

/**
 * Meshes features into parts of at most maxLotsPerPart lots. Features are grouped by lot
 * first (lots in first-seen order), so a lot never spans two parts; each vertex carries its
 * lot's part-local index. With `ground`, each feature stands on its own ground.
 */
export function meshFeatures(
  features: MeshFeature[],
  maxLotsPerPart: number = MAX_LOTS_PER_PART,
  ground: TileGround | null = null
): MeshPart[] {
  const byLot = new Map<string, MeshFeature[]>();
  for (const f of features) {
    const list = byLot.get(f.key);
    if (list) list.push(f);
    else byLot.set(f.key, [f]);
  }
  const groups = [...byLot.values()];
  const parts: MeshPart[] = [];
  for (let start = 0; start < groups.length; start += maxLotsPerPart) {
    const w = new Writer();
    const lots: TileLot[] = [];
    for (const group of groups.slice(start, start + maxLotsPerPart)) {
      const lot = lots.length;
      let cx = 0;
      let cy = 0;
      for (const f of group) {
        cx += (f.bbox[0] + f.bbox[2]) / 2;
        cy += (f.bbox[1] + f.bbox[3]) / 2;
        const first = w.n;
        for (const poly of f.polygons) extrudePolygon(w, poly, f.baseM, f.heightM, lot);
        if (ground) {
          const under = buildingGround(ground, f, () => f.polygons.flat());
          standVertices(w.dv, first, w.n, under, ground);
        }
      }
      lots.push({
        key: group[0].key,
        parcelId: group[0].parcelId,
        cx: cx / group.length,
        cy: cy / group.length,
        heightM: Math.max(...group.map((f) => f.heightM)),
        hs: group.find((f) => f.hs !== null)?.hs ?? null,
        boxes: group.map((f): [number, number] => [f.heightM, f.baseM])
      });
    }
    parts.push(w.part(lots));
  }
  return parts;
}

/**
 * Decodes and meshes one buildings tile, on the ground if there is one. A feature whose parcel id is
 * in `leaveOut` is not meshed; one with no parcel id always is, as nothing else draws it.
 */
export function meshTile(
  data: Uint8Array,
  ref: TileRef,
  grid: GroundGrid | null = null,
  leaveOut?: ReadonlySet<string>
): TileMeshData {
  const { extent, features } = decodeFeatures(data, ref);
  const drawn = features.filter((f) => f.parcelId === null || !leaveOut?.has(f.parcelId));
  const parts = meshFeatures(drawn, undefined, grid && { grid, tile: ref, extent });
  const triangles = parts.reduce((n, p) => n + p.indices.length / 3, 0);
  return { z: ref.z, x: ref.x, y: ref.y, extent, parts, triangles };
}
