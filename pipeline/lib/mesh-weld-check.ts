// The proof that a decoded mesh tile's piece holds what the artifact draws. It takes nothing from
// the weld (mesh-weld.ts) and states each of its rules again, so that a fault there cannot excuse
// itself: what is drawn, which faces are walls and what a corner's normal and gradient are.
import {
  MESH_VERTEX_BYTES,
  WALL_NORMAL_Z,
  type MeshTilePart,
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import type { SolidMesh } from '../../src/lib/solids/piece';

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

/** The weld's margin past WALL_NORMAL_Z, within which a face may be drawn as a wall. */
const WALL_MARGIN = 0.01;
const KEEPS_GRADIENT_BELOW = WALL_NORMAL_Z + WALL_MARGIN;
/** A decoded triangle's normal further than this from the artifact's is counted. */
const NORMAL_TOLERANCE_DEG = 3;
const COS_TOLERANCE = Math.cos((NORMAL_TOLERANCE_DEG * Math.PI) / 180);

/** The face normal, not unit length, in metres of corners in grid steps and decimetres. */
function faceNormal(a: number[], b: number[], c: number[], unitMetres: number): number[] {
  const u = [(b[0] - a[0]) * unitMetres, (b[1] - a[1]) * unitMetres, (b[2] - a[2]) / 10];
  const w = [(c[0] - a[0]) * unitMetres, (c[1] - a[1]) * unitMetres, (c[2] - a[2]) / 10];
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

/** A corner: global x, y in grid steps, z in decimetres, gradient. */
type Corner = [number, number, number, number];
/** A corner's x, y, z, then its normal's x, y, z. */
type NormalCorner = [number, number, number, number, number, number];

const lessCorner = (a: Corner | NormalCorner, b: Corner | NormalCorner): boolean =>
  (a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]) < 0;

/** A triangle as its corner cycle from its smallest corner: winding counts, start does not. */
function cycleKey<C extends Corner | NormalCorner>(corners: [C, C, C]): string {
  let start = 0;
  for (let k = 1; k < 3; k++) if (lessCorner(corners[k], corners[start])) start = k;
  return [0, 1, 2].map((k) => corners[(start + k) % 3].join(',')).join('|');
}

/** What a tile makes of a mesh's triangles, each by its first index; ground floors in neither. */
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

// a source is held to its tile at z15 and again at z14: its expectation is made once for each way
// its walls are told, by the metres a step or by its own normals
const expectedCache = new WeakMap<SolidMesh, Map<number | 'stored normals', Expected>>();

/**
 * What the source draws, stated from its own corners and not by the weld: each drawn triangle
 * as the shader would class it (a wall, or within WALL_MARGIN of one, keeps the artifact's
 * gradients at its corners). A flat face's gradient is never read by the shader
 * (src/lib/map/mesh/shaders.spec.ts), so the weld may change it: a flat corner is expected with
 * the lowest of the artifact's wall-corner gradients at its position, else 255.
 *
 * `walls` is the metres a step at which its corners give a triangle's normal, or says that the part
 * stores the source's normals. The shader runs those on across the triangle, so it is a wall
 * somewhere when one corner is not clearly up and one is not clearly down.
 */
function expectedOf(m: SolidMesh, walls: number | 'stored normals'): Expected {
  let byWalls = expectedCache.get(m);
  if (!byWalls) {
    byWalls = new Map();
    expectedCache.set(m, byWalls);
  }
  const cached = byWalls.get(walls);
  if (cached) return cached;
  const { triangles } = drawableTriangles(m);
  const position = (v: number): number[] => [m.x[v], m.y[v], m.zDm[v]];
  const corners = triangles.map((t) => [0, 1, 2].map((c) => m.indices[t + c]));
  /** How far the stored normal at a corner leans up, 1 straight up and -1 straight down. */
  const lean = (v: number): number => {
    const [x, y, z] = m.normals.subarray(3 * v, 3 * v + 3);
    return z / (Math.sqrt(x * x + y * y + z * z) || 1);
  };
  const wall = corners.map(([a, b, c]) => {
    if (walls === 'stored normals') {
      const leans = [lean(a), lean(b), lean(c)];
      const [least, most] = [Math.min(...leans), Math.max(...leans)];
      return least < KEEPS_GRADIENT_BELOW && most > -KEEPS_GRADIENT_BELOW;
    }
    const n = faceNormal(position(a), position(b), position(c), walls);
    const length = Math.hypot(n[0], n[1], n[2]);
    return length > 0 && Math.abs(n[2]) < KEEPS_GRADIENT_BELOW * length;
  });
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
  byWalls.set(walls, expected);
  return expected;
}

/** The source's drawn triangles as cycle keys of positions and normals, with their counts. */
function expectedNormals(m: SolidMesh): Map<string, number> {
  const count = new Map<string, number>();
  for (const t of drawableTriangles(m).triangles) {
    const corners = [0, 1, 2].map((c) => {
      const v = m.indices[t + c];
      return [
        ...[m.x[v], m.y[v], m.zDm[v]],
        ...m.normals.subarray(3 * v, 3 * v + 3)
      ] as NormalCorner;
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
 * the source's instead, corner by corner, and any that differ are a problem too; there the source's
 * normals also say which faces are walls.
 *
 * Options: `wallUnitMetres`, for a part without normals, the metres a step the piece was welded at
 * (`weldPiece`), when it is not the tile's: the packer welds a piece once, at its z15 tile's, and
 * the z14 tile's differs by about 1e-4, enough to move a face that sits on the margin. `grouped` is
 * the part's `partTriangles`, made here when not given; a caller checking every piece of a part
 * makes it once.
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
  const expected = expectedOf(
    source,
    part.normals ? 'stored normals' : (options.wallUnitMetres ?? unitMetres)
  );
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
    const derived = faceNormal(corners[0], corners[1], corners[2], unitMetres);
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
