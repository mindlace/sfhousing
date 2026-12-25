/**
 * The widths decks are drawn at. The measured ones jump by up to 24 m from one station to the next:
 * at a crossing, a sign or a neighbour, the cloud's points run on past the deck's own edge. Here
 * each side is straightened; the locked lines keep what was measured, and only `landDecks` calls
 * this, so nothing here is in the decks' own key.
 */
import type { DeckPaint } from '../../../src/lib/data/decks-codec';
import { DECKS } from '../../decks-config';
import type { DeckLine } from './artifact';
import { eastNorthM } from './polyline';

/** Apart from DECKS, which is hashed into the locked artifact: these change only the drawing. */
export const SIDES = {
  /**
   * A flare or a notch shorter than this goes: longer than a street crossed is wide. 20 to 80 m
   * leave about as many jumps and gaps; 60 and more cut and add more real width.
   */
  shortM: 40,
  /** The most a side moves for each metre along: what a lane's taper looks like from the air. */
  taper: 0.2,
  /** Two decks touch when their sides leave no more than this between them: widths' own error. */
  touchM: 0.5,
  /** And when their tops are no farther apart: a slab's thickness, so nothing shows between. */
  levelM: 1.5,
  /** The cosine up to which two lines run side by side, as heights.py has it. */
  parallel: 0.9,
  /** One road crosses another, and does not run beside it, below this cosine: 45 degrees. */
  crossing: 0.7,
  /** A slab this much over a road hides its paint; more than `hidesToM` over, it is a bridge. */
  hidesFromM: 0.1,
  hidesToM: 1.6,
  /** heights.py halves the way to a deck that starts at the same place: no side is this narrow. */
  noSideM: 0.5,
  /**
   * Half the road with its casing at zoom 18, metres. Farther out the map widens the slab to its
   * paint, and nearer the paint is narrower.
   */
  paintM: { highway: 3.3, major: 1.8, link: 1.7, minor: 1.6, service: 1.2, rail: 1.1, path: 0.6 }
} as const satisfies Record<string, number | Record<DeckPaint, number>>;

/** From one place where a side is looked at to the next, at most. */
const STEP_M = 1;
/** Farther than twice the widest side measured: no two decks touch across more. */
const REACH_M = 50;
/** A line that ends this near another's, along and up, starts from it. */
const MEETS_M = 0.8;

type Station = DeckLine['stations'][number];
type Vector = [x: number, y: number];

/** A place on a line, one every step. */
interface Place {
  line: number;
  at: Vector;
  way: Vector;
  topM: number;
  /** To the left and to the right. */
  sides: [number, number];
}
interface Profile {
  stepM: number;
  /** Each station's metres along. */
  alongM: number[];
  places: Place[];
}

const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vector, b: Vector) => a[0] * b[1] - a[1] * b[0];
const mix = (a: number, b: number, share: number) => a + share * (b - a);

/** The stretch between stations that holds `m`, by its end, and how far along it that is. */
function stretchAt(alongM: readonly number[], m: number): [end: number, share: number] {
  const found = alongM.findIndex((v, i) => i > 0 && v >= m);
  const end = found < 0 ? alongM.length - 1 : found;
  const lengthM = alongM[end] - alongM[end - 1];
  return [end, lengthM > 0 ? Math.min(1, (m - alongM[end - 1]) / lengthM) : 0];
}

/** The widths to read a line by: at an end where another deck starts, its neighbour's. */
function widthsOf({ stations }: DeckLine): [number, number][] {
  const widths = stations.map((s): [number, number] => [s[3], s[4]]);
  if (widths.length > 2)
    for (const [end, inside] of [
      [0, 1],
      [widths.length - 1, widths.length - 2]
    ])
      for (const side of [0, 1])
        if (widths[end][side] < SIDES.noSideM) widths[end][side] = widths[inside][side];
  return widths;
}

