// What a shape loses under z 0. The tiles hold no height below it, so a corner there is drawn at
// z 0. The foot of an upright wall only gets shorter, where nobody sees it; a slope is bent, and is
// lit as the face it was before.
import { fewOf, placeOf, type Fault } from '../lib/towers/check.js';
import type { LocalMesh, NamedMesh } from '../lib/towers/solids.js';
import {
  cross,
  distanceToSurface,
  minus,
  trianglesOf,
  type Corner
} from '../lib/towers/surface.js';

/** Metres a surface may be drawn off its place with no word on it: half of what a height is kept to. */
const MOST_OFF_M = 0.05;
/** Metres in plan between a fault's place and the slope that is its cause: a corner's rounding. */
const BESIDE_M = 0.1;

/** A face that is not drawn as it is, since it goes under z 0. */
interface Sunk {
  /** The solid it is of. */
  name: string;
  /** Its corners in plan. */
  plan: [Corner, Corner, Corner];
  lowest: Corner;
  /** Metres that raising its lowest corner to z 0 moves it, straight out of its face. */
  offM: number;
}

/** The faces of the joined shape that are bent, or lie flat under z 0 and face up. */
export function sunkFaces(mesh: LocalMesh, solids: readonly NamedMesh[]): Sunk[] {
  const surfaces = solids.map((solid) => ({ name: solid.name, faces: trianglesOf(solid.mesh) }));
  return trianglesOf(mesh).flatMap((triangle): Sunk[] => {
    const lowest = triangle.reduce((low, corner) => (corner[2] < low[2] ? corner : low));
    if (lowest[2] >= 0) return [];
    const [a, b, c] = triangle;
    const normal = cross(minus(b, a), minus(c, a));
    const up = normal[2] / (Math.hypot(...normal) || 1);
    // what faces down and is under the ground whole is not seen
    if (up < 0 && triangle.every(([, , z]) => z <= 0)) return [];
    const offM = -lowest[2] * Math.abs(up);
    if (offM < 1e-6) return [];
    const middle = [0, 1, 2].map((k) => (a[k] + b[k] + c[k]) / 3) as Corner;
    const { name } = surfaces
      .map((solid) => ({ name: solid.name, away: distanceToSurface(middle, solid.faces) }))
      .reduce((near, solid) => (solid.away < near.away ? solid : near));
    const plan = triangle.map(([x, y]) => [x, y, 0]) as Sunk['plan'];
    return [{ name, plan, lowest, offM }];
  });
}

/** What `placeOf` writes, in a fault about a face that is not lit as it lies. */
const LIT_OFF = /degrees off the face at x (\S+), y (\S+), z /;

/**
 * The faults with their cause named where it is a sunk face, and a note for each solid whose faces
 * are drawn off their place or make such a fault.
 */
export function tellSunk(
  sunk: readonly Sunk[],
  faults: Fault[]
): { faults: Fault[]; notes: string[] } {
  const blamed = new Set<string>();
  const told = faults.map((fault) => {
    const at = LIT_OFF.exec(fault.line);
    if (!at) return fault;
    const place: Corner = [Number(at[1]), Number(at[2]), 0];
    const cause = sunk.find(({ plan }) => distanceToSurface(place, [plan]) <= BESIDE_M);
    if (!cause) return fault;
    blamed.add(cause.name);
    const line = `${fault.line}, likely because ${cause.name} goes under z 0 there: see the note`;
    return { ...fault, line };
  });
  const deepest = new Map<string, Sunk>();
  for (const face of sunk) {
    if (face.offM <= MOST_OFF_M && !blamed.has(face.name)) continue;
    const before = deepest.get(face.name);
    if (!before || face.lowest[2] < before.lowest[2]) deepest.set(face.name, face);
  }
  const notes = fewOf(
    [...deepest.values()].sort((a, b) => a.lowest[2] - b.lowest[2]),
    ({ name, lowest }) =>
      `${name} goes ${(-lowest[2]).toFixed(2)} m under z 0, lowest at ${placeOf(lowest)}: the map ` +
      'holds nothing under z 0 and draws what is there at z 0, so a slope is bent. End it at z 0 ' +
      'or higher, and say in `guesses` how far it goes on'
  );
  return { faults: told, notes: notes.map(({ line }) => line) };
}
