import { storiesOf } from '../geom/grid';
import { simplifyToDetail, solidsToMassing, type Massing, type Solid } from '../geom/massing';
import { area } from '../geom/rings';
import { rngFor, type Rng } from '../lib/rng';
import {
  MEASURES,
  measureBuilding,
  measureVector,
  type MeasureId,
  type Measures
} from '../measures';
import { meshSolids } from '../mesh/flatten';
import type { ModelMesh } from '../mesh/types';
import type { BandIndex, Lot, RealBuilding } from '../population/types';

/** Every fit carries the ids of the buildings it was fitted on. */
export interface Fitted {
  fittedOn: ReadonlySet<string>;
}

/**
 * Floor per home drawn from like 1990-2022 buildings of the library, each way: one of the 40
 * nearest in log floor area, or in log homes, picked by the rng. A building's floor area and its
 * homes give different answers on the same buildings, so neither is read off the other.
 */
export interface FloorPerHome extends Fitted {
  forFloorArea(floorAreaM2: number, rng: Rng): number;
  forHomes(homes: number, rng: Rng): number;
  /**
   * The building `forHomes` draws for the same rng, its floor counted in whole stories (each
   * column's area times its stories, `storiesOf`) per home: the floor a strategy, which builds
   * whole stories only, needs for the homes.
   */
  forHomesInWholeStories(homes: number, rng: Rng): number;
}

/** Per band, the 5th and 95th percentile of floor per home of 1990-2022 buildings. */
export interface FloorPerHomeBands extends Fitted {
  p5: number[];
  p95: number[];
}

/** Floor per home (m2 a home), the low and high of a range. */
export interface FloorPerHomeRange {
  lowM2: number;
  highM2: number;
}

/**
 * The library's 5th to 95th percentile of floor per home in a band: the range the judge's guard
 * reads (`outsideFloorPerHomeRange`) and the layout strategy fits into.
 */
export const floorPerHomeRange = (
  bands: FloorPerHomeBands,
  band: BandIndex
): FloorPerHomeRange => ({ lowM2: bands.p5[band], highM2: bands.p95[band] });

/** Floor per home outside the band's range (`floorPerHomeRange`). */
export function outsideFloorPerHomeRange(
  perHomeM2: number,
  band: BandIndex,
  bands: FloorPerHomeBands
): boolean {
  const { lowM2, highM2 } = floorPerHomeRange(bands, band);
  return perHomeM2 < lowM2 || perHomeM2 > highM2;
}

/**
 * The measures every distance between two buildings reads (scaler, near copy, and Task 7's
 * variety, odd and sameness): all but logHomes, since homes are asked for, not seen, and are
 * drawn for old buildings. logLotArea stays: it carries the shape's scale.
 */
export const DISTANCE_MEASURES: readonly MeasureId[] = MEASURES.map((m) => m.id).filter(
  (id) => id !== 'logHomes'
);

/** The most one measure adds to a distance, in spreads: a rare flag cannot outweigh the rest. */
export const DISTANCE_CAP = 3;

/** Median and interquartile range of each distance measure, in DISTANCE_MEASURES order. */
export interface Scaler extends Fitted {
  centre: Float64Array;
  spread: Float64Array;
}

/** The 1st percentile of library buildings' distances to their nearest other, scaled. */
export interface NearCopy extends Fitted {
  distance: number;
}

export const LIKE_BUILDINGS = 40;
export const NEAR_COPY_SHARE = 0.01;
const BANDS = 4;
const MODERN = '1990-2022';

/** Linear interpolation between order statistics of a sorted list. */
function quantile(sorted: readonly number[], share: number): number {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (at - below) * (sorted[above] - sorted[below]);
}

