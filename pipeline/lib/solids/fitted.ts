// An accepted roof fit (a fits.parquet row of the building-roof-fits artifact) as a piece's mesh on
// the z15 grid: its corners rounded to whole steps and decimetres, a vertex per triangle corner,
// wound outward in the tile frame (x east, y south, z up).
import {
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../../src/lib/data/mesh-grid';
import { wallGradient, type SolidMesh } from '../../../src/lib/solids/piece';

/** One fitted row of fits.parquet, its blobs decoded. */
export interface FitRow {
  bid: string;
  /** lng, lat a vertex. */
  lngLat: Float64Array;
  /** Metres over the boxes' ground, a vertex. */
  zM: Float32Array;
  /** Triangles wound outward in (x east, y north, z up). */
  indices: Uint32Array;
  /** A triangle: 0 wall, 1 roof, 2 ground. */
  surfaces: Uint8Array;
}

/**
 * A fit on the grid before rounding: vertices in grid steps from (x0, y0), y south, decimetres.
 * Its `indices` keep the fit's winding, outward in (x, y north, z), not in its vertices' y-south
 * frame: `snapFit` swaps each triangle's last two corners for the tile, so a mesh wound outward in
 * y south put here comes out inside out.
 */
export interface LocalFit {
  x0: number;
  y0: number;
  x: Float64Array;
  y: Float64Array;
  zDm: Float64Array;
  indices: Uint32Array;
  surfaces: Uint8Array;
}

const WALL = 0;
const TILE_Z = 15;
const MAX_DM = 65535;
const FULL_GRADIENT = 255;

/**
 * A blob's bytes copied into a buffer of their own (a typed array needs its element alignment).
 * Not `bytes.slice()`: the reader hands over Buffers viewing a shared chunk, and a Buffer's slice
 * is another view of that chunk.
 */
function own(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** A fitted row's blobs, copied out of the reader's bytes. */
export function fitRowFromBlobs(
  bid: string,
  blobs: { lngLat: Uint8Array; zM: Uint8Array; indices: Uint8Array; surfaces: Uint8Array }
): FitRow {
  return {
    bid,
    lngLat: new Float64Array(own(blobs.lngLat)),
    zM: new Float32Array(own(blobs.zM)),
    indices: new Uint32Array(own(blobs.indices)),
    surfaces: new Uint8Array(own(blobs.surfaces))
  };
}

/** The fit on the grid in a frame at its least corner (floored), heights in decimetres. */
export function localFit(row: FitRow): LocalFit {
  const n = row.zM.length;
  const gx = new Float64Array(n);
  const gy = new Float64Array(n);
  let [x0, y0] = [Infinity, Infinity];
  for (let v = 0; v < n; v++) {
    [gx[v], gy[v]] = lngLatToGrid(row.lngLat[2 * v], row.lngLat[2 * v + 1]);
    x0 = Math.min(x0, gx[v]);
    y0 = Math.min(y0, gy[v]);
  }
  x0 = n === 0 ? 0 : Math.floor(x0);
  y0 = n === 0 ? 0 : Math.floor(y0);
  const zDm = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    gx[v] -= x0;
    gy[v] -= y0;
    zDm[v] = row.zM[v] * 10;
  }
  return { x0, y0, x: gx, y: gy, zDm, indices: row.indices, surfaces: row.surfaces };
}

/** Union-find over triangle numbers. */
function groupsOf(count: number, joins: [number, number][]): Int32Array {
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (const [a, b] of joins) {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  for (let i = 0; i < count; i++) parent[i] = find(i);
  return parent;
}

/**
 * The fit as a piece's mesh: corners rounded to whole grid steps and decimetres, a triangle left
 * with a repeated corner dropped, a vertex per triangle corner carrying the triangle's normal from
 * its rounded corners (in metres, ×127). A triangle whose rounded corners are distinct but on one
 * line is kept, so its neighbours' edges stay paired (dropping it would open a T-junction); it
 * draws nothing, and its normal is its unrounded corners' (0, 0, 0 if those are on a line too).
 * A needle the rounding folds over (its rounded normal against its unrounded one) keeps its rounded
 * corners and takes its unrounded normal too, so it is lit as the face it belongs to.
 * Turning y south mirrors the fit, so each triangle's last two corners swap to keep
 * cross(b − a, c − a) outward. A wall is graded by `wallGradient` over its face, the walls it meets
 * edge to edge (a building's wall band from its lowest corner to its highest): graded plane by
 * plane, two walls meeting at a corner would put two shades on that corner. Roofs and floors are
 * 255.
 */
export function snapFit(f: LocalFit): SolidMesh {
  const n = f.zDm.length;
  const px = new Int32Array(n);
  const py = new Int32Array(n);
  const pz = new Int32Array(n);
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let v = 0; v < n; v++) {
    px[v] = f.x0 + Math.round(f.x[v]);
    py[v] = f.y0 + Math.round(f.y[v]);
    pz[v] = Math.max(0, Math.min(MAX_DM, Math.round(f.zDm[v])));
    minX = Math.min(minX, px[v]);
    maxX = Math.max(maxX, px[v]);
    minY = Math.min(minY, py[v]);
    maxY = Math.max(maxY, py[v]);
  }
  const unit =
    n === 0
      ? 1
      : tileUnitMetres(
          TILE_Z,
          gridTileOf((minX + maxX) / 2, (minY + maxY) / 2, TILE_Z)[1],
          GRID_EXTENT
        );

  // the cross of (a, b, c) in metres: steps by the step's metres, decimetres by a tenth
  const metresCross = (x: ArrayLike<number>, y: ArrayLike<number>, z: ArrayLike<number>) => {
    return (a: number, b: number, c: number): number[] => {
      const [ux, uy, uz] = [(x[b] - x[a]) * unit, (y[b] - y[a]) * unit, (z[b] - z[a]) / 10];
      const [wx, wy, wz] = [(x[c] - x[a]) * unit, (y[c] - y[a]) * unit, (z[c] - z[a]) / 10];
      return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    };
  };
  const roundedCross = metresCross(px, py, pz);
  const unroundedCross = metresCross(f.x, f.y, f.zDm);
  const same = (p: number, q: number): boolean =>
    px[p] === px[q] && py[p] === py[q] && pz[p] === pz[q];

  // the kept triangles, each as (a, c, b): wound outward with y south
  const kept: number[] = [];
  const normals: number[] = [];
  for (let t = 0; t < f.indices.length; t += 3) {
    const [a, b, c] = [f.indices[t], f.indices[t + 2], f.indices[t + 1]];
    if (same(a, b) || same(b, c) || same(a, c)) continue;
    // a sliver whose rounded corners fall on one line, or a needle the rounding folds over (its
    // rounded normal against its unrounded one), takes its unrounded corners' normal
    let cross = roundedCross(a, b, c);
    const unrounded = unroundedCross(a, b, c);
    const dot = cross[0] * unrounded[0] + cross[1] * unrounded[1] + cross[2] * unrounded[2];
    if (cross.every((x) => x === 0) || dot < 0) cross = unrounded;
    const length = Math.hypot(cross[0], cross[1], cross[2]);
    kept.push(t);
    normals.push(...cross.map((x) => (length === 0 ? 0 : Math.round((x / length) * 127)) + 0));
  }

  // walls joined edge to edge into faces, each graded over its own lowest and highest corner
  const keyOf = (v: number): string => `${px[v]},${py[v]},${pz[v]}`;
  const edgeOwner = new Map<string, number>();
  const joins: [number, number][] = [];
  kept.forEach((t, k) => {
    if (f.surfaces[t / 3] !== WALL) return;
    for (let c = 0; c < 3; c++) {
      const [p, q] = [keyOf(f.indices[t + c]), keyOf(f.indices[t + ((c + 1) % 3)])];
      const edge = p < q ? `${p}|${q}` : `${q}|${p}`;
      const other = edgeOwner.get(edge);
      if (other === undefined) edgeOwner.set(edge, k);
      else joins.push([other, k]);
    }
  });
  const face = groupsOf(kept.length, joins);
  const bottom = new Map<number, number>();
  const top = new Map<number, number>();
  kept.forEach((t, k) => {
    if (f.surfaces[t / 3] !== WALL) return;
    for (let c = 0; c < 3; c++) {
      const z = pz[f.indices[t + c]];
      bottom.set(face[k], Math.min(bottom.get(face[k]) ?? Infinity, z));
      top.set(face[k], Math.max(top.get(face[k]) ?? -Infinity, z));
    }
  });

  const count = kept.length * 3;
  const out: SolidMesh = {
    x: new Int32Array(count),
    y: new Int32Array(count),
    zDm: new Uint16Array(count),
    normals: new Int8Array(3 * count),
    gradient: new Uint8Array(count),
    indices: new Uint32Array(count)
  };
  kept.forEach((t, k) => {
    const wall = f.surfaces[t / 3] === WALL;
    const corners = [f.indices[t], f.indices[t + 2], f.indices[t + 1]];
    corners.forEach((v, c) => {
      const at = 3 * k + c;
      out.x[at] = px[v];
      out.y[at] = py[v];
      out.zDm[at] = pz[v];
      out.normals.set(normals.slice(3 * k, 3 * k + 3), 3 * at);
      out.gradient[at] = wall
        ? wallGradient(pz[v] / 10, bottom.get(face[k])! / 10, top.get(face[k])! / 10)
        : FULL_GRADIENT;
      out.indices[at] = at;
    });
  });
  return out;
}
