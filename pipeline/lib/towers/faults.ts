// What a hand-made tower may not have, whatever its scores: the limits `scripts/assay try` and
// the towers-files tests both hold every shape to. Each fault is a line that says what is wrong, where
// in the file's frame, and which solids are there.
import { GRID_EXTENT, gridTileOf, tileUnitMetres } from '../../../src/lib/data/mesh-grid.js';
import { solidEdgeUse, type SolidMesh } from '../../../src/lib/solids/piece.js';
import type { Duck } from '../duck.js';
import { signedVolume6 } from '../solids/assemble.js';
import { createCutter } from '../solids/cut.js';
import type { LocalFit } from '../solids/fitted.js';
import { lotsOf } from '../solids/read.js';
import { fewOf, NAMED, oneFault, placeOf, type Fault } from './check.js';
import { facesOf } from './join.js';
import { modelBuilding, modelFit, modelLngLat, ringsOnGrid } from './pieces.js';
import type { ShapeFile } from './shape.js';
import type { TowerSite } from './site.js';
import type { LocalMesh, NamedMesh } from './solids.js';
import {
  againstFaces,
  distanceToSurface,
  foldedTriangles,
  furthestCorner,
  movedDeeper,
  pieceArea,
  shortestEdge,
  storedNormalsOff,
  trianglesOf,
  volume,
  type Corner
} from './surface.js';

// The limits, each with what it protects. None is a file's own: a new tower meets the same ones.

/** The share of its volume cleaning may change. Protects the shape as a whole. */
const MOST_VOLUME_SHARE = 0.0005;
/**
 * Metres: how thick a skin cleaning may take off or lay on, its own tolerance. Protects the walls'
 * places. It is also the narrowest triangle whose direction is held to a face: one thinner can turn
 * without the surface moving more than that.
 */
const TOLERANCE_M = 0.005;
/**
 * Metres a cleaned corner may stand off the joined surface. More than the tolerance, as two faces
 * that meet at a sharp angle carry their corner along the edge when one moves. Protects against a
 * flap, a face folded out into the air: it has no thickness, so no volume tells of it.
 */
const MOST_CORNER_M = 0.02;
/** Metres between two corners, half what cleaning joins: nearer, a triangle has no side to face by. */
const LEAST_EDGE_M = 0.0005;
/**
 * Square metres a face may gain: 2 mm out all round it, or this much however short its outline.
 * Protects against one triangle laid over another, which draws a face twice; a tall face honestly
 * gains more than a low one when its edges move by the tolerance.
 */
const MOST_OUT_M = 0.002;
const LEAST_ADDED_M2 = 0.1;
/**
 * Metres: the widest a triangle that rounding folded over can be. Each corner moves by half a step
 * each way and half a decimetre, 0.097 m, so two of them pass each other by 0.195 at most. Protects
 * against a fold that rounding did not make.
 */
const WIDEST_FOLD_M = 0.2;
/**
 * The share of a tower's surface that may be wound against the normal it is lit by. The map does
 * not draw such a triangle from outside, and the ones it folds over fill the place in their own
 * shade. Protects against a face lit as another where it would show, and against `unfold` lost.
 */
const MOST_FOLDED_SHARE = 0.001;
/** Degrees a stored normal may be off the unrounded face under it. Protects the light. */
export const MOST_NORMAL_OFF = 1;

/** Metres from a fault within which a solid is named. */
const BESIDE_M = 0.03;

/** The place, and the solids whose surface passes by it or, with none so near, the nearest one. */
function placeAmong(solids: readonly NamedMesh[], at: Corner): string {
  const near = solids
    .map(({ name, mesh }) => ({ name, away: distanceToSurface(at, trianglesOf(mesh)) }))
    .sort((a, b) => a.away - b.away);
  const names = [...new Set(near.filter((s, i) => !i || s.away <= BESIDE_M).map((s) => s.name))];
  const more = names.length > NAMED ? ` and ${names.length - NAMED} more` : '';
  return `${placeOf(at)} (${names.slice(0, NAMED).join(' | ')}${more})`;
}

/**
 * What cleaning did to the joined mesh that it may not: it takes corners away and leaves the
 * surface where it was. It fails where two solids nearly meet, a few millimetres apart or at a
 * slight angle.
 */
