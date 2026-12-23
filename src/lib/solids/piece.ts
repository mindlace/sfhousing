import earcut from 'earcut';
import { ringArea, type Ring } from './rings';
import { GRID_UNITS, unionMesh, type SolidPrism } from './union-mesh';
import { WALL_LIGHT_FLOOR } from './wall-light';

/**
 * A lot's boxes on the shared integer z15 grid to one closed solid in the mesh layer's tile frame
 * (x east, y south, z up), wound as `extrudePolygon` (src/lib/map/mesh/build.ts) winds its
 * triangles: cross(b − a, c − a) points along the face normal. A lone box comes out as that
 * extrusion draws it, plus a floor. Relative imports only: the pipeline runs this under tsx.
 */

/** One polygon (outer, then holes) in global grid steps, y south, integers; heights in metres. */
export interface GridBox {
  rings: [number, number][][];
  baseM: number;
  heightM: number;
}

/** A triangle list in the tile frame, in the values the 12-byte vertex layout stores. */
export interface SolidMesh {
  /** Global grid steps east. */
  x: Int32Array;
  /** Global grid steps south. */
  y: Int32Array;
  /** Height in decimetres. */
  zDm: Uint16Array;
  /** Three a vertex, x east, y south, z up, scaled by 127. */
  normals: Int8Array;
  /** 0 to 255, as fill-extrusion grades a wall (`wallGradient`); 255 on flat faces. */
  gradient: Uint8Array;
  indices: Uint32Array;
}

const MAX_DM = 65535;
const FULL_GRADIENT = 255;

/** Metres to the layer's decimetres, clamped to what a uint16 holds. */
export const decimetres = (m: number): number => Math.max(0, Math.min(MAX_DM, Math.round(m * 10)));

/**
 * The gradient fill-extrusion gives a wall at height `zM` between `bottomM` and `topM` (as
 * `extrudePolygon` writes it): (share up the wall + bottom) × √(top / 150), clamped, 0 to 255.
 */
export function wallGradient(zM: number, bottomM: number, topM: number): number {
  const scale = Math.sqrt(Math.max(0, topM) / 150);
  const share = topM > bottomM ? (zM - bottomM) / (topM - bottomM) : 0;
  const g = (share + Math.max(0, bottomM)) * scale;
  return Math.round(Math.max(0, Math.min(1, g)) * FULL_GRADIENT);
}

/**
 * The gradient of a wall cut into rows, so that it is lit as the same wall in one quad. The shader
 * holds `wallGradient` to WALL_LIGHT_FLOOR at each corner and the graphics card draws a straight
 * line between them. An uncut wall has corners at its two ends only; rows between would each take
 * the held value, a flat dark foot with the whole fade in a band above it. This is the line.
 *
 * `curvesOver` is for a wall that curves over into a roof, where the shader lets its gradient go
 * partway up with no edge to hide the step: the line then ends in full light at `topM`, however
 * low that is, and stays there above it.
 */
export function uncutWallGradient(
  zM: number,
  bottomM: number,
  topM: number,
  curvesOver = false
): number {
  if (curvesOver && zM >= topM) return FULL_GRADIENT;
  const [low, end] = [bottomM, topM].map((z) =>
    Math.max(WALL_LIGHT_FLOOR * FULL_GRADIENT, wallGradient(z, bottomM, topM))
  );
  const high = curvesOver ? FULL_GRADIENT : end;
  const share = topM > bottomM ? (zM - bottomM) / (topM - bottomM) : 0;
  return Math.round(low + (high - low) * share);
}

/** Appends vertices and triangles; packs them into a `SolidMesh`. */
class SolidWriter {
  private readonly x: number[] = [];
  private readonly y: number[] = [];
  private readonly z: number[] = [];
  private readonly n: number[] = [];
  private readonly g: number[] = [];
  readonly indices: number[] = [];

  /** Appends a vertex; normal components already scaled by 127. */
  vertex(x: number, y: number, zDm: number, normal: number[], gradient: number): number {
    this.x.push(x);
    this.y.push(y);
    this.z.push(zDm);
    // + 0: no −0 in the normals
    this.n.push(normal[0] + 0, normal[1] + 0, normal[2] + 0);
    this.g.push(gradient);
    return this.x.length - 1;
  }