function profileOf(deck: DeckLine, line: number, origin: [number, number]): Profile {
  const at = deck.stations.map(([lng, lat]) => eastNorthM(origin, [lng, lat]));
  const alongM = [0];
  for (let i = 1; i < at.length; i++)
    alongM.push(alongM[i - 1] + Math.hypot(at[i][0] - at[i - 1][0], at[i][1] - at[i - 1][1]));
  const steps = Math.max(1, Math.ceil(alongM.at(-1)! / STEP_M));
  const stepM = alongM.at(-1)! / steps;
  const widths = widthsOf(deck);
  const places = Array.from({ length: steps + 1 }, (_, k): Place => {
    const [i, share] = stretchAt(alongM, k * stepM);
    const [a, b] = [at[i - 1], at[i]];
    const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return {
      line,
      at: [mix(a[0], b[0], share), mix(a[1], b[1], share)],
      way: [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM],
      topM: mix(deck.stations[i - 1][2], deck.stations[i][2], share),
      sides: [
        mix(widths[i - 1][0], widths[i][0], share),
        mix(widths[i - 1][1], widths[i][1], share)
      ]
    };
  });
  return { stepM, alongM, places };
}

/** Every line's places, by where they are. */
class PlaceIndex {
  readonly #cells = new Map<string, Place[]>();

  constructor(profiles: readonly Profile[]) {
    for (const place of profiles.flatMap((p) => p.places)) {
      const key = this.#key(place.at);
      const cell = this.#cells.get(key);
      if (cell) cell.push(place);
      else this.#cells.set(key, [place]);
    }
  }

  #key([x, y]: Vector, right = 0, up = 0): string {
    return `${Math.floor(x / REACH_M) + right},${Math.floor(y / REACH_M) + up}`;
  }

  /** The places of other lines within REACH_M, and some farther. */
  *near(place: Place): Generator<Place> {
    for (const right of [-1, 0, 1])
      for (const up of [-1, 0, 1])
        for (const other of this.#cells.get(this.#key(place.at, right, up)) ?? [])
          if (other.line !== place.line) yield other;
  }
}

/** What the decks round a line ask of each of its sides, a value a place. */
interface Asked {
  /** How far a side goes to keep touching the deck it touched; null where there is none. */
  touchM: (number | null)[];
  /** How far it goes before it hides another road. */
  mostM: number[];
}

/**
 * Two decks that touched meet where they did: each goes as much of the way to the other as it had
 * of the two widths. Crossed by a road, a deck is as wide as its kind; beside one, it stops at the
 * road's own edge.
 */
function askedOf(lines: readonly DeckLine[], profile: Profile, index: PlaceIndex): [Asked, Asked] {
  const asked = ([0, 1] as const).map((): Asked => ({
    touchM: profile.places.map(() => null),
    mostM: profile.places.map(() => Infinity)
  })) as [Asked, Asked];
  profile.places.forEach((place, k) => {
    const nearest = [Infinity, Infinity];
    const { paint } = lines[place.line];
    for (const other of index.near(place)) {
      const away: Vector = [other.at[0] - place.at[0], other.at[1] - place.at[1]];
      const ahead = dot(away, place.way);
      if (Math.abs(ahead) > STEP_M) continue;
      const over = place.topM - other.topM;
      const cosine = dot(other.way, place.way);
      const toLeft = cross(place.way, away);
      const deck = lines[other.line];
      // one with no slab of its own lies on this deck, and needs it
      if (!deck.slab) continue;
      if (deck.paint !== 'path' && over > SIDES.hidesFromM && over <= SIDES.hidesToM) {
        const side = toLeft > 0 ? 0 : 1;
        const isCrossed = Math.abs(cosine) < SIDES.crossing;
        const leastM = isCrossed ? DECKS.widthM[paint] / 2 : SIDES.paintM[paint];
        const mostM = Math.abs(toLeft) - Math.abs(cosine) * SIDES.paintM[deck.paint];
        if (Math.abs(toLeft) > SIDES.noSideM)
          asked[side].mostM[k] = Math.min(asked[side].mostM[k], Math.max(leastM, mostM));
      }
      const isBeside = Math.abs(cosine) >= SIDES.parallel;
      if (!isBeside || Math.abs(over) > SIDES.levelM || Math.abs(ahead) > 0.55 * STEP_M) continue;
      // straight to the side, from a place of the other that may be a little ahead
      const leftM = toLeft - (ahead * cross(place.way, other.way)) / cosine;
      const side = leftM > 0 ? 0 : 1;
      const apartM = Math.abs(leftM);
      if (apartM < SIDES.noSideM || apartM >= nearest[side]) continue;
      nearest[side] = apartM;
      const own = place.sides[side];
      const both = own + other.sides[cosine > 0 ? 1 - side : side];
      asked[side].touchM[k] = both >= apartM - SIDES.touchM ? (apartM * own) / both : null;
    }
  });
  return asked;
}