export async function cleaningFaults(
  solids: readonly NamedMesh[],
  joined: LocalMesh,
  cleaned: LocalMesh
): Promise<Fault[]> {
  const at = (place: Corner) => placeAmong(solids, place);
  const faults: Fault[] = [];
  const share = volume(cleaned) / volume(joined) - 1;
  if (!(Math.abs(share) < MOST_VOLUME_SHARE))
    faults.push(
      oneFault(
        `cleaning changes the volume by ${(100 * share).toFixed(3)}%, ${100 * MOST_VOLUME_SHARE}% at most`
      )
    );
  // a joined corner can stand further off where a wedge or a gap thinner than the tolerance was
  // closed: the slow look tells
  if (furthestCorner(joined, cleaned).awayM > TOLERANCE_M) {
    const deep = await movedDeeper(cleaned, joined, TOLERANCE_M);
    faults.push(
      ...fewOf(
        deep,
        (p) => `cleaning moves the surface by over ${1000 * TOLERANCE_M} mm at ${at(p)}`
      )
    );
  }
  const corner = furthestCorner(cleaned, joined);
  if (corner.awayM > MOST_CORNER_M)
    faults.push(
      oneFault(
        `cleaning moves a corner ${corner.awayM.toFixed(3)} m off the surface, ${MOST_CORNER_M} at most, at ${at(corner.at)}`
      )
    );
  const shortest = shortestEdge(cleaned);
  if (shortest.lengthM <= LEAST_EDGE_M)
    faults.push(
      oneFault(`two corners ${shortest.lengthM.toFixed(5)} m apart at ${at(shortest.at)}`)
    );
  const { turned, faces } = againstFaces(cleaned, joined, facesOf(joined), TOLERANCE_M);
  faults.push(
    ...fewOf(
      turned,
      (t) => `cleaning turns ${t.areaM2.toFixed(2)} m2 away from every face at ${at(t.at)}`
    )
  );
  const over = faces
    .filter((f) => f.addedM2 > Math.max(LEAST_ADDED_M2, MOST_OUT_M * f.outlineM))
    .sort((a, b) => b.addedM2 - a.addedM2);
  faults.push(
    ...fewOf(over, (f) => `cleaning adds ${f.addedM2.toFixed(2)} m2 to the face at ${at(f.at)}`)
  );
  return faults;
}

/**
 * A file's mesh on its lots: what the map would draw, and what from. The contest and `support` are
 * left out, as for an accepted file: a later score may draw it.
 */
export async function onLots(db: Duck, file: ShapeFile, mesh: LocalMesh, site: TowerSite) {
  const { footprint, neighbours } = site;
  const [ownRings, ...theirs] = await ringsOnGrid(db, [
    footprint,
    ...neighbours.map((n) => n.rings)
  ]);
  const lots = await lotsOf(db, file.bid, file.bid);
  const whole = modelFit(mesh, await modelLngLat(db, mesh, file.frame));
  const cutter = await createCutter();
  /** The pieces before they are rounded; the whole model on one lot. */
  const cuts: (LocalFit | null)[] = [];
  const built = modelBuilding({
    file: { ...file, accepted: file.accepted ?? 'whatever its scores' },
    fit: whole,
    lots: new Map([...lots].map(([id, polygons]) => [id, polygons.flat()])),
    footprint: ownRings,
    neighbours: neighbours.map(({ bid }, i) => ({ bid, rings: theirs[i] })),
    cutter: (fit, region) => {
      cuts.push(cutter(fit, region));
      return cuts[cuts.length - 1];
    }
  });
  if (!cuts.length) cuts.push(whole);
  return { built, cuts, whole };
}

/**
 * Triangles lit as a roof or a floor that carry a wall's gradient. A curved wall's are not asked:
 * their normals differ, and the shader lets the gradient go where such a wall lies level.
 */
function gradedLevels(m: SolidMesh): number {
  let graded = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const corners = [...m.indices.subarray(t, t + 3)];
    const isLevel = Math.abs(m.normals[3 * corners[0] + 2]) > 95; // well under 45 degrees
    const isFlat = corners.every((v) =>
      [0, 1, 2].every((k) => m.normals[3 * v + k] === m.normals[3 * corners[0] + k])
    );
    if (isLevel && isFlat && corners.some((v) => m.gradient[v] !== 255)) graded++;
  }
  return graded;
}

