// The drawn bridge decks beside a bridge's model: the road the model is built to, and how near a
// truss's faces come to a slab's edges, where two faces in one place would flicker on the map.
import proj4 from 'proj4';
import type { Deck } from '../../src/lib/data/decks-codec';
import type { BridgeMesh, Pair } from '../../src/lib/map/bridges/parts';
import { Surface } from './fit';

/** A deck's stations in the bridge's own frame, u along it and v to the west. */
export type PlacedDeck = Pick<Deck, 'topM' | 'leftM' | 'rightM'> & {
  places: Pair[];
};

/** `DECK_THICK_M` of src/lib/map/decks/build.ts, which only the app can import. */
const SLAB_M = 1.5;
/** How far from an edge a face is looked for. */
const LOOK_M = 1;
const STEP_M = 1;
/** Heights of a slab's side looked along, as shares of it. */
const LEVELS = [0.02, 0.25, 0.5, 0.75, 0.98];
/** How far off its face a place is asked whether it is inside the model, and so not seen. */
const OFF_FACE_M = 0.01;
/** A face and an edge that look the same way, by the cosine between them. */
const SAME_WAY = 0.9;

// GG "Frame"
const toMetres = proj4('+proj=aeqd +lat_0=37.8197541 +lon_0=-122.4785486 +ellps=WGS84');
const TURN = (95.2947 * Math.PI) / 180;

export function placed({ lng, lat, topM, leftM, rightM }: Deck): PlacedDeck {
  const places = Array.from(lng, (degrees, i): Pair => {
    const [x, y] = toMetres.forward([degrees, lat[i]]);
    return [x * Math.cos(TURN) + y * Math.sin(TURN), -x * Math.sin(TURN) + y * Math.cos(TURN)];
  });
  return { places, topM, leftM, rightM };
}

/** The height of a deck where it passes u; NaN where it does not. */
function topAt({ places, topM }: PlacedDeck, u: number): number {
  for (let i = 1; i < places.length; i++) {
    const [from, to] = [places[i - 1][0], places[i][0]];
    if (u < Math.min(from, to) || u > Math.max(from, to) || from === to) continue;
    return topM[i - 1] + ((topM[i] - topM[i - 1]) * (u - from)) / (to - from);
  }
  return NaN;
}

/** The most that a road's height is off the mean of the carriageways, every `stepM` of u. */
export function roadOff(
  carriageways: readonly PlacedDeck[],
  roadZ: (u: number) => number,
  [from, to]: Pair,
  stepM: number
): { offM: number; u: number } {
  let most = { offM: 0, u: from };
  for (let u = from; u <= to; u += stepM) {
    const tops = carriageways.map((deck) => topAt(deck, u));
    const offM = Math.abs(tops.reduce((sum, z) => sum + z, 0) / tops.length - roadZ(u));
    if (Number.isNaN(offM)) throw new Error(`no two carriageways at u ${u}`);
    if (offM > most.offM) most = { offM, u };
  }
  return most;
}

interface EdgeFace {
  apartM: number;
  /** The place on the edge, and its height. */
  at: [u: number, v: number, z: number];
}

/** The open face nearest to a slab's edge, level and square to it, of those that look its way. */
export function nearestFace(
  slabs: readonly PlacedDeck[],
  mesh: BridgeMesh,
  parts: readonly string[]
): EdgeFace | null {
  const triangles = facesByU(mesh, parts);
  const surface = new Surface(mesh);
  let nearest: EdgeFace | null = null;
  for (const { places, topM, leftM, rightM } of slabs)
    for (let i = 1; i < places.length; i++) {
      const [[u0, v0], [u1, v1]] = [places[i - 1], places[i]];
      const long = Math.hypot(u1 - u0, v1 - v0);
      if (long < 1e-6) continue;
      // to the left of the way the deck runs
      const left: Pair = [-(v1 - v0) / long, (u1 - u0) / long];
      const count = Math.ceil(long / STEP_M);
      for (let k = 0; k <= count; k++) {
        const share = k / count;
        const mix = (a: number, b: number): number => a + (b - a) * share;
        const top = mix(topM[i - 1], topM[i]);
        for (const [side, widths] of [
          [1, leftM],
          [-1, rightM]
        ] as const) {
          const out: Pair = [side * left[0], side * left[1]];
          const wide = mix(widths[i - 1], widths[i]);
          const [u, v] = [mix(u0, u1) + out[0] * wide, mix(v0, v1) + out[1] * wide];
          for (const level of LEVELS) {
            const at: [number, number, number] = [u, v, top - SLAB_M * level];
            for (const face of triangles.get(Math.floor(u)) ?? []) {
              const far = alongTo(face, at, out);
              const apartM = Math.abs(far);
              if (apartM > LOOK_M || apartM >= (nearest?.apartM ?? Infinity)) continue;
              const off = far + OFF_FACE_M;
              if (!surface.inside(u + off * out[0], v + off * out[1], at[2]))
                nearest = { apartM, at };
            }
          }
        }
      }
    }
  return nearest;
}

type Face = readonly (readonly [number, number, number])[];

/** The parts' triangles by the metres of u they are within `LOOK_M` of. */
function facesByU(mesh: BridgeMesh, parts: readonly string[]): Map<number, Face[]> {
  const byU = new Map<number, Face[]>();
  for (const { name, from, count } of mesh.parts) {
    if (!parts.includes(name)) continue;
    for (let i = from; i < from + count; i += 3) {
      const face: Face = [0, 1, 2].map((c) => {
        const at = mesh.indices[i + c] * 3;
        return [mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]] as const;
      });
      const us = face.map(([u]) => u);
      const last = Math.floor(Math.max(...us) + LOOK_M);
      for (let u = Math.floor(Math.min(...us) - LOOK_M); u <= last; u++) {
        const here = byU.get(u);
        if (here) here.push(face);
        else byU.set(u, [face]);
      }
    }
  }
  return byU;
}

/** How far along the level way `out` a face is from a place; infinite where it is not on it. */
function alongTo([a, b, c]: Face, at: readonly number[], out: Pair): number {
  const [e, f] = [b, c].map((corner) => corner.map((x, axis) => x - a[axis]));
  const normal = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
  const facing = normal[0] * out[0] + normal[1] * out[1];
  if (facing < SAME_WAY * Math.hypot(...normal) || facing === 0) return Infinity;
  const [pu, pv, pz] = at.map((x, axis) => x - a[axis]);
  const far = (pu * normal[0] + pv * normal[1] + pz * normal[2]) / -facing;
  const hit = [pu + far * out[0], pv + far * out[1], pz];
  // where on the triangle, by the areas of its parts
  const share = (p: readonly number[], q: readonly number[]): number =>
    ((p[1] * q[2] - p[2] * q[1]) * normal[0] +
      (p[2] * q[0] - p[0] * q[2]) * normal[1] +
      (p[0] * q[1] - p[1] * q[0]) * normal[2]) /
    (normal[0] ** 2 + normal[1] ** 2 + normal[2] ** 2);
  const [toC, toB] = [share(e, hit), share(hit, f)];
  return toC >= 0 && toB >= 0 && toC + toB <= 1 ? far : Infinity;
}