/** At each place the middle value of the `count` steps round it, or of the nearest that many. */
function medians(widths: readonly number[], count: number): number[] {
  const last = widths.length - 1;
  const steps = Math.min(count, last);
  let from = -1;
  let middle = 0;
  return widths.map((_, i) => {
    const start = Math.min(Math.max(0, i - (steps >> 1)), last - steps);
    if (start !== from) {
      from = start;
      const some = widths.slice(start, start + steps + 1).sort((a, b) => a - b);
      middle = some[some.length >> 1];
    }
    return middle;
  });
}

/** The narrowest that holds every width and moves no more than `rise` a step. */
function tapered(widths: readonly number[], rise: number): number[] {
  const out = [...widths];
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] - rise);
  for (let i = out.length - 2; i >= 0; i--) out[i] = Math.max(out[i], out[i + 1] - rise);
  return out;
}

const negated = (widths: readonly number[]) => widths.map((w) => -w);

/** Without what is wide for less than `steps`, and with no change faster than the taper. */
function withoutFlares(widths: readonly number[], steps: number, rise: number): number[] {
  const under = negated(tapered(negated(widths), rise));
  const span = Math.min(steps, widths.length - 1);
  const out = widths.map(() => -Infinity);
  for (let from = 0; from + span < widths.length; from++) {
    const stretch = under.slice(from, from + span + 1);
    const least = Math.min(...stretch);
    for (let i = from; i <= from + span; i++) out[i] = Math.max(out[i], least);
  }
  return tapered(out, rise);
}

const withoutNotches = (widths: readonly number[], steps: number, rise: number): number[] =>
  negated(withoutFlares(negated(widths), steps, rise));

/** A stretch by itself, or on past an end that lies on another deck as it was going. */
function straightened(
  widths: number[],
  [goesOnBefore, goesOnAfter]: [boolean, boolean],
  steps: number,
  rise: number
): number[] {
  const last = widths.length - 1;
  const more = Math.min(steps, last);
  const mirrored = (end: number, inwards: 1 | -1) =>
    Array.from({ length: more }, (_, i) => 2 * widths[end] - widths[end + inwards * (i + 1)]);
  const before = goesOnBefore ? mirrored(0, 1).reverse() : [];
  const whole = [...before, ...widths, ...(goesOnAfter ? mirrored(last, -1) : [])];
  // the middle value first: a flare beside a notch leaves neither
  const flat = withoutFlares(medians(whole, 2 * steps), steps, rise);
  return withoutNotches(flat, steps, rise).slice(before.length, before.length + widths.length);
}