const ascending = (values: number[]): number[] => values.sort((a, b) => a - b);
/** A set nothing outside can change: the values sit in a private field, with no add. */
class SealedSet implements ReadonlySet<string> {
  readonly #values: Set<string>;
  constructor(values: Iterable<string>) {
    this.#values = new Set(values);
    Object.freeze(this);
  }
  get size(): number {
    return this.#values.size;
  }
  has(value: string): boolean {
    return this.#values.has(value);
  }
  forEach(each: (value: string, key: string, set: ReadonlySet<string>) => void): void {
    for (const value of this.#values) each(value, value, this);
  }
  entries(): SetIterator<[string, string]> {
    return this.#values.entries();
  }
  keys(): SetIterator<string> {
    return this.#values.keys();
  }
  values(): SetIterator<string> {
    return this.#values.values();
  }
  [Symbol.iterator](): SetIterator<string> {
    return this.#values.values();
  }
  /* The set operations return new sets; this one is never changed. */
  union<U>(other: ReadonlySetLike<U>): Set<string | U> {
    return this.#values.union(other);
  }
  intersection<U>(other: ReadonlySetLike<U>): Set<string & U> {
    return this.#values.intersection(other);
  }
  difference<U>(other: ReadonlySetLike<U>): Set<string> {
    return this.#values.difference(other);
  }
  symmetricDifference<U>(other: ReadonlySetLike<U>): Set<string | U> {
    return this.#values.symmetricDifference(other);
  }
  isSubsetOf(other: ReadonlySetLike<unknown>): boolean {
    return this.#values.isSubsetOf(other);
  }
  isSupersetOf(other: ReadonlySetLike<unknown>): boolean {
    return this.#values.isSupersetOf(other);
  }
  isDisjointFrom(other: ReadonlySetLike<unknown>): boolean {
    return this.#values.isDisjointFrom(other);
  }
}

/** A read-only set of ids: `ids` and every `fittedOn`. */
export const sealedIds = (ids: Iterable<string>): ReadonlySet<string> => new SealedSet(ids);
const idsOf = (buildings: readonly RealBuilding[]): ReadonlySet<string> =>
  sealedIds(buildings.map((b) => b.id));
const perHome = (b: RealBuilding): number => b.floorAreaM2 / b.homesRoll;
const modern = (buildings: readonly RealBuilding[]): RealBuilding[] =>
  buildings.filter((b) => b.era === MODERN && b.homesRoll > 0 && b.floorAreaM2 > 0);

const byId = (a: { id: string }, b: { id: string }): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** A building's floor in whole stories per home: each column's area times its stories. */
const wholeStoriesPerHome = (b: RealBuilding): number =>
  b.massing.columns.reduce((s, c) => s + area(c.rings) * storiesOf(c.topM), 0) / b.homesRoll;

interface Like {
  id: string;
  key: number;
  building: RealBuilding;
}

/** One way of drawing: the buildings sorted by a log key, then by id; a draw names a building. */
function drawer(buildings: readonly RealBuilding[], keyOf: (b: RealBuilding) => number) {
  const sorted: Like[] = buildings
    .map((b) => ({ id: b.id, key: Math.log(keyOf(b)), building: b }))
    .sort((a, b) => a.key - b.key || byId(a, b));
  const count = Math.min(LIKE_BUILDINGS, sorted.length);
  return (value: number, rng: Rng): RealBuilding => {
    const key = value > 0 ? Math.log(value) : -Infinity;
    const gap = (i: number): number => Math.abs(sorted[i].key - key);
    // The nearest are a run of the sorted list: grow it from where the key would go.
    let high = 0;
    while (high < sorted.length && sorted[high].key < key) high++;
    let low = high;
    while (high - low < count) {
      if (low === 0) high++;
      else if (high === sorted.length) low--;
      else if (gap(low - 1) <= gap(high)) low--;
      else high++;
    }
    // Those as far as the farthest taken, on either side, are tied: every one of them is drawn
    // from, so whole numbers of homes do not hand a draw to the lowest ids.
    const farthest = Math.max(gap(low), gap(high - 1));
    while (low > 0 && gap(low - 1) <= farthest) low--;
    while (high < sorted.length && gap(high) <= farthest) high++;
    const run = sorted.slice(low, high);
    const nearer = run.filter((like) => Math.abs(like.key - key) < farthest);
    const tied = run.filter((like) => Math.abs(like.key - key) === farthest);
    const chosen = [...nearer, ...tied].sort(byId);
    return chosen[Math.min(chosen.length - 1, Math.floor(rng() * chosen.length))].building;
  };
}

/** Draws floor per home from the 1990-2022 buildings given; none of them throws. */
export function fitFloorPerHome(buildings: readonly RealBuilding[]): FloorPerHome {
  const used = modern(buildings);
  if (!used.length) throw new Error('floor per home needs a building from 1990 to 2022');
  const byFloorArea = drawer(used, (b) => b.floorAreaM2);
  const byHomes = drawer(used, (b) => b.homesRoll);
  // counted when first drawn: the fits that never ask for it need no massing
  const whole = new Map<RealBuilding, number>();
  const wholeOf = (b: RealBuilding): number => {
    let value = whole.get(b);
    if (value === undefined) {
      value = wholeStoriesPerHome(b);
      whole.set(b, value);
    }
    return value;
  };
  return Object.freeze({
    fittedOn: idsOf(buildings),
    forFloorArea: (floorAreaM2: number, rng: Rng) => perHome(byFloorArea(floorAreaM2, rng)),
    forHomes: (homes: number, rng: Rng) => perHome(byHomes(homes, rng)),
    forHomesInWholeStories: (homes: number, rng: Rng) => wholeOf(byHomes(homes, rng))
  });
}

/** Per band, p5 and p95 of floor per home of 1990-2022 buildings; a band with none throws. */
export function fitFloorPerHomeBands(buildings: readonly RealBuilding[]): FloorPerHomeBands {
  const byBand: number[][] = Array.from({ length: BANDS }, () => []);
  for (const b of modern(buildings)) byBand[b.band].push(perHome(b));
  const p5: number[] = [];
  const p95: number[] = [];
  byBand.forEach((values, band) => {
    if (!values.length) throw new Error(`no 1990-2022 building in band ${band}`);
    ascending(values);
    p5.push(quantile(values, 0.05));
    p95.push(quantile(values, 0.95));
  });
  return { fittedOn: idsOf(buildings), p5, p95 };
}

function checkWidth(rows: readonly Float64Array[]): void {
  const wrong = rows.find((row) => row.length !== DISTANCE_MEASURES.length);
  if (wrong)
    throw new Error(
      `a row of ${wrong.length} values; distances read the ` +
        `${DISTANCE_MEASURES.length} distance measures`
    );
}

/**
 * The distance between two buildings' DISTANCE_MEASURES vectors: Euclidean over differences in
 * the scaler's spreads, each counted at most DISTANCE_CAP. Every distance between buildings
 * (near copy here; variety, odd and sameness in Task 7) is this one.
 */
export function distanceBetween(a: Float64Array, b: Float64Array, scaler: Scaler): number {
  let squared = 0;
  for (let col = 0; col < DISTANCE_MEASURES.length; col++) {
    const gap = Math.min(DISTANCE_CAP, Math.abs(a[col] - b[col]) / scaler.spread[col]);
    squared += gap * gap;
  }
  return Math.sqrt(squared);
}

/**
 * Median and interquartile range per column. A column with no interquartile range is spread by
 * its standard deviation, and a constant one by 1, so no measure divides by zero. `ids` must be
 * the rows' own buildings, in order: they become `fittedOn`, which is not checked here.
 */
export function fitScaler(rows: readonly Float64Array[], ids: readonly string[]): Scaler {
  if (!rows.length || rows.length !== ids.length)
    throw new Error(`the scaler needs one id a row, got ${rows.length} rows and ${ids.length} ids`);
  checkWidth(rows);
  const width = DISTANCE_MEASURES.length;
  const centre = new Float64Array(width);
  const spread = new Float64Array(width);
  for (let col = 0; col < width; col++) {
    const values = ascending(rows.map((row) => row[col]));
    centre[col] = quantile(values, 0.5);
    const iqr = quantile(values, 0.75) - quantile(values, 0.25);
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    const deviation = Math.sqrt(
      values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length
    );
    spread[col] = iqr > 0 ? iqr : deviation > 0 ? deviation : 1;
  }
  return { fittedOn: sealedIds(ids), centre, spread };
}

/**
 * The 1st percentile of each building's scaled distance to its nearest other. `rows` are the
 * buildings' DISTANCE_MEASURES vectors in order; without them the buildings are measured with
 * the homes their own floor-per-home curve asks for.
 */
export function fitNearCopy(
  buildings: readonly RealBuilding[],
  scaler: Scaler,
  rows?: readonly Float64Array[]
): NearCopy {
  if (buildings.length < 2) throw new Error('the near-copy distance needs two buildings');
  let vectors = rows;
  if (!vectors) {
    const curve = fitFloorPerHome(buildings);
    vectors = buildings.map((b) => realDistanceVector(b, curve));
  }
  if (vectors.length !== buildings.length)
    throw new Error(`${vectors.length} rows for ${buildings.length} buildings`);
  checkWidth(vectors);
  const count = vectors.length;
  const nearest = new Float64Array(count).fill(Infinity);
  for (let i = 0; i < count; i++)
    for (let j = i + 1; j < count; j++) {
      const distance = distanceBetween(vectors[i], vectors[j], scaler);
      if (distance < nearest[i]) nearest[i] = distance;
      if (distance < nearest[j]) nearest[j] = distance;
    }
  const distances = ascending(Array.from(nearest));
  return { fittedOn: idsOf(buildings), distance: quantile(distances, NEAR_COPY_SHARE) };
}

/**
 * 1990-2022: the roll's homes; earlier, the floor area over a floor per home drawn by floor area,
 * seeded by the building's id, never under 2.
 */
export function homesWanted(b: RealBuilding, curve: FloorPerHome): number {
  if (b.era === MODERN) return b.homesRoll;
  const drawn = curve.forFloorArea(b.floorAreaM2, rngFor('homes-wanted', b.id));
  return Math.max(2, Math.round(b.floorAreaM2 / drawn));
}

/**
 * A building's shape measures depend on the building alone, so each is measured once; only
 * `logHomes` follows the curve. The cache is private: it hands a building's measures only to a
 * caller that already holds the building. Buildings are not changed after they are loaded.
 */
const shapeMeasures = new WeakMap<RealBuilding, Measures>();

/** `measureBuilding` of a real building with the homes the curve asks for it. */
export function measureReal(b: RealBuilding, curve: FloorPerHome): Measures {
  let shape = shapeMeasures.get(b);
  if (!shape) {
    shape = measureBuilding(b.massing, b.lot, 1);
    shapeMeasures.set(b, shape);
  }
  return { ...shape, logHomes: Math.log(Math.max(1, homesWanted(b, curve))) };
}

/** A real building's DISTANCE_MEASURES vector, with the homes the curve asks for it. */
export const realDistanceVector = (b: RealBuilding, curve: FloorPerHome): Float64Array =>
  measureVector(measureReal(b, curve), DISTANCE_MEASURES);

/** The DISTANCE_MEASURES vector of a building's measures. */
export const distanceVectorOf = (measures: Measures): Float64Array =>
  measureVector(measures, DISTANCE_MEASURES);

/** A massing's DISTANCE_MEASURES vector on a lot with its homes (`measureBuilding`). */
export const massingDistanceVector = (m: Massing, lot: Lot, homes: number): Float64Array =>
  distanceVectorOf(measureBuilding(m, lot, homes));

/** The massing the judge reads of a strategy's solids: `solidsToMassing`, then the detail level. */
export const massingOfSolids = (solids: Solid[]): Massing =>
  simplifyToDetail(solidsToMassing(solids));

/**
 * The massing the judge reads of a mesh on a lot: flattened to solids (`meshSolids`) and read as
 * any solids are (`massingOfSolids`). The run, and so every guard, and the layout strategy's copy
 * test read a mesh through it.
 */
export const judgedMassingOf = (mesh: ModelMesh, lot: Lot): Massing =>
  massingOfSolids(meshSolids(mesh, lot));

/** The tables the near-copy test reads, all of a library's. */
export interface NearCopyTables {
  floorPerHome: FloorPerHome;
  scaler: Scaler;
  nearCopy: NearCopy;
}

/**
 * The near-copy test: two DISTANCE_MEASURES vectors closer than the library's near-copy
 * distance. The judge's near-copies guard (`score.ts`) and the layout strategy both call it.
 */
export const nearCopyBetween = (
  a: Float64Array,
  b: Float64Array,
  tables: Pick<NearCopyTables, 'scaler' | 'nearCopy'>
): boolean => distanceBetween(a, b, tables.scaler) < tables.nearCopy.distance;

/**
 * Whether a massing on a lot, with its homes, is a near copy of one real building: the guard's
 * test (`nearCopyBetween`) on the massing measured as the guard measures a simulated building
 * and the building measured as the guard measures the library's.
 */
export const nearCopyOfBuilding = (
  m: Massing,
  lot: Lot,
  homes: number,
  b: RealBuilding,
  tables: NearCopyTables
): boolean =>
  nearCopyBetween(
    massingDistanceVector(m, lot, homes),
    realDistanceVector(b, tables.floorPerHome),
    tables
  );
