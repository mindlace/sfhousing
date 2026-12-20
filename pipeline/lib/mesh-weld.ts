// A piece's drawn triangles welded for a mesh tile, and the proof that a decoded tile piece holds
// them. The drawn triangles are the artifact's less its ground floors (nothing sees under a
// building on the ground) and its zero-area triangles (nothing to draw). Pieces are welded alone,
// never with each other: a shared corner never crosses pieces, so never lots.
import {
  MESH_VERTEX_BYTES,
  type MeshTilePart,
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import { isGroundFloor, type SolidMesh } from '../../src/lib/solids/piece';

/** A piece's corners stored once each, as the packer writes them into a part. */
export interface WeldedPiece {
  /** Global grid steps east. */
  x: Int32Array;
  /** Global grid steps south. */
  y: Int32Array;
  zDm: Uint16Array;
  gradient: Uint8Array;
  /** Piece-local, three a triangle, in the source's triangle order. */
  indices: Uint32Array;
  /** The source's triangles of zero area, dropped. */
  degenerate: number;
}

/** What the round trip found: a message naming the difference, or null; and normals off 3°. */
export interface RoundTrip {
  problem: string | null;
  normalDiffers: number;
}

/** The gradient a corner takes when no wall meets it: roofs ignore the gradient. */
const NO_WALL_GRADIENT = 255;
/** A decoded triangle's normal further than this from the artifact's is counted. */
const NORMAL_TOLERANCE_DEG = 3;
const COS_TOLERANCE = Math.cos((NORMAL_TOLERANCE_DEG * Math.PI) / 180);

/** The cross product of (b − a) and (c − a) in grid steps and decimetres: exact integers. */
function crossOf(m: SolidMesh, t: number): [number, number, number] {
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  const [ux, uy, uz] = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
  const [wx, wy, wz] = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
  return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
}

const hasArea = (cross: [number, number, number]): boolean =>
  cross[0] !== 0 || cross[1] !== 0 || cross[2] !== 0;

/** Whether triangle `t` (its first index) is a wall: no area in plan, some area in 3D. */
export function isWallTriangle(m: SolidMesh, t: number): boolean {
  const cross = crossOf(m, t);
  return cross[2] === 0 && hasArea(cross);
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

/**
 * Each source corner's gradient as the weld rule gives it: a wall triangle's corners keep their
 * own; a flat triangle's corner takes the lowest wall gradient at its position, or 255 when no
 * wall meets it. Three a drawn triangle, in order.
 */
function cornerGradients(m: SolidMesh, triangles: number[]): Uint8Array {
  const wall = triangles.map((t) => isWallTriangle(m, t));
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
 * The piece's drawn triangles with each corner stored once: a wall triangle's corner keys on
 * (x, y, zDm, gradient), a flat triangle's on its position and the weld rule's gradient there
 * (`cornerGradients`), so a roof corner shares the vertex of the wall below it. Vertices are
 * numbered by first use in the source's triangle order; then each triangle is turned to its
 * cheapest start.
 */
export function weldPiece(m: SolidMesh): WeldedPiece {
  const { triangles, degenerate } = drawnTriangles(m);
  const gradients = cornerGradients(m, triangles);
  const vertexOf = new Map<string, number>();
  const sources: number[] = [];
  const sourceGradients: number[] = [];
  const indices = new Uint32Array(triangles.length * 3);
  triangles.forEach((t, k) => {
    for (let c = 0; c < 3; c++) {
      const v = m.indices[t + c];
      const g = gradients[3 * k + c];
      const key = `${positionKey(m, v)},${g}`;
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
    indices,
    degenerate
  };
}

/** A corner: global x, y in grid steps, z in decimetres, gradient. */
type Corner = [number, number, number, number];

const lessCorner = (a: Corner, b: Corner): boolean =>
  (a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]) < 0;

/** A triangle as its corner cycle taken from its smallest corner: winding counts, start does not. */
function cycleKey(corners: [Corner, Corner, Corner]): string {
  let start = 0;
  for (let k = 1; k < 3; k++) if (lessCorner(corners[k], corners[start])) start = k;
  return [0, 1, 2].map((k) => corners[(start + k) % 3].join(',')).join('|');
}

/** The source's drawn triangles as cycle keys with their counts, and each key's normal. */
interface Expected {
  count: Map<string, number>;
  normal: Map<string, [number, number, number]>;
  triangles: number;
}

// a source is held to its tile at z15 and again at z14: its expectation is made once
const expectedCache = new WeakMap<SolidMesh, Expected>();

function expectedOf(m: SolidMesh): Expected {
  const cached = expectedCache.get(m);
  if (cached) return cached;
  const { triangles } = drawnTriangles(m);
  const gradients = cornerGradients(m, triangles);
  const count = new Map<string, number>();
  const normal = new Map<string, [number, number, number]>();
  triangles.forEach((t, k) => {
    const corners = [0, 1, 2].map((c): Corner => {
      const v = m.indices[t + c];
      return [m.x[v], m.y[v], m.zDm[v], gradients[3 * k + c]];
    }) as [Corner, Corner, Corner];
    const key = cycleKey(corners);
    count.set(key, (count.get(key) ?? 0) + 1);
    if (!normal.has(key)) {
      const v = m.indices[t];
      normal.set(key, [m.normals[3 * v], m.normals[3 * v + 1], m.normals[3 * v + 2]]);
    }
  });
  const expected = { count, normal, triangles: triangles.length };
  expectedCache.set(m, expected);
  return expected;
}

/** A part's triangles by the piece of their first corner, and the triangles that cross pieces. */
interface PartTriangles {
  ordinal: Map<MeshTilePiece, number>;
  /** Triangle numbers of each piece, by ordinal. */
  byPiece: number[][];
  /** Triangles with corners in more than one piece, counted on each piece they touch. */
  crossing: number[];
}

// built once a part: the build checks every piece of a part against it; a part is not changed
// between the checks of its pieces
const partCache = new WeakMap<MeshTilePart, PartTriangles>();

function partTriangles(part: MeshTilePart): PartTriangles {
  const cached = partCache.get(part);
  if (cached) return cached;
  const vertexCount = part.vertices.length / MESH_VERTEX_BYTES;
  const pieceOf = new Int32Array(vertexCount).fill(-1);
  const ordinal = new Map<MeshTilePiece, number>();
  for (const lot of part.lots)
    for (const piece of lot.pieces) {
      const k = ordinal.size;
      ordinal.set(piece, k);
      pieceOf.fill(
        k,
        piece.firstVertex,
        Math.min(vertexCount, piece.firstVertex + piece.vertexCount)
      );
    }
  const byPiece: number[][] = Array.from({ length: ordinal.size }, () => []);
  const crossing = new Array<number>(ordinal.size).fill(0);
  for (let i = 0; i < part.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => pieceOf[part.indices[i + k]]);
    if (a === b && b === c) {
      if (a >= 0) byPiece[a].push(i / 3);
      continue;
    }
    for (const k of new Set([a, b, c])) if (k >= 0) crossing[k]++;
  }
  const out = { ordinal, byPiece, crossing };
  partCache.set(part, out);
  return out;
}

/**
 * Whether a decoded tile piece holds the source's drawn triangles: as multisets of corner cycles
 * of (x, y, zDm, gradient), the decoded positions plus `origin` (the tile's in grid steps), each
 * corner's gradient as the weld rule gives it. Counts the decoded triangles of non-zero area whose
 * normal from positions (x and y times `unitMetres`, z in metres) is more than 3° from the
 * source's. The part's triangles are grouped by piece once; do not change it between calls.
 */
export function pieceRoundTrip(
  source: SolidMesh,
  part: MeshTilePart,
  piece: MeshTilePiece,
  origin: [number, number],
  unitMetres: number
): RoundTrip {
  const grouped = partTriangles(part);
  const k = grouped.ordinal.get(piece);
  if (k === undefined)
    return { problem: 'triangles differ: the piece is not in its part', normalDiffers: 0 };
  const expected = expectedOf(source);
  const left = new Map(expected.count);
  const view = new DataView(part.vertices.buffer, part.vertices.byteOffset, part.vertices.length);
  const corner = (v: number): Corner => {
    const at = v * MESH_VERTEX_BYTES;
    return [
      view.getInt16(at, true) + origin[0],
      view.getInt16(at + 2, true) + origin[1],
      view.getUint16(at + 4, true),
      part.vertices[at + 11]
    ];
  };
  let extra = 0;
  let normalDiffers = 0;
  for (const t of grouped.byPiece[k]) {
    const corners = [0, 1, 2].map((c) => corner(part.indices[3 * t + c])) as [
      Corner,
      Corner,
      Corner
    ];
    const key = cycleKey(corners);
    const n = left.get(key);
    if (!n) {
      extra++;
      continue;
    }
    left.set(key, n - 1);
    const [a, b, c] = corners.map((p) => [p[0] * unitMetres, p[1] * unitMetres, p[2] / 10]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const derived = [
      u[1] * w[2] - u[2] * w[1],
      u[2] * w[0] - u[0] * w[2],
      u[0] * w[1] - u[1] * w[0]
    ];
    const length = Math.hypot(derived[0], derived[1], derived[2]);
    if (length === 0) continue;
    const stored = expected.normal.get(key)!;
    const storedLength = Math.hypot(stored[0], stored[1], stored[2]);
    const dot = derived[0] * stored[0] + derived[1] * stored[1] + derived[2] * stored[2];
    if (storedLength === 0 || dot < COS_TOLERANCE * length * storedLength) normalDiffers++;
  }
  let missing = 0;
  for (const n of left.values()) missing += n;
  const crossing = grouped.crossing[k];
  if (extra === 0 && missing === 0 && crossing === 0) return { problem: null, normalDiffers };
  const why = [
    extra ? `${extra} decoded not in the artifact` : '',
    missing ? `${missing} of the artifact's ${expected.triangles} not decoded` : '',
    crossing ? `${crossing} reaching into another piece` : ''
  ].filter(Boolean);
  return { problem: `triangles differ: ${why.join(', ')}`, normalDiffers };
}
