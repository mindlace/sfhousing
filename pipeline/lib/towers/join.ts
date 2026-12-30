// A shape's solids as one mesh: joined into one closed solid with manifold-3d, or, for a landmark
// that is not joined, set side by side; the joined one is then cleaned. Pipeline only: nothing
// under src/ imports the library.
import Module from 'manifold-3d';
import { LEAST_VOLUME_M3 } from './check.js';
import type { ShapeFile } from './shape.js';
import { cutMeshes, solidMeshes, type CutMesh, type LocalMesh } from './solids.js';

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

/** How many solids the cuts take away, those of their own cuts too. */
const awayCount = (cuts: readonly CutMesh[]): number =>
  cuts.reduce((sum, { away, cuts: inner }) => sum + away.length + awayCount(inner), 0);

/** A cut that cannot be drawn. */
export interface BadCut {
  /** What is wrong with it, by its name. */
  line: string;
  /** The items it is in, the same for each copy of one cut. */
  items: string[];
}

/** Thrown for a shape with bad cuts: it holds them all, and its message tells the first. */
export class BadCuts extends Error {
  constructor(readonly cuts: readonly BadCut[]) {
    super(cuts[0].line);
  }
}

/** What is wrong with a cut that made `left` of the solid; null when it is good. */
function cutFault(solid: Solid, left: Solid, isCutBefore: () => boolean): string | null {
  if (left.status() !== 'NoError') return `cannot be made: ${left.status()}`;
  const leftM3 = left.volume();
  if (!(leftM3 >= LEAST_VOLUME_M3)) return 'leaves nothing';
  const takenM3 = solid.volume() - leftM3;
  if (takenM3 >= LEAST_VOLUME_M3) return null;
  // to four places, and never rounded up to the limit it is under
  const m3 = Math.min(Math.round(takenM3 * 1e4) / 1e4 + 0, LEAST_VOLUME_M3 - 1e-4);
  const after = isCutBefore() ? ' after the cuts before it' : '';
  return `takes away ${m3} m3${after}, ${LEAST_VOLUME_M3} at least`;
}

/**
 * The solids joined into one closed mesh, their hidden faces gone. Those with a cut are joined by
 * themselves and cut, and go into the join as one, in the place of the first of them. A triangle keeps
 * the curved group of the one it was cut from, numbered on from solid to solid, those cut away after
 * the others. Nothing is cleaned: a flat face keeps the corners the cuts gave it. Throws when the
 * library cannot join them, and `BadCuts` when a cut takes away next to nothing or leaves nothing: a
 * bad cut is left out while the others are tried, so that all are told.
 */
export async function joinSolids(
  solids: LocalMesh[],
  cuts: readonly CutMesh[] = []
): Promise<LocalMesh> {
  if (!solids.length) throw new Error('no solids to join');
  const wasm = await loadLibrary();
  const firstId = wasm.Manifold.reserveIDs(solids.length + awayCount(cuts));
  const owned: Solid[] = [];
  /** Each mesh that is made a solid; its number from `firstId` on is the solid's id. */
  const all: LocalMesh[] = [];
  const bad: BadCut[] = [];
  const solidOf = (mesh: LocalMesh): Solid => {
    const id = firstId + all.length;
    all.push(mesh);
    const { positions, indices } = mesh;
    const made = new wasm.Manifold(
      new wasm.Mesh64({
        numProp: 3,
        vertProperties: positions,
        triVerts: indices,
        runIndex: Uint32Array.from([0, indices.length]),
        runOriginalID: Uint32Array.from([id]),
        // a face of its own for each triangle: the join gives it back as the triangle's number
        faceID: Uint32Array.from({ length: indices.length / 3 }, (_, t) => t)
      })
    );
    owned.push(made);
    return made;
  };
  const union = (parts: Solid[]): Solid => {
    const joined = wasm.Manifold.union(parts);
    owned.push(joined);
    if (joined.status() !== 'NoError' || joined.isEmpty())
      throw new Error(`the solids do not join: ${joined.status()}`);
    return joined;
  };
  /** The solids to join: each by itself, or those of a cut as one. */
  const partsOf = (meshes: readonly LocalMesh[], cutsOf: readonly CutMesh[]): Solid[] => {
    const parts: (Solid | null)[] = meshes.map(solidOf);
    /** The places in `parts` of what has been cut. */
    const cutAt = new Set<number>();
    for (const { name, first, count, away, cuts: inner } of cutsOf) {
      const [whole, cutter] = [
        parts.slice(first, first + count).filter((part) => part !== null),
        partsOf(
          away.map(({ mesh }) => mesh),
          inner
        )
      ].map((some) => (some.length === 1 ? some[0] : union(some)));
      const left = wasm.Manifold.difference(whole, cutter);
      owned.push(left);
      const isCutBefore = () => [...cutAt].some((at) => at >= first && at < first + count);
      const fault = cutFault(whole, left, isCutBefore);
      if (fault) bad.push({ line: `${name}: the cut ${fault}`, items: away[0].items ?? [name] });
      else cutAt.add(first);
      parts.fill(null, first, first + count);
      parts[first] = fault ? whole : left;
    }
    return parts.filter((part) => part !== null);
  };
  try {
    const parts = partsOf(solids, cuts);
    if (bad.length) throw new BadCuts(bad);
    const out = union(parts).getMesh64();
    const starts = groupStarts(all);
    const groups = new Uint32Array(out.triVerts.length / 3);
    for (let run = 0; run < out.runOriginalID.length; run++) {
      const of = out.runOriginalID[run] - firstId;
      for (let t = out.runIndex[run] / 3; t < out.runIndex[run + 1] / 3; t++)
        groups[t] = groupIn(all[of].groups[out.faceID[t]], starts[of]);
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
  if (file.join === false) return concatSolids(solids); // such a file has no cuts
  return cleanFaces(await joinSolids(solids, cutMeshes(file.shape)));
}
