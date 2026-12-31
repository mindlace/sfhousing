// The drawn bridge decks beside a bridge's model: the road the model is built to, and how near a
// truss's faces come to a slab's edges, where two faces in one place would flicker on the map.
import proj4 from 'proj4';
import type { Deck } from '../../src/lib/data/decks-codec';
import type { BridgeMesh, Pair } from '../../src/lib/map/bridges/parts';
import type { DrawnRoad, Frame } from './bridge';
import { Surface } from './fit';

/** A deck's stations in the bridge's own frame, u along it and v to its left. */
export type PlacedDeck = Pick<Deck, 'topM' | 'leftM' | 'rightM'> & {
  places: Pair[];
};

/** `DECK_THICK_M` of src/lib/map/decks/build.ts, which only the app can import. */
const SLAB_M = 1.5;
const STEP_M = 1;
/** Heights of a slab's side looked along, as shares of it. */
const LEVELS = [0.02, 0.25, 0.5, 0.75, 0.98];

/** The sides are stored as float32. */
const ROUNDING_M = 1e-3;

export function placed({ lng, lat, topM, leftM, rightM }: Deck, frame: Frame): PlacedDeck {
  const [lng0, lat0] = frame.at;
  const toMetres = proj4(`+proj=aeqd +lat_0=${lat0} +lon_0=${lng0} +ellps=WGS84`);
  const turn = (frame.turnDeg * Math.PI) / 180;
  const places = Array.from(lng, (degrees, i): Pair => {
    const [x, y] = toMetres.forward([degrees, lat[i]]);
    return [x * Math.cos(turn) + y * Math.sin(turn), -x * Math.sin(turn) + y * Math.cos(turn)];
  });
  return { places, topM, leftM, rightM };
}

/** The decks of a road among a structure's; it must be drawn as it was. */
export function roadDecks(
  decks: readonly Deck[],
  { name, holds, count }: Pick<DrawnRoad, 'name' | 'holds' | 'count'>
): Deck[] {
  const own = decks.filter(holds);
  if (own.length !== count) throw new Error(`the ${name} has ${own.length} decks, not ${count}`);
  return own;
}

/** What stands in `values` for each station of a deck, where it passes u; NaN where it does not. */
function valueAt({ places }: PlacedDeck, values: ArrayLike<number>, u: number): number {
  for (let i = 1; i < places.length; i++) {
    const [from, to] = [places[i - 1][0], places[i][0]];
    if (u < Math.min(from, to) || u > Math.max(from, to) || from === to) continue;
    return values[i - 1] + ((values[i] - values[i - 1]) * (u - from)) / (to - from);
  }
  return NaN;
}

/** How far the mean height of some decks side by side is off `z` at u. */
function offAt(decks: readonly PlacedDeck[], z: number, u: number): number {
  const tops = decks.map((deck) => valueAt(deck, deck.topM, u));
  const offM = Math.abs(tops.reduce((sum, top) => sum + top, 0) / tops.length - z);
  if (Number.isNaN(offM)) throw new Error(`a deck of the road does not reach u ${u}`);
  return offM;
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
    const offM = offAt(carriageways, roadZ(u), u);
    if (offM > most.offM) most = { offM, u };
  }
  return most;
}

/** The readings (u, z) that a road is more than `offM` off. */
export const offReadings = (
  carriageways: readonly PlacedDeck[],
  readings: readonly Pair[],
  offM: number
): { offM: number; u: number }[] =>
  readings
    .map(([u, z]) => ({ offM: offAt(carriageways, z, u), u }))
    .filter((reading) => reading.offM > offM);

/** The least and most from the bridge's axis to a road's edge, on each side of it. */
export interface RoadEdges {
  toLeft: Pair;
  toRight: Pair;
  fits: boolean;
}

/**
 * How far the edges of a road of one deck lie from the axis, at each of its stations over `range`
 * of u and at the ends of that; each side by itself. Left is as one looks along u.
 */
export function edgesOf(
  [deck]: readonly PlacedDeck[],
  { edge, range }: { edge: Pair; range: Pair }
): RoadEdges {
  const { places, leftM, rightM } = deck;
  const [from, to] = range;
  // a deck may run the other way than u
  const back = places[places.length - 1][0] < places[0][0];
  const [left, right] = back ? [rightM, leftM] : [leftM, rightM];
  const stations = places.map(([u]) => u).filter((u) => u > from && u < to);
  const reach = (offs: readonly number[]): Pair => {
    const values = [from, ...stations, to].map((u) => valueAt(deck, offs, u));
    return [Math.min(...values), Math.max(...values)];
  };
  const toLeft = reach(places.map(([, v], i) => left[i] + v));
  const toRight = reach(places.map(([, v], i) => right[i] - v));
  const fits = [toLeft, toRight].every(
    ([least, most]) => least >= edge[0] - ROUNDING_M && most <= edge[1] + ROUNDING_M
  );
  return { toLeft, toRight, fits };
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
