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
const STEP_M = 1;
/** Heights of a slab's side looked along, as shares of it. */
const LEVELS = [0.02, 0.25, 0.5, 0.75, 0.98];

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

/** The open face nearest to a slab's edge and within a metre, of those that look its way. */
export function nearestFace(
  slabs: readonly PlacedDeck[],
  mesh: BridgeMesh,
  parts: readonly string[]
): EdgeFace | null {
  const runs = mesh.parts.filter(({ name }) => parts.includes(name));
  const ofParts = (index: number): boolean =>
    runs.some(({ from, count }) => index >= from && index < from + count);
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
            const apartM = surface.facing(at, out, ofParts);
            if (apartM < (nearest?.apartM ?? Infinity)) nearest = { apartM, at };
          }
        }
      }
    }
  return nearest;
}
