// A shape's solids as one mesh: joined into one closed solid with manifold-3d, or, for a landmark
// that is not joined, set side by side; the joined one is then cleaned. Pipeline only: nothing
// under src/ imports the library.
import Module from 'manifold-3d';
import type { ShapeFile } from './shape.js';
import { solidMeshes, type LocalMesh } from './solids.js';

type Library = Awaited<ReturnType<typeof Module>>;
type Solid = InstanceType<Library['Manifold']>;

let library: Promise<Library> | undefined;

/** The library, loaded when it is first asked for. */
export function loadLibrary(): Promise<Library> {
  library ??= Module().then((wasm) => {
    wasm.setup();
    return wasm;
  });
  return library;
}

/** What to add to each solid's curved groups, so that no two solids share one. */
function groupStarts(solids: readonly LocalMesh[]): number[] {
  let next = 0;
  return solids.map((solid) => {
    const start = next;
    next += solid.groups.reduce((most, group) => Math.max(most, group), 0);
    return start;
  });
}

const groupIn = (group: number, start: number): number => (group ? start + group : 0);

/**
 * The solids joined into one closed mesh, their hidden faces gone. A triangle keeps the curved
 * group of the one it was cut from, numbered on from solid to solid. Nothing is cleaned: a flat
 * face keeps the corners the cuts gave it. Throws when the library cannot join them.
 */
export async function joinSolids(solids: LocalMesh[]): Promise<LocalMesh> {
  if (!solids.length) throw new Error('no solids to join');
  const wasm = await loadLibrary();
  const firstId = wasm.Manifold.reserveIDs(solids.length);
  const owned: Solid[] = [];
  try {
    for (const [i, { positions, indices }] of solids.entries()) {
      const mesh = new wasm.Mesh64({
        numProp: 3,
        vertProperties: positions,
        triVerts: indices,
        runIndex: Uint32Array.from([0, indices.length]),
        runOriginalID: Uint32Array.from([firstId + i]),
        // a face of its own for each triangle: the join gives it back as the triangle's number
        faceID: Uint32Array.from({ length: indices.length / 3 }, (_, t) => t)
      });
      owned.push(new wasm.Manifold(mesh));
    }
    const joined = wasm.Manifold.union(owned);
    owned.push(joined);
    if (joined.status() !== 'NoError' || joined.isEmpty())
      throw new Error(`the solids do not join: ${joined.status()}`);
    const out = joined.getMesh64();
    const starts = groupStarts(solids);
    const groups = new Uint32Array(out.triVerts.length / 3);
    for (let run = 0; run < out.runOriginalID.length; run++) {
      const of = out.runOriginalID[run] - firstId;
      for (let t = out.runIndex[run] / 3; t < out.runIndex[run + 1] / 3; t++)
        groups[t] = groupIn(solids[of].groups[out.faceID[t]], starts[of]);
    }
    return {
      positions: Float64Array.from(out.vertProperties),
      indices: Uint32Array.from(out.triVerts),
      groups
    };
  } finally {
    // the library's solids live in its own memory until deleted
    for (const solid of owned) solid.delete();
  }
}

/** The solids as they are in one mesh, overlaps and all, their curved groups kept apart. */
export function concatSolids(solids: LocalMesh[]): LocalMesh {
  const starts = groupStarts(solids);
  let corners = 0;
  const firstCorner = solids.map(({ positions }) => {
    const first = corners;
    corners += positions.length / 3;
    return first;
  });
  return {
    positions: Float64Array.from(solids.flatMap((s) => [...s.positions])),
    indices: Uint32Array.from(
      solids.flatMap((s, i) => [...s.indices].map((v) => v + firstCorner[i]))
    ),
    groups: Uint32Array.from(
      solids.flatMap((s, i) => [...s.groups].map((g) => groupIn(g, starts[i])))
    )
  };
}

/** The mesh's edges that no triangle meets from the other side. */
export function openEdgeCount({ indices }: LocalMesh): number {
  const balance = new Map<string, number>();
  for (let t = 0; t < indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const [from, to] = [indices[t + k], indices[t + ((k + 1) % 3)]];
      const [edge, step] = from < to ? [`${from},${to}`, 1] : [`${to},${from}`, -1];
      balance.set(edge, (balance.get(edge) ?? 0) + step);
    }
  return [...balance.values()].reduce((sum, v) => sum + Math.abs(v), 0);
}

/** Metres a cleaned surface may stand off the joined one. */
const CLEAN_TOLERANCE_M = 0.005;
/** Metres: corners nearer than this along an edge become one, whatever faces meet there. */
const ONE_CORNER_M = 0.001;
/** Triangles of one face turn from its plane by at most this many degrees. */
const FACE_ANGLE_DEG = 0.5;
/** Metres: a triangle flatter than this has no direction to go by, only its corners. */
const NO_HEIGHT_M = 1e-4;

