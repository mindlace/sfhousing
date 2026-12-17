import { measureBuilding, measureVector, type Measures } from '../measures';
import type { RealBuilding } from '../population/types';

/** Every fit carries the ids of the buildings it was fitted on. */
export interface Fitted {
  fittedOn: ReadonlySet<string>;
}

/** Floor area per home against floor area, from 1990-2022 buildings. */
export interface FloorPerHome extends Fitted {
  at(floorAreaM2: number): number;
}

/** Per band, the 5th and 95th percentile of floor per home of 1990-2022 buildings. */
export interface FloorPerHomeBands extends Fitted {
  p5: number[];
  p95: number[];
}

/** Median and interquartile range of each measure. */
export interface Scaler extends Fitted {
  centre: Float64Array;
  spread: Float64Array;
}

/** The 1st percentile of library buildings' distances to their nearest other, scaled. */
export interface NearCopy extends Fitted {
  distance: number;
}

export const BIN_MIN = 40;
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
const median = (values: number[]): number => quantile(ascending(values), 0.5);
const idsOf = (buildings: readonly RealBuilding[]): Set<string> =>
  new Set(buildings.map((b) => b.id));
const perHome = (b: RealBuilding): number => b.floorAreaM2 / b.homesRoll;
const modern = (buildings: readonly RealBuilding[]): RealBuilding[] =>
  buildings.filter((b) => b.era === MODERN && b.homesRoll > 0 && b.floorAreaM2 > 0);

/**
 * 1990-2022 buildings sorted by floor area into equal-count bins of at least 40; the median floor
 * per home of each bin at the median log floor area of its buildings, linear in log floor area
 * between bin centres and flat beyond the ends.
 */
export function fitFloorPerHome(buildings: readonly RealBuilding[]): FloorPerHome {
  const used = modern(buildings).sort(
    (a, b) => a.floorAreaM2 - b.floorAreaM2 || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  if (used.length < BIN_MIN)
    throw new Error(
      `floor per home needs at least ${BIN_MIN} buildings from 1990 to 2022, got ${used.length}`
    );
  const binCount = Math.floor(used.length / BIN_MIN);
  const centres: number[] = [];
  const values: number[] = [];
  for (let bin = 0; bin < binCount; bin++) {
    const members = used.slice(
      Math.floor((bin * used.length) / binCount),
      Math.floor(((bin + 1) * used.length) / binCount)
    );
    centres.push(median(members.map((b) => Math.log(b.floorAreaM2))));
    values.push(median(members.map(perHome)));
  }
  const last = binCount - 1;
  return {
    fittedOn: idsOf(buildings),
    at(floorAreaM2: number): number {
      const logArea = floorAreaM2 > 0 ? Math.log(floorAreaM2) : -Infinity;
      if (logArea <= centres[0]) return values[0];
      if (logArea >= centres[last]) return values[last];
      let bin = 0;
      while (centres[bin + 1] < logArea) bin++;
      const span = centres[bin + 1] - centres[bin];
      if (span <= 0) return values[bin + 1];
      const along = (logArea - centres[bin]) / span;
      return values[bin] + along * (values[bin + 1] - values[bin]);
    }
  };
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

/**
 * Median and interquartile range per column. A column with no interquartile range is spread by
 * its standard deviation, and a constant one by 1, so no measure divides by zero.
 */
export function fitScaler(rows: readonly Float64Array[], ids: readonly string[]): Scaler {
  if (!rows.length || rows.length !== ids.length)
    throw new Error(`the scaler needs one id a row, got ${rows.length} rows and ${ids.length} ids`);
  const width = rows[0].length;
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
  return { fittedOn: new Set(ids), centre, spread };
}

/**
 * The 1st percentile of each building's scaled distance to its nearest other. `rows` are the
 * buildings' measure vectors in order; without them the buildings are measured with the homes
 * their own floor-per-home curve asks for.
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
    vectors = buildings.map((b) => measureVector(measureReal(b, curve)));
  }
  if (vectors.length !== buildings.length)
    throw new Error(`${vectors.length} rows for ${buildings.length} buildings`);
  const count = vectors.length;
  const width = scaler.centre.length;
  const scaled = new Float64Array(count * width);
  vectors.forEach((row, i) => {
    for (let col = 0; col < width; col++)
      scaled[i * width + col] = (row[col] - scaler.centre[col]) / scaler.spread[col];
  });
  const nearest = new Float64Array(count).fill(Infinity);
  for (let i = 0; i < count; i++)
    for (let j = i + 1; j < count; j++) {
      let squared = 0;
      for (let col = 0; col < width; col++) {
        const gap = scaled[i * width + col] - scaled[j * width + col];
        squared += gap * gap;
      }
      if (squared < nearest[i]) nearest[i] = squared;
      if (squared < nearest[j]) nearest[j] = squared;
    }
  const distances = ascending(Array.from(nearest, Math.sqrt));
  return { fittedOn: idsOf(buildings), distance: quantile(distances, NEAR_COPY_SHARE) };
}

/** 1990-2022: the roll's homes; earlier, the floor area over the curve, never under 2. */
export function homesWanted(b: RealBuilding, curve: FloorPerHome): number {
  if (b.era === MODERN) return b.homesRoll;
  return Math.max(2, Math.round(b.floorAreaM2 / curve.at(b.floorAreaM2)));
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
