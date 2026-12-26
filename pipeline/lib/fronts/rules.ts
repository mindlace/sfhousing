// From readings and guesses to one front record a house: which types a year allows, which houses
// stand in a row and share a type, what is drawn by likelihood, and what fills the fields
// (docs/superpowers/specs/2026-12-24-house-fronts-design.html, "Give each house a front record").
import { createHash } from 'node:crypto';
import type { Pt } from '../../../src/lib/solids/rings.js';
import { FRONTS, FRONT_TYPES, FRONT_TYPE_YEARS } from '../../fronts-config.js';
import { trainingType, type House } from './houses.js';
import type { FieldGuess } from './python.js';
import type { FrontRecord, FrontType } from './record.js';
import type { StreetSide } from './sides.js';

/** The types a guess may pick for a house of this year, in the order of FRONT_TYPES. */
export function typesOpen(year: number | null): FrontType[] {
  if (year === null) return [...FRONT_TYPES];
  const { first, last, after } = FRONTS.years;
  if (year > last) return [...after];
  const at = Math.max(year, first);
  return FRONT_TYPES.filter((t) => FRONT_TYPE_YEARS[t][0] <= at && at <= FRONT_TYPE_YEARS[t][1]);
}

/** In [0, 1), fixed by the text: the first 6 bytes of its sha256. */
export function drawOf(lot: string, salt: string): number {
  return createHash('sha256').update(`${lot} ${salt}`).digest().readUIntBE(0, 6) / 2 ** 48;
}

/**
 * The item a draw falls on, each as wide as its weight; the last one with any if rounding runs
 * over.
 */
function pick<T>(items: readonly (readonly [T, number])[], draw: number): T {
  let left = draw * items.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [item, weight] of items) {
    left -= weight;
    if (left < 0) return item;
  }
  return items.findLast(([, weight]) => weight > 0)![0];
}

/** A house with its front line and the way along it, to the right as seen from the street. */
interface Placed {
  house: House;
  side: StreetSide;
  right: Pt;
}

/** How far `to` starts from where `from` ends: along the street, and in depth. */
function step(from: Placed, to: Placed): { along: number; depth: number } {
  const [dx, dy] = [to.side.a[0] - from.side.b[0], to.side.a[1] - from.side.b[1]];
  const [rx, ry] = from.right;
  return { along: dx * rx + dy * ry, depth: Math.abs(dy * rx - dx * ry) };
}

/**
 * Each house's next one to the right on its street side; one house is next to at most one other.
 */
function nextOnStreet(placed: readonly Placed[]): Map<Placed, Placed> {
  const { gapM, depthM } = FRONTS.rows;
  const cellM = Math.hypot(gapM, depthM);
  const cell = ([x, y]: Pt): [number, number] => [Math.floor(x / cellM), Math.floor(y / cellM)];
  const starts = new Map<string, Placed[]>();
  for (const p of placed) {
    const key = cell(p.side.a).join();
    const list = starts.get(key);
    if (list) list.push(p);
    else starts.set(key, [p]);
  }
  const pairs: { from: Placed; to: Placed; gap: number; depth: number }[] = [];
  for (const from of placed) {
    const [cx, cy] = cell(from.side.b);
    for (let x = cx - 1; x <= cx + 1; x++)
      for (let y = cy - 1; y <= cy + 1; y++)
        for (const to of starts.get(`${x},${y}`) ?? []) {
          const [s, t] = [from.side, to.side];
          if (to === from || (s.cnn !== t.cnn && (s.street === '' || s.street !== t.street)))
            continue;
          const cos = from.right[0] * to.right[0] + from.right[1] * to.right[1];
          const { along, depth } = step(from, to);
          const gap = Math.abs(along);
          if (cos >= FRONTS.sides.facingCos && gap <= gapM + 1e-6 && depth <= depthM)
            pairs.push({ from, to, gap, depth });
        }
  }
  const nameOf = (p: (typeof pairs)[number]): string => `${p.from.house.bid} ${p.to.house.bid}`;
  pairs.sort((p, q) => p.gap + p.depth - q.gap - q.depth || (nameOf(p) < nameOf(q) ? -1 : 1));
  const [next, taken] = [new Map<Placed, Placed>(), new Set<Placed>()];
  for (const { from, to } of pairs) {
    if (next.has(from) || taken.has(to)) continue;
    next.set(from, to);
    taken.add(to);
  }
  return next;
}