/** The next edge round its triangle: edge 3t + k runs from triangle t's corner k to the next. */
const nextEdge = (edge: number): number => (edge % 3 === 2 ? edge - 2 : edge + 1);

/** The edge that runs back along each edge, in the triangle on its other side. Throws at none. */
function edgesBack({ positions, indices }: LocalMesh): Uint32Array {
  const corners = positions.length / 3;
  const edgeAt = new Map<number, number>();
  indices.forEach((from, edge) => edgeAt.set(from * corners + indices[nextEdge(edge)], edge));
  return Uint32Array.from(indices, (from, edge) => {
    const back = edgeAt.get(indices[nextEdge(edge)] * corners + from);
    if (back === undefined) throw new Error('the mesh has an open edge');
    return back;
  });
}

/**
 * Each triangle's face: triangles joined by their edges, of one curved group, whose corners all
 * lie within the tolerance of one plane. The plane is that of the face's largest triangle, whose
 * number names the face. The mesh is closed.
 */
export function facesOf(
  m: LocalMesh,
  toleranceM = CLEAN_TOLERANCE_M,
  back = edgesBack(m)
): Uint32Array {
  const { positions, indices, groups } = m;
  const at = (v: number, k: number) => positions[3 * v + k];
  const planes = Array.from(groups, (_, t) => {
    const [a, b, c] = indices.subarray(3 * t, 3 * t + 3);
    const side = (from: number, to: number) => [0, 1, 2].map((k) => at(to, k) - at(from, k));
    const [ab, ac, bc] = [side(a, b), side(a, c), side(b, c)];
    const across = [1, 2, 0].map((j, k) => {
      const l = 3 - j - k;
      return ab[j] * ac[l] - ab[l] * ac[j];
    });
    const twiceArea = Math.sqrt(dot(across, across));
    const longest = Math.sqrt(Math.max(dot(ab, ab), dot(ac, ac), dot(bc, bc)));
    const normal = across.map((v) => (twiceArea ? v / twiceArea : 0));
    return { normal, twiceArea, height: longest ? twiceArea / longest : 0 };
  });
  const leastAlong = Math.cos((FACE_ANGLE_DEG * Math.PI) / 180);
  const NONE = groups.length;
  const faces = new Uint32Array(groups.length).fill(NONE);
  const largestFirst = Array.from(groups.keys()).sort(
    (s, t) => planes[t].twiceArea - planes[s].twiceArea || s - t
  );
  for (const first of largestFirst) {
    if (faces[first] !== NONE) continue;
    const { normal } = planes[first];
    const off = (v: number) =>
      dot(
        [0, 1, 2].map((k) => at(v, k) - at(indices[3 * first], k)),
        normal
      );
    const inPlane = (t: number) =>
      (planes[t].height < NO_HEIGHT_M || dot(planes[t].normal, normal) >= leastAlong) &&
      indices.subarray(3 * t, 3 * t + 3).every((v) => Math.abs(off(v)) <= toleranceM);
    faces[first] = first;
    const reached = [first];
    for (let t = reached.pop(); t !== undefined; t = reached.pop())
      for (let edge = 3 * t; edge < 3 * t + 3; edge++) {
        const beside = Math.floor(back[edge] / 3);
        if (faces[beside] !== NONE || groups[beside] !== groups[t] || !inPlane(beside)) continue;
        faces[beside] = first;
        reached.push(beside);
      }
  }
  return faces;
}

const dot = (a: readonly number[], b: readonly number[]): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * A joined mesh with each flat face laid out anew: the corners the join left inside a face or on
 * its straight edges are gone, and the surface stands within the tolerance of where it was. Edges
 * between faces, and between a curved wall and anything else, stay.
 */
