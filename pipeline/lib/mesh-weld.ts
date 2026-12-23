// A piece's drawn triangles welded for a mesh tile, and the proof that a decoded tile piece holds
// them. The drawn triangles are the artifact's less its ground floors (nothing sees under a
// building on the ground) and its zero-area triangles (nothing to draw). Pieces are welded alone,
// never with each other: a shared corner never crosses pieces, so never lots.
import {
  MESH_VERTEX_BYTES,
  WALL_NORMAL_Z,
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
  /** Three a corner, the source's own; only of a weld made with normals. */
  normals?: Int8Array;
  /** Piece-local, three a triangle, in the source's triangle order. */
  indices: Uint32Array;
  /** The source's triangles of zero area, dropped. */
  degenerate: number;
}

/** What the round trip found. */
export interface RoundTrip {
  /** A message naming the difference, or null. */
  problem: string | null;
  /**
   * Triangles whose normal from their corners is more than 3° off the source's; 0 in a part that
   * stores its normals.
   */
  normalDiffers: number;
  /** Triangles whose stored normals are not the source's; 0 in a part that stores none. */
  normalsDiffer: number;
}

/** The gradient a corner takes when no wall meets it: roofs ignore the gradient. */
const NO_WALL_GRADIENT = 255;
/**
 * How far past WALL_NORMAL_Z a triangle still keeps its own gradients. The shader classes a face by
 * a float32 derivative of its corners, good to about 0.1% (design, Decision 1); a face near the
 * threshold may fall either way there. Below WALL_NORMAL_Z plus this margin the weld keeps the
 * artifact's gradients, so whichever way the shader falls, it draws what the unwelded mesh would.
 */
const SHADER_WALL_MARGIN = 0.01;
const GRADIENT_KEPT_BELOW = WALL_NORMAL_Z + SHADER_WALL_MARGIN;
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

