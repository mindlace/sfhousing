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

/** How far a road's middle, between its edges, may lie beside the bridge's axis. */
const ASIDE_M = 0.3;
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

/**
 * How wide a road of one deck is over `range` of u, from its middle to its edges, and how far that
 * middle lies beside the axis. The drawn line need not be the road's middle, so its two sides are
 * taken together.
 */
export function sidesOf(
  [deck]: readonly PlacedDeck[],
  { edge, range }: { edge: Pair; range: Pair }
): { leastM: number; mostM: number; asideM: number; fits: boolean } {
  const { places, leftM, rightM } = deck;
  const [from, to] = range;
  const vs = places.map(([, v]) => v);
  // to the left of the way it runs
  const left = places[places.length - 1][0] > places[0][0] ? 1 : -1;
  const stations = places.map(([u]) => u).filter((u) => u > from && u < to);
  const sides = [from, ...stations, to].map((u) => {
    const [v, toLeft, toRight] = [vs, leftM, rightM].map((values) => valueAt(deck, values, u));
    return {
      half: (toLeft + toRight) / 2,
      aside: Math.abs(v + (left * (toLeft - toRight)) / 2)
    };
  });
  const halves = sides.map(({ half }) => half);
  const [leastM, mostM] = [Math.min(...halves), Math.max(...halves)];
  const asideM = Math.max(...sides.map(({ aside }) => aside));
  const fits = leastM >= edge[0] - ROUNDING_M && mostM <= edge[1] + ROUNDING_M && asideM <= ASIDE_M;
  return { leastM, mostM, asideM, fits };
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