/** Triangles whose corners are on one line. */
export function flatTriangles(m: SolidMesh): number {
  let flat = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = m.indices.subarray(t, t + 3);
    const u = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
    const w = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (cross.every((v) => v === 0)) flat++;
  }
  return flat;
}

/** Turns a place in metres about a fit's corner, y north, into the frame the mesh is in. */
function intoFrame(mesh: LocalMesh, fit: LocalFit, unit: number): (at: Corner) => Corner {
  const from = (v: number) => [fit.x[v] * unit, -fit.y[v] * unit];
  const to = (v: number) => [mesh.positions[3 * v], mesh.positions[3 * v + 1]];
  // the frame is turned and moved: two corners far apart in plan give both
  let far = 0;
  const apart = (v: number) => Math.hypot(from(v)[0] - from(0)[0], from(v)[1] - from(0)[1]);
  for (let v = 1; v < fit.x.length; v++) if (apart(v) > apart(far)) far = v;
  const angleOf = (of: typeof from) => Math.atan2(of(far)[1] - of(0)[1], of(far)[0] - of(0)[0]);
  const turn = angleOf(to) - angleOf(from);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return ([x, y, z]) => {
    const [dx, dy] = [x - from(0)[0], y - from(0)[1]];
    return [to(0)[0] + dx * cos - dy * sin, to(0)[1] + dx * sin + dy * cos, z];
  };
}

/**
 * What is wrong with the pieces the map would draw, once cut by lot and rounded to its grid. `lots`
 * are the file's own.
 */
export function pieceFaults(
  lots: readonly string[],
  solids: readonly NamedMesh[],
  mesh: LocalMesh,
  { built, cuts, whole }: Awaited<ReturnType<typeof onLots>>
): Fault[] {
  if ('fallback' in built) return [oneFault(`${built.fallback}: ${built.why}`)];
  const unit = tileUnitMetres(15, gridTileOf(whole.x0, whole.y0, 15)[1], GRID_EXTENT);
  const toFrame = intoFrame(mesh, whole, unit);
  const at = (place: Corner) => placeAmong(solids, toFrame(place));
  const faults: Fault[] = [];
  const [drawnOn, says] = [[...built.pieces.keys()], lots].map((l) => l.toSorted().join(', '));
  if (drawnOn !== says)
    faults.push(oneFault(`the building is on lots ${drawnOn}, the file says ${says}`));
  let [foldedM2, areaM2] = [0, 0];
  for (const [i, [lot, piece]] of [...built.pieces].entries()) {
    if (!piece.indices.length) continue;
    const cut = cuts[i]!;
    const { open } = solidEdgeUse(piece);
    if (open) faults.push(oneFault(`the piece on lot ${lot} has ${open} open edges`));
    if (!(signedVolume6(piece) > 0)) faults.push(oneFault(`the piece on lot ${lot} is inside out`));
    const flat = flatTriangles(piece);
    if (flat) faults.push(oneFault(`the piece on lot ${lot} has ${flat} triangles with no area`));
    const graded = gradedLevels(piece);
    if (graded)
      faults.push(oneFault(`the piece on lot ${lot} has ${graded} level triangles lit as walls`));
    const off = storedNormalsOff(piece, cut, unit).filter((n) => n.degrees > MOST_NORMAL_OFF);
    faults.push(
      ...fewOf(
        off,
        (n) =>
          `${n.areaM2.toFixed(2)} m2 lit ${n.degrees.toFixed(1)} degrees off the face at ${at(n.at)}`
      )
    );
    const folded = foldedTriangles(piece, cut, unit);
    faults.push(
      ...fewOf(
        folded.filter((t) => t.widthM > WIDEST_FOLD_M),
        (t) => `a triangle ${t.widthM.toFixed(2)} m wide folded over at ${at(t.at)}`
      )
    );
    foldedM2 += folded.reduce((sum, t) => sum + t.areaM2, 0);
    areaM2 += pieceArea(piece, cut, unit);
  }
  if (!(foldedM2 / areaM2 <= MOST_FOLDED_SHARE))
    faults.push(
      oneFault(
        `${((100 * foldedM2) / areaM2).toFixed(2)}% of the surface folded over, ${100 * MOST_FOLDED_SHARE}% at most`
      )
    );
  return faults;
}