/** One side of a line, a width a station. */
function sideOf(
  profile: Profile,
  side: 0 | 1,
  { touchM, mostM }: Asked,
  meets: [boolean, boolean],
  leastM: number
): number[] {
  const { stepM, alongM, places } = profile;
  const steps = Math.round(SIDES.shortM / (stepM || 1));
  const rise = SIDES.taper * stepM;
  const kept = touchM.map((w, k) => (w === null ? 0 : Math.min(w, mostM[k])));
  // Each stretch that touches no other deck. A short one that ends beside a deck it touches is no
  // wider than it was measured there: what is wider is a flare.
  for (let from = 0; from < places.length; from++) {
    if (touchM[from] !== null) continue;
    let to = from;
    while (to < places.length && touchM[to] === null) to++;
    const ends: [boolean, boolean] = [from === 0 && meets[0], to === places.length && meets[1]];
    const own = places.slice(from, to).map((p) => p.sides[side]);
    const beside = places
      .filter((_, k) => k === from - 1 || k === to)
      .map((place) => place.sides[side]);
    const widest = own.length <= steps && beside.length > 0 ? Math.max(...beside) : Infinity;
    straightened(own, ends, steps, rise).forEach((w, i) => {
      kept[from + i] = Math.min(w, widest, mostM[from + i]);
    });
    from = to;
  }
  const grown = (widths: number[], wider: number[]) =>
    widths.map((w, k) => Math.max(w, Math.min(wider[k], mostM[k])));
  const met = grown(kept, tapered(kept, rise));
  const whole = grown(met, withoutNotches(met, steps, rise));

  const atStations = (widths: number[]) =>
    alongM.map((m) => {
      const k = Math.min(places.length - 2, Math.floor(m / (stepM || 1)));
      return mix(widths[k], widths[k + 1], Math.min(1, m / (stepM || 1) - k));
    });
  const [drawn, least] = [atStations(whole), atStations(kept)];
  // Between two stations far apart a taper runs on too far: where that hides a road there is none.
  for (let k = 0; k < places.length; k++) {
    const [i, share] = stretchAt(alongM, k * stepM);
    if (mix(drawn[i - 1], drawn[i], share) <= mostM[k] + SIDES.hidesFromM) continue;
    const wider = drawn[i - 1] - least[i - 1] > drawn[i] - least[i] ? i - 1 : i;
    drawn[wider] = least[wider];
  }
  return drawn.map((w) => Math.round(10 * Math.max(w, leastM)) / 10);
}

const isFootbridge = ({ paint, stations }: DeckLine): boolean =>
  paint === 'path' && stations.every((s) => Math.max(s[3], s[4]) <= DECKS.widthM.path / 2);

/**
 * The lines with straight sides: no flare or notch shorter than SIDES.shortM, no change faster than
 * SIDES.taper, no side narrower than its road's paint. Decks that touched still do, up to where
 * they part, and none hides a road beside or across it that is a little lower. A side may step
 * where it goes on under or over the deck that leaves it there. Footbridges and lines with no slab
 * are left.
 */
export function straightSides(lines: readonly DeckLine[]): DeckLine[] {
  if (lines.length === 0) return [];
  const [lng, lat] = lines[0].stations[0];
  const profiles = lines.map((line, i) => profileOf(line, i, [lng, lat]));
  const index = new PlaceIndex(profiles);
  const meets = (place: Place): boolean =>
    [...index.near(place)].some(
      (o) =>
        lines[o.line].slab &&
        lines[o.line].paint !== 'path' &&
        Math.abs(o.topM - place.topM) <= MEETS_M &&
        Math.hypot(o.at[0] - place.at[0], o.at[1] - place.at[1]) <= MEETS_M
    );
  return lines.map((line, i) => {
    if (!line.slab || isFootbridge(line)) return line;
    const { places } = profiles[i];
    const asked = askedOf(lines, profiles[i], index);
    const ends: [boolean, boolean] = [meets(places[0]), meets(places.at(-1)!)];
    const leastM = SIDES.paintM[line.paint];
    const [left, right] = ([0, 1] as const).map((side) =>
      sideOf(profiles[i], side, asked[side], ends, leastM)
    );
    const stations = line.stations.map(([lng, lat, topM], k): Station => [
      lng,
      lat,
      topM,
      left[k],
      right[k]
    ]);
    return { ...line, stations };
  });
}
