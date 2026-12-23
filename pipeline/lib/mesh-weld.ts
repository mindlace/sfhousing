// A piece's drawn triangles welded for a mesh tile. The drawn triangles are the artifact's less its
// ground floors (nothing sees under a building on the ground) and its zero-area triangles (nothing
// to draw). Pieces are welded alone, never with each other: a shared corner never crosses pieces,
// so never lots. mesh-weld-check.ts proves that a decoded tile's piece holds them, and takes
// nothing from here.
import { WALL_NORMAL_Z } from '../../src/lib/data/mesh-tile';
import { isGroundFloor, type SolidMesh } from '../../src/lib/solids/piece';

/** A piece's corners stored once each, as the packer writes them into a part. */
export interface WeldedPiece {
  /** Global grid steps east. */
  x: Int32Array;
  /** Global grid steps south. */
  y: Int32Array;
  zDm: Uint16Array;
  gradient: Uint8Array;
  /** Three a corner, the source's own; only of a weld made with normals. */
  normals?: Int8Array;
  /** Piece-local, three a triangle, in the source's triangle order. */
  indices: Uint32Array;
  /** The source's triangles of zero area, dropped. */
  degenerate: number;
}

/** The gradient a corner takes when no wall meets it: roofs ignore the gradient. */
const NO_WALL_GRADIENT = 255;
/**
 * How far past WALL_NORMAL_Z a triangle still keeps its own gradients. Where a part stores no
 * normals the shader classes a face by a float32 derivative of its corners, good to about 0.1%
 * (design, Decision 1); a face near the threshold may fall either way there. Below WALL_NORMAL_Z
 * plus this margin the weld keeps the artifact's gradients, so whichever way the shader falls, it
 * draws what the unwelded mesh would. A part with normals is judged by those, to the same margin.
 */
const SHADER_WALL_MARGIN = 0.01;
const GRADIENT_KEPT_BELOW = WALL_NORMAL_Z + SHADER_WALL_MARGIN;
/** The cross product of (b − a) and (c − a) in grid steps and decimetres: exact integers. */
function crossOf(m: SolidMesh, t: number): [number, number, number] {
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  const [ux, uy, uz] = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
  const [wx, wy, wz] = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
  return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
}

const hasArea = (cross: [number, number, number]): boolean =>
  cross[0] !== 0 || cross[1] !== 0 || cross[2] !== 0;

/**
 * Whether triangle `t` (its first index) is a wall as the tile shader sees it in a part that stores
 * no normals (`isLitAsWall` is for one that does): its face normal in metres (x and y in grid steps
 * times `unitMetres`, z in decimetres over 10) has |n.z| below WALL_NORMAL_Z, the shader's test and
 * constant. A triangle of no area is not a wall.
 */
export function isWallTriangle(m: SolidMesh, t: number, unitMetres: number): boolean {
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  return isWallFace(cornerOf(m, a), cornerOf(m, b), cornerOf(m, c), unitMetres);
}

/** The face normal of corners in grid steps and decimetres, in metres (not unit length). */
function metreNormal(
  a: readonly number[],
  b: readonly number[],
  c: readonly number[],
  unitMetres: number
): [number, number, number] {
  const u = [(b[0] - a[0]) * unitMetres, (b[1] - a[1]) * unitMetres, (b[2] - a[2]) / 10];
  const w = [(c[0] - a[0]) * unitMetres, (c[1] - a[1]) * unitMetres, (c[2] - a[2]) / 10];
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

/** Whether the face of corners in grid steps and decimetres has |n.z| in metres below `below`. */
function isWallFace(
  a: readonly number[],
  b: readonly number[],
  c: readonly number[],
  unitMetres: number,
  below: number = WALL_NORMAL_Z
): boolean {
  const n = metreNormal(a, b, c, unitMetres);
  const length = Math.hypot(n[0], n[1], n[2]);
  return length > 0 && Math.abs(n[2]) < below * length;
}

const cornerOf = (m: SolidMesh, v: number): number[] => [m.x[v], m.y[v], m.zDm[v]];

/**
 * Whether the shader may find a wall anywhere on triangle `t` by its stored normals, which it
 * blends from corner to corner. It finds none only where all three stand past the line on one side:
 * the directions past it on that side are a cone, so no blend of them leaves it.
 */
function isLitAsWall(m: SolidMesh, t: number): boolean {
  const normals = [0, 1, 2].map((c) => normalOf(m, m.indices[t + c]));
  return ![1, -1].some((side) =>
    normals.every((n) => side * n[2] >= GRADIENT_KEPT_BELOW * (Math.hypot(...n) || 1))
  );
}

/** Whether triangle `t` keeps its own gradients: a wall, or within the margin of being one. */
function keepsGradients(m: SolidMesh, t: number, unitMetres: number | null): boolean {
  if (unitMetres === null) return isLitAsWall(m, t);
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  return isWallFace(
    cornerOf(m, a),
    cornerOf(m, b),
    cornerOf(m, c),
    unitMetres,
    GRADIENT_KEPT_BELOW
  );
}

/** The source's drawn triangles (their first indices, in order) and its zero-area count. */
function drawnTriangles(m: SolidMesh): { triangles: number[]; degenerate: number } {
  const triangles: number[] = [];
  let degenerate = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    if (isGroundFloor(m, t)) continue;
    if (hasArea(crossOf(m, t))) triangles.push(t);
    else degenerate++;
  }
  return { triangles, degenerate };
}