export async function cleanFaces(m: LocalMesh, toleranceM = CLEAN_TOLERANCE_M): Promise<LocalMesh> {
  const wasm = await loadLibrary();
  const faces = facesOf(m, toleranceM);
  const owned: Solid[] = [];
  try {
    const mesh = new wasm.Mesh64({
      numProp: 3,
      vertProperties: m.positions,
      triVerts: m.indices,
      runIndex: Uint32Array.from([0, m.indices.length]),
      runOriginalID: Uint32Array.from([wasm.Manifold.reserveIDs(1)]),
      // the library keeps every edge between two faces
      faceID: faces
    });
    const joined = new wasm.Manifold(mesh);
    owned.push(joined);
    // Each face's own corners go first: joining corners while the cuts' slivers are still there can
    // fold a face out into a flap.
    const simpler = joined.simplify(toleranceM);
    owned.push(simpler);
    // The tolerance alone never joins two corners in nearly one place where several faces meet.
    // The precision, a share of the furthest coordinate, does.
    const furthest = m.positions.reduce((most, v) => Math.max(most, Math.abs(v)), 0);
    const coarser = simpler.withPrecision(ONE_CORNER_M / furthest);
    owned.push(coarser);
    const simple = coarser.simplify(toleranceM);
    owned.push(simple);
    if (simple.status() !== 'NoError' || simple.isEmpty())
      throw new Error(`the joined mesh does not clean: ${simple.status()}`);
    const out = simple.getMesh64();
    return {
      positions: Float64Array.from(out.vertProperties),
      indices: Uint32Array.from(out.triVerts),
      // a face is named by one of its own triangles
      groups: Uint32Array.from(out.faceID, (face) => m.groups[face])
    };
  } finally {
    for (const solid of owned) solid.delete();
  }
}

/** A corner of a face's outline. */
interface OutlineCorner {
  corner: number;
  outline: number;
  before: OutlineCorner;
  after: OutlineCorner;
  /** The corners dropped between this one and the next. */
  dropped: number[];
}

/**
 * The fewest triangles the closed mesh's flat faces need: a measure of `cleanFaces`, not a step.
 * A corner on a straight edge in each face that holds it counts for none; a face with n corners
 * left and h holes needs n + 2h - 2.
 */
export function fewestTriangles(m: LocalMesh): number {
  const { positions, indices } = m;
  const back = edgesBack(m);
  const faces = facesOf(m, CLEAN_TOLERANCE_M, back);
  const faceOf = (edge: number) => faces[Math.floor(edge / 3)];
  const isOutline = (edge: number) => faceOf(edge) !== faceOf(back[edge]);

  const outlines: { face: number; corners: number }[] = [];
  const places = new Map<number, OutlineCorner[]>();
  const seen = new Set<number>();
  for (const start of indices.keys()) {
    if (seen.has(start) || !isOutline(start)) continue;
    const ring: OutlineCorner[] = [];
    let edge = start;
    do {
      seen.add(edge);
      ring.push({
        corner: indices[edge],
        outline: outlines.length,
        dropped: []
      } as unknown as OutlineCorner);
      // round the corner through the face's own triangles to its next outline edge
      edge = nextEdge(edge);
      while (!isOutline(edge)) edge = nextEdge(back[edge]);
    } while (edge !== start);
    ring.forEach((place, i) => {
      place.after = ring[(i + 1) % ring.length];
      place.after.before = place;
      places.set(place.corner, [...(places.get(place.corner) ?? []), place]);
    });
    outlines.push({ face: faceOf(start), corners: ring.length });
  }

  /** How far a corner lies from the straight edge between two others; Infinity past its ends. */
  const offEdge = (corner: number, from: number, to: number): number => {
    const reach = (v: number) =>
      [0, 1, 2].map((k) => positions[3 * v + k] - positions[3 * from + k]);
    const [along, out] = [reach(to), reach(corner)];
    const share = dot(along, out) / dot(along, along);
    if (!(share > 0 && share < 1)) return Infinity;
    const off = out.map((v, k) => v - share * along[k]);
    return Math.sqrt(dot(off, off));
  };
  for (const [corner, held] of places) {
    // where three faces meet, the corner is a bend in at least two of them
    if (held.length !== 2) continue;
    const isStraight = held.every(
      ({ before, after, dropped, outline }) =>
        outlines[outline].corners > 3 &&
        [...before.dropped, corner, ...dropped].every(
          (v) => offEdge(v, before.corner, after.corner) <= CLEAN_TOLERANCE_M
        )
    );
    if (!isStraight) continue;
    for (const { before, after, dropped, outline } of held) {
      before.dropped.push(corner, ...dropped);
      before.after = after;
      after.before = before;
      outlines[outline].corners--;
    }
  }

  const outlinesOf = new Map<number, number>();
  for (const { face } of outlines) outlinesOf.set(face, (outlinesOf.get(face) ?? 0) + 1);
  const corners = outlines.reduce((sum, outline) => sum + outline.corners, 0);
  return [...outlinesOf.values()].reduce((sum, count) => sum + 2 * (count - 1) - 2, corners);
}

/**
 * The file's shape as one mesh, as everything after this step takes it: joined and cleaned, or
 * only set side by side when the file says not to join.
 */
export async function shapeMesh(file: ShapeFile): Promise<LocalMesh> {
  const solids = solidMeshes(file.shape).map((s) => s.mesh);
  return file.join === false ? concatSolids(solids) : cleanFaces(await joinSolids(solids));
}