/**
 * Consecutive houses of one street side, gaps up to 1 m, each within 1 year and 1 m of the next,
 * from left to right as seen from the street. Every house is in one run, most of them alone; one
 * with no year is, as nothing says it is as old as its neighbour.
 */
export function runsOf(houses: House[], sides: StreetSide[]): House[][] {
  const mains = new Map(sides.filter((s) => s.role === 'main').map((s) => [s.bid, s]));
  const placed = houses.flatMap((house): Placed[] => {
    const side = mains.get(house.bid);
    if (!side) return [];
    const [dx, dy] = [side.b[0] - side.a[0], side.b[1] - side.a[1]];
    const length = Math.hypot(dx, dy);
    return [{ house, side, right: [dx / length, dy / length] }];
  });
  const { years, heightM } = FRONTS.rows;
  const next = new Map<House, House>();
  for (const [{ house: h }, { house: n }] of nextOnStreet(placed))
    if (
      h.year !== null &&
      n.year !== null &&
      Math.abs(h.year - n.year) <= years &&
      Math.abs(h.streetRoofM - n.streetRoofM) <= heightM + 1e-6
    )
      next.set(h, n);

  const [seen, followers] = [new Set<House>(), new Set(next.values())];
  const runs: House[][] = [];
  // The houses that start a run, then any left: a row that goes all the way round a block.
  for (const start of [...houses.filter((h) => !followers.has(h)), ...houses]) {
    const run: House[] = [];
    for (let h: House | undefined = start; h && !seen.has(h); h = next.get(h)) {
      seen.add(h);
      run.push(h);
    }
    if (run.length > 0) runs.push(run);
  }
  return runs;
}

/**
 * What `of` gives for the nearest house of the run that has it, by houses between; the left one of
 * two.
 */
function nearest<T>(run: readonly House[], at: number, of: (h: House) => T | null): T | null {
  for (let far = 0; far < run.length; far++)
    for (const k of far === 0 ? [at] : [at - far, at + far]) {
      const found = k >= 0 && k < run.length ? of(run[k]) : null;
      if (found !== null) return found;
    }
  return null;
}

/**
 * The type of every house of the runs. A read house has the one that was read, whatever its year;
 * one read as OT, for which there is no front, the likeliest that its year allows. An unread house
 * has the type of the nearest read one of its run. A run with no reading draws once by its houses'
 * mean likelihoods, among the types open in all their years.
 *
 * @param l each house's likelihoods, in the order of FRONT_TYPES and then OT
 */
export function drawTypes(
  runs: House[][],
  l: ReadonlyMap<string, Float64Array>
): Map<string, FrontType> {
  const likelihoods = (h: House): Float64Array => {
    const p = l.get(h.bid);
    if (!p) throw new Error(`fronts: ${h.bid} has no likelihoods`);
    return p;
  };
  /** The open types with their mean likelihoods, all alike when the model gives them none. */
  const chances = (houses: House[]): [FrontType, number][] => {
    const years = houses.map((h) => new Set(typesOpen(h.year)));
    const shared = FRONT_TYPES.filter((t) => years.every((open) => open.has(t)));
    // A run a year apart from house to house can span decades, and then share none.
    const open = shared.length > 0 ? shared : typesOpen(houses[0].year);
    const rows = houses.map((h) => {
      const p = likelihoods(h);
      const sum = open.reduce((total, t) => total + p[FRONT_TYPES.indexOf(t)], 0);
      return (t: FrontType) => (sum > 0 ? p[FRONT_TYPES.indexOf(t)] / sum : 1 / open.length);
    });
    return open.map((t) => [t, rows.reduce((total, of) => total + of(t), 0) / rows.length]);
  };
  const readType = (h: House): FrontType | null => {
    if (!h.reading) return null;
    const type = trainingType(h);
    if (type !== 'OT') return type;
    return chances([h]).reduce((best, c) => (c[1] > best[1] ? c : best))[0];
  };

  const types = new Map<string, FrontType>();
  for (const run of runs) {
    const read = new Map(run.map((h) => [h, readType(h)]));
    const drawn = [...read.values()].every((t) => t === null)
      ? pick(chances(run), drawOf(run[0].lot, 'type'))
      : null;
    run.forEach((h, k) => types.set(h.bid, drawn ?? nearest(run, k, (o) => read.get(o)!)!));
  }
  return types;
}