const positionKey = (m: SolidMesh, v: number): string => `${m.x[v]},${m.y[v]},${m.zDm[v]}`;

const normalOf = (m: SolidMesh, v: number): number[] => [...m.normals.subarray(3 * v, 3 * v + 3)];

/**
 * Each source corner's gradient as the weld rule gives it: a wall triangle's corners (walls with
 * the margin, `keepsGradients`) keep their own; a flat triangle's corner takes the lowest wall
 * gradient at its position, or 255 when no wall meets it (the shader reads a gradient on walls
 * only). Three a drawn triangle, in order.
 */
function cornerGradients(m: SolidMesh, triangles: number[], unitMetres: number | null): Uint8Array {
  const wall = triangles.map((t) => keepsGradients(m, t, unitMetres));
  const lowest = new Map<string, number>();
  triangles.forEach((t, k) => {
    if (!wall[k]) return;
    for (let c = 0; c < 3; c++) {
      const v = m.indices[t + c];
      const key = positionKey(m, v);
      const g = lowest.get(key);
      if (g === undefined || m.gradient[v] < g) lowest.set(key, m.gradient[v]);
    }
  });
  const out = new Uint8Array(triangles.length * 3);
  triangles.forEach((t, k) => {
    for (let c = 0; c < 3; c++) {
      const v = m.indices[t + c];
      out[3 * k + c] = wall[k]
        ? m.gradient[v]
        : (lowest.get(positionKey(m, v)) ?? NO_WALL_GRADIENT);
    }
  });
  return out;
}

/** Bytes the codec's varint takes for the zig-zag of `delta`. */
function varintBytes(delta: number): number {
  let n = delta >= 0 ? 2 * delta : -2 * delta - 1;
  let bytes = 1;
  while (n >= 0x80) {
    n = Math.floor(n / 0x80);
    bytes++;
  }
  return bytes;
}

/**
 * Turns each triangle, winding kept, to the start whose deltas from the index before cost the
 * fewest varint bytes, then the least sum of their sizes, then the earliest turn. In place.
 */
function turnTriangles(indices: Uint32Array): void {
  let previous = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const corners = [indices[i], indices[i + 1], indices[i + 2]];
    let best = 0;
    let bestBytes = Infinity;
    let bestSize = Infinity;
    for (let turn = 0; turn < 3; turn++) {
      const [a, b, c] = [0, 1, 2].map((k) => corners[(turn + k) % 3]);
      const bytes = varintBytes(a - previous) + varintBytes(b - a) + varintBytes(c - b);
      const size = Math.abs(a - previous) + Math.abs(b - a) + Math.abs(c - b);
      if (bytes < bestBytes || (bytes === bestBytes && size < bestSize)) {
        [best, bestBytes, bestSize] = [turn, bytes, size];
      }
    }
    for (let k = 0; k < 3; k++) indices[i + k] = corners[(best + k) % 3];
    previous = indices[i + 2];
  }
}

/**
 * The piece's drawn triangles with each corner stored once: a wall triangle's corner (walls and
 * the near-walls the margin keeps, as `keepsGradients` finds them) keys on (x, y, zDm, gradient), a
 * flat triangle's on its position and the weld rule's gradient there
 * (`cornerGradients`), so a roof corner shares the vertex of the wall below it. Vertices are
 * numbered by first use in the source's triangle order; then each triangle is turned to its
 * cheapest start.
 *
 * `unitMetres`, the metres a unit of `m`, is for a part that stores no normals: its walls are found
 * from their corners. Null is for a part that does: the weld keeps each corner's normal and shares
 * a corner only where that is equal too, so a curved wall's faces share corners and sharp edges do
 * not, and the walls are found by those normals, as the shader finds them.
 */
export function weldPiece(m: SolidMesh, unitMetres: number | null): WeldedPiece {
  const withNormals = unitMetres === null;
  const { triangles, degenerate } = drawnTriangles(m);
  const gradients = cornerGradients(m, triangles, unitMetres);
  const vertexOf = new Map<string, number>();
  const sources: number[] = [];
  const sourceGradients: number[] = [];
  const indices = new Uint32Array(triangles.length * 3);
  triangles.forEach((t, k) => {
    for (let c = 0; c < 3; c++) {
      const v = m.indices[t + c];
      const g = gradients[3 * k + c];
      const key = `${positionKey(m, v)},${g}${withNormals ? `,${normalOf(m, v).join()}` : ''}`;
      let w = vertexOf.get(key);
      if (w === undefined) {
        w = sources.length;
        vertexOf.set(key, w);
        sources.push(v);
        sourceGradients.push(g);
      }
      indices[3 * k + c] = w;
    }
  });
  turnTriangles(indices);
  return {
    x: Int32Array.from(sources, (v) => m.x[v]),
    y: Int32Array.from(sources, (v) => m.y[v]),
    zDm: Uint16Array.from(sources, (v) => m.zDm[v]),
    gradient: Uint8Array.from(sourceGradients),
    ...(withNormals ? { normals: Int8Array.from(sources.flatMap((v) => normalOf(m, v))) } : {}),
    indices,
    degenerate
  };
}