  mesh(): SolidMesh {
    return {
      x: Int32Array.from(this.x),
      y: Int32Array.from(this.y),
      zDm: Uint16Array.from(this.z),
      normals: Int8Array.from(this.n),
      gradient: Uint8Array.from(this.g),
      indices: Uint32Array.from(this.indices)
    };
  }
}

/** A ring without its closing repeat of the first corner. */
const openRing = (ring: [number, number][]): [number, number][] =>
  ring.length > 1 &&
  ring[0][0] === ring[ring.length - 1][0] &&
  ring[0][1] === ring[ring.length - 1][1]
    ? ring.slice(0, -1)
    : ring;

/**
 * The outer ring with positive signed area, the holes negative, in the rings' own frame; closing
 * repeats taken off and rings under three corners dropped.
 */
export const oriented = (rings: [number, number][][]): Ring[] =>
  rings
    .map(openRing)
    .filter((ring) => ring.length >= 3)
    .map((ring, k) => {
      const area = ringArea(ring);
      return (k === 0 ? area < 0 : area > 0) ? [...ring].reverse() : ring;
    });

/**
 * The closed surface of the union of the boxes, from the slab mesher on the grid: meshed in a
 * local north-up frame (x = gx − minX, y = maxY − gy, z in decimetres), then put back on the grid,
 * the normals' y turned south and each triangle's winding swapped to match. Throws `MeshWeldError`
 * through; a mesh the mesher could not close comes back with its gaps (see `solidEdgeUse`).
 */
export function pieceSolid(boxes: readonly GridBox[]): SolidMesh {
  const out = new SolidWriter();
  // a loop, not Math.min(...): a large piece's corners exceed the argument limit
  let minX = Infinity;
  let maxY = -Infinity;
  for (const box of boxes)
    for (const ring of box.rings)
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (y > maxY) maxY = y;
      }
  if (minX === Infinity) return out.mesh();
  const prisms: SolidPrism[] = boxes.map((box) => ({
    rings: oriented(box.rings.map((ring) => ring.map(([x, y]) => [x - minX, maxY - y]))),
    bottomM: decimetres(box.baseM),
    topM: decimetres(box.heightM)
  }));
  const local = unionMesh(prisms, GRID_UNITS);
  const vertices = local.positions.length / 3;
  for (let v = 0; v < vertices; v++) {
    const zDm = Math.round(local.positions[3 * v + 2]);
    const bottomDm = local.wallRange[2 * v];
    const topDm = local.wallRange[2 * v + 1];
    const gradient = Number.isNaN(bottomDm)
      ? FULL_GRADIENT
      : wallGradient(zDm / 10, bottomDm / 10, topDm / 10);
    out.vertex(
      Math.round(local.positions[3 * v]) + minX,
      maxY - Math.round(local.positions[3 * v + 1]),
      zDm,
      [
        Math.round(local.normals[3 * v] * 127),
        Math.round(-local.normals[3 * v + 1] * 127),
        Math.round(local.normals[3 * v + 2] * 127)
      ],
      gradient
    );
  }
  // y turned south mirrors every triangle: swap two corners so cross(b − a, c − a) follows the normal
  for (let t = 0; t < local.indices.length; t += 3)
    out.indices.push(local.indices[t], local.indices[t + 2], local.indices[t + 1]);
  return out.mesh();
}

/** A box's flat face at zDm: earcut on its own vertices, facing up or down. */
function flatFace(out: SolidWriter, rings: Ring[], zDm: number, up: boolean): void {
  const flat: number[] = [];
  const holes: number[] = [];
  rings.forEach((ring, k) => {
    if (k > 0) holes.push(flat.length / 2);
    for (const [x, y] of ring) flat.push(x, y);
  });
  const triangles = earcut(flat, holes.length ? holes : null, 2);
  if (triangles.length === 0) return;
  const normal = [0, 0, up ? 127 : -127];
  const start = out.vertex(flat[0], flat[1], zDm, normal, FULL_GRADIENT);
  for (let i = 2; i < flat.length; i += 2)
    out.vertex(flat[i], flat[i + 1], zDm, normal, FULL_GRADIENT);
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i], triangles[i + 1], triangles[i + 2]];
    const cz =
      (flat[2 * b] - flat[2 * a]) * (flat[2 * c + 1] - flat[2 * a + 1]) -
      (flat[2 * b + 1] - flat[2 * a + 1]) * (flat[2 * c] - flat[2 * a]);
    if (cz > 0 === up) out.indices.push(start + a, start + b, start + c);
    else out.indices.push(start + a, start + c, start + b);
  }
}