/**
 * Whether triangle `t` (its first index) is a wall as the tile shader sees it: its face normal in
 * metres (x and y in grid steps times `unitMetres`, z in decimetres over 10) has |n.z| below
 * WALL_NORMAL_Z, the shader's test and constant. A triangle of no area is not a wall.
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

/** Whether triangle `t` keeps its own gradients: a wall, or within the margin of being one. */
function keepsGradients(m: SolidMesh, t: number, unitMetres: number): boolean {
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
function cornerGradients(m: SolidMesh, triangles: number[], unitMetres: number): Uint8Array {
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
 * the near-walls the margin keeps, as `keepsGradients` finds them at `unitMetres`, the metres a
 * grid step in the piece's tile) keys on
 * (x, y, zDm, gradient), a flat triangle's on its position and the weld rule's gradient there
 * (`cornerGradients`), so a roof corner shares the vertex of the wall below it. Vertices are
 * numbered by first use in the source's triangle order; then each triangle is turned to its
 * cheapest start. `withNormals` keeps each corner's normal and shares a corner only where that is
 * equal too, so a curved wall's faces share corners and sharp edges do not.
 */
export function weldPiece(m: SolidMesh, unitMetres: number, withNormals = false): WeldedPiece {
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

/** A corner: global x, y in grid steps, z in decimetres, gradient. */
type Corner = [number, number, number, number];
/** A corner's x, y, z, then its normal's x, y, z. */
type NormalCorner = [number, number, number, number, number, number];

const lessCorner = (a: Corner | NormalCorner, b: Corner | NormalCorner): boolean =>
  (a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]) < 0;

/** A triangle as its corner cycle taken from its smallest corner: winding counts, start does not. */
function cycleKey<C extends Corner | NormalCorner>(corners: [C, C, C]): string {
  let start = 0;
  for (let k = 1; k < 3; k++) if (lessCorner(corners[k], corners[start])) start = k;
  return [0, 1, 2].map((k) => corners[(start + k) % 3].join(',')).join('|');
}

/** A mesh's triangles by what a tile makes of them, each by its first index; ground floors in neither. */
export interface DrawableTriangles {
  /** Those with an area. */
  triangles: number[];
  /** Those with none, which a tile leaves out. */
  flat: number[];
}

const drawableCache = new WeakMap<SolidMesh, DrawableTriangles>();

/**
 * What a tile must draw of a mesh, as the checks state it: found apart from `weldPiece`'s own list
 * (`drawnTriangles`), so that a triangle the weld loses is missed.
 */
export function drawableTriangles(m: SolidMesh): DrawableTriangles {
  let out = drawableCache.get(m);
  if (out) return out;
  out = { triangles: [], flat: [] };
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = m.indices.subarray(t, t + 3);
    const [east1, south1, up1] = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
    const [east2, south2, up2] = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
    const facing = east1 * south2 - south1 * east2;
    const isAtGround = !m.zDm[a] && !m.zDm[b] && !m.zDm[c];
    if (isAtGround && facing < 0) continue;
    const isFlat = !facing && south1 * up2 === up1 * south2 && up1 * east2 === east1 * up2;
    (isFlat ? out.flat : out.triangles).push(t);
  }
  drawableCache.set(m, out);
  return out;
}

/** The source's drawn triangles as cycle keys with their counts, and each key's normal. */
interface Expected {
  count: Map<string, number>;
  normal: Map<string, [number, number, number]>;
  triangles: number;
}

// a source is held to its tile at z15 and again at z14: its expectation is made once a unit
const expectedCache = new WeakMap<SolidMesh, Map<number, Expected>>();

/**
 * What the source draws, stated from its own corners and not by the weld: each drawn triangle
 * as the shader would class it at `unitMetres` (a wall, or within SHADER_WALL_MARGIN of one, keeps
 * the artifact's gradients at its corners). A flat face's gradient is never read by the shader
 * (src/lib/map/mesh/shaders.spec.ts), so the weld may change it: a flat corner is expected with
 * the lowest of the artifact's wall-corner gradients at its position, else 255.
 */
function expectedOf(m: SolidMesh, unitMetres: number): Expected {
  let byUnit = expectedCache.get(m);
  if (!byUnit) {
    byUnit = new Map();
    expectedCache.set(m, byUnit);
  }
  const cached = byUnit.get(unitMetres);
  if (cached) return cached;
  const { triangles } = drawableTriangles(m);
  const position = (v: number): number[] => [m.x[v], m.y[v], m.zDm[v]];
  const corners = triangles.map((t) => [0, 1, 2].map((c) => m.indices[t + c]));
  const wall = corners.map(([a, b, c]) =>
    isWallFace(position(a), position(b), position(c), unitMetres, GRADIENT_KEPT_BELOW)
  );
  const lowestWallGradient = new Map<string, number>();
  corners.forEach((vs, k) => {
    if (!wall[k]) return;
    for (const v of vs) {
      const at = position(v).join(',');
      lowestWallGradient.set(at, Math.min(lowestWallGradient.get(at) ?? 255, m.gradient[v]));
    }
  });
  const count = new Map<string, number>();
  const normal = new Map<string, [number, number, number]>();
  corners.forEach((vs, k) => {
    const key = cycleKey(
      vs.map((v): Corner => {
        const [x, y, z] = position(v);
        const g = wall[k] ? m.gradient[v] : (lowestWallGradient.get(`${x},${y},${z}`) ?? 255);
        return [x, y, z, g];
      }) as [Corner, Corner, Corner]
    );
    count.set(key, (count.get(key) ?? 0) + 1);
    if (!normal.has(key)) {
      const v = vs[0];
      normal.set(key, [m.normals[3 * v], m.normals[3 * v + 1], m.normals[3 * v + 2]]);
    }
  });
  const expected = { count, normal, triangles: triangles.length };
  byUnit.set(unitMetres, expected);
  return expected;
}

/** The source's drawn triangles as cycle keys of positions and normals, with their counts. */
function expectedNormals(m: SolidMesh): Map<string, number> {
  const count = new Map<string, number>();
  for (const t of drawableTriangles(m).triangles) {
    const corners = [0, 1, 2].map((c) => {
      const v = m.indices[t + c];
      return [...cornerOf(m, v), ...normalOf(m, v)] as NormalCorner;
    }) as [NormalCorner, NormalCorner, NormalCorner];
    const key = cycleKey(corners);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return count;
}

/** A part's triangles by the piece of their corners, and the triangles that cross pieces. */
export interface PartTriangles {
  ordinal: Map<MeshTilePiece, number>;
  /** Triangle numbers of each piece, by ordinal. */
  byPiece: number[][];
  /** Triangles with corners in more than one piece, counted on each piece they touch. */
  crossing: number[];
}

/** Groups a part's triangles by piece, for `pieceRoundTrip` on each of its pieces. */
export function partTriangles(part: MeshTilePart): PartTriangles {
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
  return { ordinal, byPiece, crossing };
}

/**
 * Whether a decoded tile piece holds the source's drawn triangles: as multisets of corner cycles
 * of (x, y, zDm, gradient), the decoded positions plus `origin` (the tile's in grid steps), each
 * corner's gradient as the source's own corners give it (`expectedOf`). Counts the decoded
 * triangles of non-zero area whose normal from positions (x and y times `unitMetres`, z in
 * metres) is more than 3° from the source's. In a part that stores its normals it holds those to
 * the source's instead, corner by corner, and any that differ are a problem too.
 *
 * Options: `wallUnitMetres`, the metres a step the piece was welded at (`weldPiece`), when it is
 * not the tile's: the packer welds a piece once, at its z15 tile's, and the z14 tile's differs by
 * about 1e-4, enough to move a face that sits on the margin. `grouped` is the part's
 * `partTriangles`, made here when not given; a caller checking every piece of a part makes it once.
 */
export function pieceRoundTrip(
  source: SolidMesh,
  part: MeshTilePart,
  piece: MeshTilePiece,
  origin: [number, number],
  unitMetres: number,
  options: { wallUnitMetres?: number; grouped?: PartTriangles } = {}
): RoundTrip {
  const grouped = options.grouped ?? partTriangles(part);
  const k = grouped.ordinal.get(piece);
  if (k === undefined)
    return {
      problem: 'triangles differ: the piece is not in its part',
      normalDiffers: 0,
      normalsDiffer: 0
    };
  const expected = expectedOf(source, options.wallUnitMetres ?? unitMetres);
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
  const { normals } = part;
  const normalsLeft = normals ? expectedNormals(source) : null;
  let extra = 0;
  let normalDiffers = 0;
  let normalsDiffer = 0;
  for (const t of grouped.byPiece[k]) {
    const ids = [0, 1, 2].map((c) => part.indices[3 * t + c]);
    const corners = ids.map(corner) as [Corner, Corner, Corner];
    const key = cycleKey(corners);
    const n = left.get(key);
    if (!n) {
      extra++;
      continue;
    }
    left.set(key, n - 1);
    if (normals && normalsLeft) {
      const stored = cycleKey(
        ids.map((v, c) => [...corners[c].slice(0, 3), ...normals.subarray(4 * v, 4 * v + 3)]) as [
          NormalCorner,
          NormalCorner,
          NormalCorner
        ]
      );
      const same = normalsLeft.get(stored);
      if (same) normalsLeft.set(stored, same - 1);
      else normalsDiffer++;
      continue;
    }
    const derived = metreNormal(corners[0], corners[1], corners[2], unitMetres);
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
  if (extra === 0 && missing === 0 && crossing === 0)
    return {
      problem: normalsDiffer ? `normals differ: on ${normalsDiffer} triangles` : null,
      normalDiffers,
      normalsDiffer
    };
  const why = [
    extra ? `${extra} decoded not in the artifact` : '',
    missing ? `${missing} of the artifact's ${expected.triangles} not decoded` : '',
    crossing ? `${crossing} reaching into another piece` : ''
  ].filter(Boolean);
  return { problem: `triangles differ: ${why.join(', ')}`, normalDiffers, normalsDiffer };
}