/** Whether a front of this height, pavement to street roof edge, can have this many floors. */
export function floorsFit(floors: number, heightM: number): boolean {
  const [least, most] = FRONTS.floorM;
  return heightM >= floors * least - 1e-6 && heightM <= floors * most + 1e-6;
}

/**
 * The floors guessed likeliest of those that fit the height; 1 when no count does, as under 2.4 m.
 */
function guessFloors(guess: FieldGuess['floors'], heightM: number): number {
  const [least, most] = FRONTS.floorM;
  const likeliest = guess.map(([n]) => Number(n)).find((n) => floorsFit(n, heightM));
  if (likeliest !== undefined) return likeliest;
  const suits = Math.round(heightM / Math.sqrt(least * most));
  const [low, high] = [Math.ceil(heightM / most - 1e-6), Math.floor(heightM / least + 1e-6)];
  return low >= 1 && low <= high ? Math.min(high, Math.max(low, suits)) : 1;
}

/** The stairs a door at each level has: a door at the pavement can have one behind it. */
const STAIRS: Record<FrontRecord['doorLevel'], readonly FrontRecord['stair'][]> = {
  ground: ['none', 'inside'],
  upper: ['straight', 'side', 'inside']
};

/**
 * The record of a house: what was read of it, with a guess for each `?` and for read floors that do
 * not fit its height; all guesses for an unread one. A guess is the likeliest value that goes with
 * what is already known. Door side, roof edge and tone are drawn instead, fixed by the lot, so that
 * a run varies; the door side of the nearest read house of the run comes first.
 */
export function recordOf(h: House, type: FrontType, g: FieldGuess, run: House[]): FrontRecord {
  const read = h.reading;
  type Field = keyof FieldGuess;
  // The model names only values it was given from readings, so a text here is one of the field's.
  const listed = (field: Field): [string, number][] => {
    if (!g[field]?.length) throw new Error(`fronts: ${h.bid} has no guess of ${field}`);
    return g[field];
  };
  const likeliest = <T extends string>(field: Field, goes: (v: T) => boolean = () => true): T => {
    const values = listed(field).map(([v]) => v as T);
    return values.find(goes) ?? values[0];
  };
  const varied = <T extends string>(field: Field): T => {
    const likely = listed(field).filter(([, p]) => p >= FRONTS.varyLeast);
    return (likely.length > 0 ? pick(likely, drawOf(h.lot, field)) : likeliest(field)) as T;
  };

  const floors = read?.floors ?? null;
  const bay =
    read?.bay ?? likeliest<FrontRecord['bay']>('bay', (v) => !(read?.bays && v === 'none'));
  const bays = bay === 'none' ? 0 : Number(likeliest('bays', (n) => Number(n) >= 1)) || 1;
  const stairRead = read?.stair ?? null;
  const doorLevel =
    read?.doorLevel ??
    likeliest<FrontRecord['doorLevel']>(
      'doorLevel',
      (v) => stairRead === null || STAIRS[v].includes(stairRead)
    );
  return {
    bid: h.bid,
    lot: h.lot,
    source: read ? 'read' : 'guessed',
    type,
    floors:
      floors !== null && floorsFit(floors, h.streetRoofM)
        ? floors
        : guessFloors(listed('floors'), h.streetRoofM),
    roof: read?.roof ?? varied('roof'),
    bay,
    bays: read?.bays ?? bays,
    doorSide:
      nearest(run, run.indexOf(h), (o) => o.reading?.doorSide ?? null) ?? varied('doorSide'),
    doorLevel,
    entry: read?.entry ?? likeliest('entry'),
    stair:
      stairRead ?? likeliest<FrontRecord['stair']>('stair', (v) => STAIRS[doorLevel].includes(v)),
    garage: read?.garage ?? likeliest('garage'),
    shop: read?.shop ?? likeliest('shop') === 'y',
    overhang: read?.overhang ?? likeliest('overhang') === 'y',
    tone: read?.tone ?? varied('tone')
  };
}