/**
 * Each box alone, the fallback when the boxes cannot be one closed piece: its walls as
 * `extrudePolygon` draws them, an earcut roof and an earcut floor, each box closed on its own.
 */
export function prismsSolid(boxes: readonly GridBox[]): SolidMesh {
  const out = new SolidWriter();
  for (const box of boxes) {
    const bottomDm = decimetres(box.baseM);
    const topDm = decimetres(box.heightM);
    const rings = oriented(box.rings);
    if (topDm <= bottomDm || rings.length === 0) continue;
    const gBottom = wallGradient(bottomDm / 10, bottomDm / 10, topDm / 10);
    const gTop = wallGradient(topDm / 10, bottomDm / 10, topDm / 10);
    for (const ring of rings)
      for (let i = 0; i < ring.length; i++) {
        const [px, py] = ring[i];
        const [qx, qy] = ring[(i + 1) % ring.length];
        const length = Math.hypot(qx - px, qy - py);
        if (length === 0) continue;
        // the solid is on the left of a ring of positive area: (dy, −dx) points out of it
        const normal = [
          Math.round(((qy - py) / length) * 127),
          Math.round((-(qx - px) / length) * 127),
          0
        ];
        const a = out.vertex(px, py, bottomDm, normal, gBottom);
        const b = out.vertex(qx, qy, bottomDm, normal, gBottom);
        const c = out.vertex(qx, qy, topDm, normal, gTop);
        const d = out.vertex(px, py, topDm, normal, gTop);
        out.indices.push(a, b, c, a, c, d);
      }
    flatFace(out, rings, topDm, true);
    flatFace(out, rings, bottomDm, false);
  }
  return out.mesh();
}

/** How the mesh's edges are used, corners welded by position: `open` is 0 for a closed solid. */
export function solidEdgeUse(m: SolidMesh): { open: number; pinched: number } {
  const keyOf = (v: number): string => `${m.x[v]},${m.y[v]},${m.zDm[v]}`;
  const uses = new Map<string, [number, number]>();
  for (let t = 0; t < m.indices.length; t += 3)
    for (let c = 0; c < 3; c++) {
      const a = keyOf(m.indices[t + c]);
      const b = keyOf(m.indices[t + ((c + 1) % 3)]);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      const counts = uses.get(edge) ?? [0, 0];
      counts[a < b ? 0 : 1]++;
      uses.set(edge, counts);
    }
  const all = [...uses.values()];
  return {
    open: all.filter(([f, r]) => f !== r).length,
    pinched: all.filter(([f, r]) => f === r && f > 1).length
  };
}

/** The mesh's triangle count. */
export const solidTriangles = (m: SolidMesh): number => m.indices.length / 3;

/**
 * Whether triangle `t` (its first index) is a ground floor: its three corners at z 0 and its
 * normal straight down. Flat at z 0, its normal is cross(b − a, c − a) in the (x, y-south, z)
 * frame, all z; down when that is negative. Nothing sees it under a building on the ground, and
 * the client's extrusion draws none.
 */
export function isGroundFloor(m: SolidMesh, t: number): boolean {
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  if (m.zDm[a] !== 0 || m.zDm[b] !== 0 || m.zDm[c] !== 0) return false;
  const crossZ = (m.x[b] - m.x[a]) * (m.y[c] - m.y[a]) - (m.y[b] - m.y[a]) * (m.x[c] - m.x[a]);
  return crossZ < 0;
}

/** The mesh's ground floors, in triangles. */
export function groundFloorTriangles(m: SolidMesh): number {
  let n = 0;
  for (let t = 0; t < m.indices.length; t += 3) if (isGroundFloor(m, t)) n++;
  return n;
}
