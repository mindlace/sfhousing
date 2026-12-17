import { checkSolids, corners, staircaseRuns } from '../geom/clean';
import { storiesOf } from '../geom/grid';
import { floorAreaM2, type Massing } from '../geom/massing';
import { MEASURES, measureBuilding, measureVector, type MeasureId } from '../measures';
import {
  bandOf,
  ERAS,
  type BandIndex,
  type Era,
  type Lot,
  type Population,
  type RealBuilding,
  type ShapeSource
} from '../population/types';
import { auc } from './auc';
import { blockInterval, differenceInterval, type Interval, type RowStatistic } from './bootstrap';
import { DISTANCE_MEASURES, distanceBetween, homesWanted, measureReal } from './fitted';
import { outOfFoldScores, type JudgeRow } from './forest';
import type { Library } from './library';
import { foldsFor, type StrategyRun } from './run';

/** One measure that tells simulated from real on its own, with both sides' medians. */
export interface Giveaway {
  measure: MeasureId;
  /** The measure's own AUC folded about 0.5: 0.5 tells nothing, 1 tells every pair. */
  separation: number;
  realMedian: number;
  simulatedMedian: number;
  /** "covers 100% of the lot; real ones: covers 73% of the lot". */
  words: string;
}

/** Counts beside the score; the `real` ones are the hidden real buildings under the same test. */
export interface Guards {
  lots: number;
  /** Lots with a solid outside the lot, overlapping or unsupported, or a source outside the library. */
  invalid: number;
  foreignSources: number;
  /** Lots that gave no building (returned nothing, no solids or threw): dropped whole. */
  nothing: number;
  errors: number;
  floorPerHomeOutside: number;
  realFloorPerHomeOutside: number;
  /** Hidden real buildings of 1990 to 2022, the ones the real floor-per-home rate is over. */
  realModern: number;
  nearCopies: number;
  realNearCopies: number;
  neighbourCopies: number;
  /** Hidden real buildings that pass the same test: row houses beside their like count. */
  realNeighbourCopies: number;
  overSolids: number;
  overCorners: number;
  staircases: number;
  realStaircases: number;
  medianMs: number;
  slowestMs: number;
}

export interface StrategyScore {
  strategy: string;
  source: ShapeSource;
  detail: string;
  tellingApart: { headline: Interval; byBand: Interval[] };
  withoutSize: { headline: Interval; byBand: Interval[] };
  byEra: Record<Era, Interval>;
  variety: Interval;
  giveaways: Giveaway[];
  sameness: { simulated: number; real: number };
  odd: { flagged: string[]; of: number };
  guards: Guards;
  unfit: string[];
  rows: JudgeRow[];
  /** Each row's out-of-fold score, all measures, in `rows` order. */
  scores: Float64Array;
}

export interface Comparison {
  difference: Interval;
  verdict: 'first ahead' | 'second ahead' | 'too close to call';
}

/** Inner folds by block within each hidden group. */
const INNER_FOLDS = 5;
/** Sameness counts pairs of buildings this close, centre to centre. */
const SAMENESS_M = 200;
/** A simulated building is odd beyond this share of real buildings' nearest-real distances. */
const ODD_SHARE = 0.99;
/** Counted, not failed: the load the map was tested with. */
const MAX_SOLIDS = 8;
const MAX_CORNERS = 128;
/** Unfit above this share of invalid lots. */
const INVALID_SHARE = 0.02;
/** Unfit above this many times the real rate of floor per home outside its band's p5 to p95. */
const FLOOR_PER_HOME_TIMES = 2;
const GIVEAWAYS = 5;
/** A neighbour copy matches over 95% of its built cells, in hundredths. */
const NEIGHBOUR_MATCH_PERCENT = 95;
const MODERN: Era = '1990-2022';
/** What the lot and the homes asked for decide, not the strategy: never a giveaway. */
const CONTEXT_MEASURES: readonly MeasureId[] = ['logLotArea', 'logHomes', 'hasNeighbours'];

const MEASURE_IDS = MEASURES.map((m) => m.id);
const DISTANCE_INDEX = DISTANCE_MEASURES.map((id) => MEASURE_IDS.indexOf(id));
const WITHOUT_SIZE_INDEX = MEASURES.flatMap((m, i) => (m.size ? [] : [i]));
const BAND_INDICES: readonly BandIndex[] = [0, 1, 2, 3];
const NO_VALUE: Interval = { estimate: NaN, low: NaN, high: NaN, skipped: 0 };

const pick = (x: Float64Array, idx: readonly number[]): Float64Array =>
  Float64Array.from(idx, (i) => x[i]);

export function emptyGuards(): Guards {
  return {
    lots: 0,
    invalid: 0,
    foreignSources: 0,
    nothing: 0,
    errors: 0,
    floorPerHomeOutside: 0,
    realFloorPerHomeOutside: 0,
    realModern: 0,
    nearCopies: 0,
    realNearCopies: 0,
    neighbourCopies: 0,
    realNeighbourCopies: 0,
    overSolids: 0,
    overCorners: 0,
    staircases: 0,
    realStaircases: 0,
    medianMs: 0,
    slowestMs: 0
  };
}

const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;

/**
 * Why a strategy is unfit, whatever its score: invalid lots above 2% of lots, or floor per home
 * outside its band's 5th to 95th percentile more than twice as often (over the lots that gave a
 * building) as the hidden 1990 to 2022 real buildings.
 */
export function unfitOf(g: Guards): string[] {
  const reasons: string[] = [];
  if (g.lots > 0 && g.invalid / g.lots > INVALID_SHARE)
    reasons.push(
      `${g.invalid} of ${g.lots} lots invalid (${percent(g.invalid / g.lots)}, over 2%)`
    );
  const built = g.lots - g.nothing;
  const rate = built > 0 ? g.floorPerHomeOutside / built : 0;
  const realRate = g.realModern > 0 ? g.realFloorPerHomeOutside / g.realModern : 0;
  if (built > 0 && rate > FLOOR_PER_HOME_TIMES * realRate)
    reasons.push(
      `floor per home outside the 5th to 95th percentile on ${percent(rate)} of buildings, ` +
        `over twice the real ${percent(realRate)}`
    );
  return reasons;
}

/** Linear interpolation between order statistics of a sorted list. */
function quantile(sorted: readonly number[], share: number): number {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (at - below) * (sorted[above] - sorted[below]);
}

const median = (values: number[]): number =>
  quantile(
    [...values].sort((a, b) => a - b),
    0.5
  );

/** Built cells of a massing on the shared 1 m grid of its frame, with their stories. */
interface Cells {
  x0: number;
  y0: number;
  nx: number;
  ny: number;
  stories: Uint8Array;
}

/** Every column filled by scanline at cell centres, even-odd over its rings. */
function cellsOf(m: Massing): Cells | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const column of m.columns)
    for (const ring of column.rings)
      for (const [x, y] of ring) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
  if (minX === Infinity) return null;
  const x0 = Math.floor(minX);
  const y0 = Math.floor(minY);
  const nx = Math.max(1, Math.ceil(maxX) - x0);
  const ny = Math.max(1, Math.ceil(maxY) - y0);
  const stories = new Uint8Array(nx * ny);
  for (const column of m.columns) {
    const level = Math.min(255, storiesOf(column.topM));
    if (level === 0) continue;
    let low = Infinity;
    let high = -Infinity;
    for (const ring of column.rings)
      for (const [, y] of ring) {
        low = Math.min(low, y);
        high = Math.max(high, y);
      }
    for (let j = Math.max(0, Math.floor(low - y0)); j < Math.min(ny, Math.ceil(high - y0)); j++) {
      const yc = y0 + j + 0.5;
      const crossings: number[] = [];
      for (const ring of column.rings)
        for (let k = 0; k < ring.length; k++) {
          const [ax, ay] = ring[k];
          const [bx, by] = ring[(k + 1) % ring.length];
          if (ay <= yc !== by <= yc) crossings.push(ax + ((yc - ay) * (bx - ax)) / (by - ay));
        }
      crossings.sort((a, b) => a - b);
      for (let k = 0; k + 1 < crossings.length; k += 2) {
        const first = Math.max(0, Math.ceil(crossings[k] - x0 - 0.5));
        const last = Math.min(nx - 1, Math.ceil(crossings[k + 1] - x0 - 0.5) - 1);
        for (let i = first; i <= last; i++)
          stories[j * nx + i] = Math.max(stories[j * nx + i], level);
      }
    }
  }
  return { x0, y0, nx, ny, stories };
}

/**
 * Whether a simulated building is the building on one adjoining lot moved onto this one: at the
 * best whole-metre offset, the cells that agree within one story are over 95% of its built cells
 * and over 95% of that neighbour's. A match one way only would count every row house that fits
 * inside the one next door. Neighbours are context, never a shape source; reported, not failed.
 */
export function neighbourCopy(
  simulated: Massing,
  lot: Pick<Lot, 'neighbours' | 'neighbourLots'>
): boolean {
  const own = cellsOf(simulated);
  if (!own) return false;
  const cells = builtCells(own);
  if (!cells.length) return false;
  const byLot = new Map<string, Massing>();
  lot.neighbours.columns.forEach((column, k) => {
    const id = lot.neighbourLots[k];
    if (id === undefined) throw new Error(`neighbour column ${k} names no lot`);
    if (!byLot.has(id)) byLot.set(id, { columns: [] });
    byLot.get(id)!.columns.push(column);
  });
  for (const neighbour of byLot.values()) {
    const beside = cellsOf(neighbour);
    if (beside && matchesBothWays(cells, beside)) return true;
  }
  return false;
}

interface BuiltCell {
  x: number;
  y: number;
  stories: number;
}

function builtCells(grid: Cells): BuiltCell[] {
  const cells: BuiltCell[] = [];
  for (let j = 0; j < grid.ny; j++)
    for (let i = 0; i < grid.nx; i++) {
      const stories = grid.stories[j * grid.nx + i];
      if (stories) cells.push({ x: grid.x0 + i, y: grid.y0 + j, stories });
    }
  return cells;
}

/** Some whole-metre shift puts over 95% of each side's built cells on the other's, within a story. */
function matchesBothWays(cells: BuiltCell[], beside: Cells): boolean {
  const besideCount = builtCells(beside).length;
  const over = (matched: number, of: number): boolean =>
    matched * 100 > NEIGHBOUR_MATCH_PERCENT * of;
  const count = cells.length;
  if (!besideCount || !over(Math.min(count, besideCount), Math.max(count, besideCount)))
    return false;
  const needed = Math.max(count, besideCount);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const cell of cells) {
    minX = Math.min(minX, cell.x);
    minY = Math.min(minY, cell.y);
    maxX = Math.max(maxX, cell.x);
    maxY = Math.max(maxY, cell.y);
  }
  // built neighbour cells summed over every rectangle from the grid's corner
  const width = beside.nx + 1;
  const summed = new Int32Array(width * (beside.ny + 1));
  for (let j = 0; j < beside.ny; j++)
    for (let i = 0; i < beside.nx; i++)
      summed[(j + 1) * width + i + 1] =
        (beside.stories[j * beside.nx + i] ? 1 : 0) +
        summed[j * width + i + 1] +
        summed[(j + 1) * width + i] -
        summed[j * width + i];
  const builtIn = (i0: number, j0: number, i1: number, j1: number): number => {
    const a = Math.max(0, i0);
    const b = Math.max(0, j0);
    const c = Math.min(beside.nx, i1 + 1);
    const d = Math.min(beside.ny, j1 + 1);
    if (a >= c || b >= d) return 0;
    return (
      summed[d * width + c] - summed[b * width + c] - summed[d * width + a] + summed[b * width + a]
    );
  };
  // the agreeing cells are the same set counted from either side, so both shares pass when
  // they are over 95% of the larger count
  for (let dy = beside.y0 - maxY; dy <= beside.y0 + beside.ny - 1 - minY; dy++)
    for (let dx = beside.x0 - maxX; dx <= beside.x0 + beside.nx - 1 - minX; dx++) {
      const i0 = minX + dx - beside.x0;
      const j0 = minY + dy - beside.y0;
      if (!over(builtIn(i0, j0, maxX + dx - beside.x0, maxY + dy - beside.y0), needed)) continue;
      let misses = 0;
      for (const cell of cells) {
        const i = cell.x + dx - beside.x0;
        const j = cell.y + dy - beside.y0;
        const there = i >= 0 && j >= 0 && i < beside.nx && j < beside.ny;
        const stories = there ? beside.stories[j * beside.nx + i] : 0;
        if (!stories || Math.abs(stories - cell.stories) > 1) {
          misses++;
          if (!over(count - misses, needed)) break;
        }
      }
      if (over(count - misses, needed)) return true;
    }
  return false;
}

const libraryVectors = new WeakMap<Library, Float64Array[]>();

/** The library's buildings as distance vectors, measured once per library. */
function vectorsOf(library: Library): Float64Array[] {
  let vectors = libraryVectors.get(library);
  if (!vectors) {
    vectors = library.buildings.map((b) =>
      measureVector(measureReal(b, library.floorPerHome), DISTANCE_MEASURES)
    );
    libraryVectors.set(library, vectors);
  }
  return vectors;
}

/** Under the library's near-copy distance from one of its buildings. */
function nearLibraryBuilding(vector: Float64Array, library: Library): boolean {
  for (const other of vectorsOf(library))
    if (distanceBetween(vector, other, library.scaler) < library.nearCopy.distance) return true;
  return false;
}

/** Outside the library's 5th to 95th percentile of floor per home in the band. */
const outsideBand = (perHome: number, band: BandIndex, library: Library): boolean =>
  perHome < library.floorPerHomeBands.p5[band] || perHome > library.floorPerHomeBands.p95[band];

const massingStaircases = (m: Massing): number =>
  m.columns.reduce((s, c) => s + c.rings.reduce((t, ring) => t + staircaseRuns(ring), 0), 0);

/**
 * Scores a run: each hidden lot gives a real row and, when the strategy gave a building, a
 * simulated row on the same lot with the same homes; a lot that gave nothing is dropped whole.
 * Guards are counted here, on every lot, beside the same tests on the hidden real buildings.
 */
export function scoreRun(pop: Population, run: StrategyRun): StrategyScore {
  if (run.populationKey !== pop.key)
    throw new Error(`a run of population ${run.populationKey} cannot be scored on ${pop.key}`);
  if (run.source !== pop.source || run.detail !== pop.detail)
    throw new Error(
      `a run on ${run.source} at ${run.detail} cannot be scored on ${pop.source} at ${pop.detail}`
    );
  const byLot = new Map(run.lots.map((lot) => [lot.lotId, lot]));
  const guards = emptyGuards();
  const rows: JudgeRow[] = [];
  for (const fold of foldsFor(pop)) {
    const library = fold.library;
    for (const b of fold.hidden) {
      const lot = byLot.get(b.id);
      if (!lot) throw new Error(`the run has no lot ${b.id}`);
      const homes = homesWanted(b, library.floorPerHome);
      if (lot.homes !== homes)
        throw new Error(`lot ${b.id} was asked for ${lot.homes} homes; its fold wants ${homes}`);
      guards.lots++;
      const real = measureVector(measureReal(b, library.floorPerHome));
      guards.realStaircases += massingStaircases(b.massing);
      if (nearLibraryBuilding(pick(real, DISTANCE_INDEX), library)) guards.realNearCopies++;
      if (neighbourCopy(b.massing, b.lot)) guards.realNeighbourCopies++;
      if (b.era === MODERN) {
        guards.realModern++;
        if (outsideBand(b.floorAreaM2 / b.homesRoll, b.band, library))
          guards.realFloorPerHomeOutside++;
      }
      if (lot.error !== null) guards.errors++;
      if (!lot.output || !lot.massing) {
        guards.nothing++;
        continue;
      }
      const { solids, sources } = lot.output;
      const foreign = sources.some((id) => !library.ids.has(id));
      const problems = checkSolids(solids, b.lot.rings);
      if (foreign) guards.foreignSources++;
      if (foreign || problems.outsideLot || problems.overlapping || problems.unsupported)
        guards.invalid++;
      if (solids.length > MAX_SOLIDS) guards.overSolids++;
      if (corners(solids) > MAX_CORNERS) guards.overCorners++;
      guards.staircases += solids.reduce((s, solid) => s + staircaseRuns(solid.ring), 0);
      const floor = floorAreaM2(lot.massing);
      if (outsideBand(floor / homes, bandOf(floor), library)) guards.floorPerHomeOutside++;
      const simulated = measureVector(measureBuilding(lot.massing, b.lot, homes));
      if (nearLibraryBuilding(pick(simulated, DISTANCE_INDEX), library)) guards.nearCopies++;
      if (neighbourCopy(lot.massing, b.lot)) guards.neighbourCopies++;
      const row = { id: b.id, block: b.lot.block, band: b.band, era: b.era };
      rows.push({ ...row, label: 0, x: real }, { ...row, label: 1, x: simulated });
    }
  }
  const times = run.lots.map((lot) => lot.ms);
  guards.medianMs = times.length ? median(times) : 0;
  guards.slowestMs = times.length ? Math.max(...times) : 0;
  return scoreRows(pop, rows, { strategy: run.strategy, guards });
}

const aucOf = (
  rows: readonly JudgeRow[],
  scores: ArrayLike<number>,
  idx: number[]
): number | null => {
  const value = auc(
    idx.map((i) => scores[i]),
    idx.map((i) => rows[i].label)
  );
  return Number.isFinite(value) ? value : null;
};

/** The AUC of a subset of rows, with an interval from its own blocks; no value when it has none. */
function subsetInterval(rows: JudgeRow[], scores: Float64Array, keep: (row: JudgeRow) => boolean) {
  const idx = rows.flatMap((row, i) => (keep(row) ? [i] : []));
  const subset = idx.map((i) => rows[i]);
  const subsetScores = Float64Array.from(idx, (i) => scores[i]);
  if (
    aucOf(
      subset,
      subsetScores,
      subset.map((_, i) => i)
    ) === null
  )
    return NO_VALUE;
  return blockInterval(subset, (draw) => aucOf(subset, subsetScores, draw));
}

/** The plain mean of the bands' AUCs over some rows; no value when any band has none. */
function meanOfBands(
  rows: readonly JudgeRow[],
  scores: ArrayLike<number>,
  bands: readonly BandIndex[]
): RowStatistic {
  return (idx) => {
    const byBand = bands.map(() => [] as number[]);
    for (const i of idx) {
      const at = bands.indexOf(rows[i].band);
      if (at >= 0) byBand[at].push(i);
    }
    let sum = 0;
    for (const members of byBand) {
      const value = aucOf(rows, scores, members);
      if (value === null) return null;
      sum += value;
    }
    return sum / bands.length;
  };
}

function tellingApart(rows: JudgeRow[], scores: Float64Array) {
  const byBand = BAND_INDICES.map((band) =>
    subsetInterval(rows, scores, (row) => row.band === band)
  );
  const stat = meanOfBands(rows, scores, BAND_INDICES);
  const headline = stat(rows.map((_, i) => i)) === null ? NO_VALUE : blockInterval(rows, stat);
  return { headline, byBand };
}

export interface RowsMeta {
  strategy: string;
  /** The run's guards; none for a set with no strategy behind it, such as the control. */
  guards?: Guards;
}

/**
 * Every score from labelled rows, each row's `id` a building of `pop` whose fold it is scored
 * in: the out-of-fold forest within each hidden group, telling apart by band and era, with and
 * without size, variety, giveaways, sameness and odd buildings. Shared with the control.
 */
export function scoreRows(pop: Population, rows: JudgeRow[], meta: RowsMeta): StrategyScore {
  const buildings = new Map(pop.buildings.map((b) => [b.id, b]));
  const folds = foldsFor(pop);
  const ofRow: RealBuilding[] = rows.map((row) => {
    const b = buildings.get(row.id);
    if (!b) throw new Error(`row ${row.id} is no building of population ${pop.key}`);
    if (row.x.length !== MEASURES.length)
      throw new Error(`row ${row.id} has ${row.x.length} measures, not ${MEASURES.length}`);
    return b;
  });
  const scores = new Float64Array(rows.length);
  const withoutSizeScores = new Float64Array(rows.length);
  const inGroup = folds.map((fold) =>
    rows.flatMap((_, i) => (ofRow[i].group === fold.group ? [i] : []))
  );
  for (const idx of inGroup) {
    if (!idx.length) continue;
    const groupRows = idx.map((i) => rows[i]);
    const full = outOfFoldScores(groupRows, INNER_FOLDS);
    const withoutSize = outOfFoldScores(
      groupRows.map((row) => ({ ...row, x: pick(row.x, WITHOUT_SIZE_INDEX) })),
      INNER_FOLDS
    );
    idx.forEach((i, k) => {
      scores[i] = full[k];
      withoutSizeScores[i] = withoutSize[k];
    });
  }

  const distance = rows.map((row) => pick(row.x, DISTANCE_INDEX));
  const varietyCounts = new Uint8Array(rows.length);
  const sameness = { simulated: [0, 0], real: [0, 0] };
  const flagged: string[] = [];
  for (const fold of folds) {
    const { scaler, nearCopy } = fold.library;
    const idx = inGroup[fold.group];
    const real = idx.filter((i) => rows[i].label === 0);
    const simulated = idx.filter((i) => rows[i].label === 1);
    const between = (i: number, j: number): number =>
      distanceBetween(distance[i], distance[j], scaler);
    // variety: a real building counts when a simulated one of another block is no farther than
    // its nearest real one of another block
    const nearestReal = real.map((i) => {
      let nearest = Infinity;
      for (const j of real) if (j !== i) nearest = Math.min(nearest, between(i, j));
      return nearest;
    });
    real.forEach((i) => {
      let nearestOwn = Infinity;
      let nearestSimulated = Infinity;
      for (const j of real)
        if (rows[j].block !== rows[i].block) nearestOwn = Math.min(nearestOwn, between(i, j));
      for (const j of simulated)
        if (rows[j].block !== rows[i].block)
          nearestSimulated = Math.min(nearestSimulated, between(i, j));
      varietyCounts[i] = nearestSimulated <= nearestOwn ? 1 : 0;
    });
    // odd: farther from every hidden real building of the fold than 99% of real ones are from
    // their nearest other
    if (real.length > 1) {
      const limit = quantile(
        [...nearestReal].sort((a, b) => a - b),
        ODD_SHARE
      );
      for (const i of simulated) {
        let nearest = Infinity;
        for (const j of real) nearest = Math.min(nearest, between(i, j));
        if (nearest > limit) flagged.push(rows[i].id);
      }
    }
    // sameness: pairs of one side within 200 m of each other that are near copies
    for (const [side, members] of [
      ['real', real],
      ['simulated', simulated]
    ] as const)
      for (let a = 0; a < members.length; a++) {
        const [ax, ay] = ofRow[members[a]].lot.centre7131;
        for (let b = a + 1; b < members.length; b++) {
          const [bx, by] = ofRow[members[b]].lot.centre7131;
          if (Math.hypot(ax - bx, ay - by) > SAMENESS_M) continue;
          sameness[side][1]++;
          if (between(members[a], members[b]) < nearCopy.distance) sameness[side][0]++;
        }
      }
  }

  const realRows = rows.flatMap((row, i) => (row.label === 0 ? [i] : []));
  const varietyRows = realRows.map((i) => rows[i]);
  const varietyOf = realRows.map((i) => varietyCounts[i]);
  const variety = varietyRows.length
    ? blockInterval(varietyRows, (idx) =>
        idx.length ? idx.reduce((s, i) => s + varietyOf[i], 0) / idx.length : null
      )
    : NO_VALUE;

  const labels = rows.map((row) => row.label);
  const giveaways: Giveaway[] = MEASURES.flatMap((m, k) => {
    if (CONTEXT_MEASURES.includes(m.id) || !rows.length) return [];
    const values = rows.map((row) => row.x[k]);
    const value = auc(values, labels);
    if (!Number.isFinite(value)) return [];
    const realMedian = median(values.filter((_, i) => labels[i] === 0));
    const simulatedMedian = median(values.filter((_, i) => labels[i] === 1));
    return [
      {
        measure: m.id,
        separation: Math.max(value, 1 - value),
        realMedian,
        simulatedMedian,
        words: `${m.words(simulatedMedian)}; real ones: ${m.words(realMedian)}`
      }
    ];
  })
    .sort(
      (a, b) =>
        b.separation - a.separation ||
        MEASURE_IDS.indexOf(a.measure) - MEASURE_IDS.indexOf(b.measure)
    )
    .slice(0, GIVEAWAYS);

  const byEra = Object.fromEntries(
    ERAS.map((era) => [era, subsetInterval(rows, scores, (row) => row.era === era)])
  ) as Record<Era, Interval>;
  const guards = meta.guards ?? emptyGuards();
  const share = ([near, pairs]: number[]): number => (pairs ? near / pairs : NaN);
  return {
    strategy: meta.strategy,
    source: pop.source,
    detail: pop.detail,
    tellingApart: tellingApart(rows, scores),
    withoutSize: tellingApart(rows, withoutSizeScores),
    byEra,
    variety,
    giveaways,
    sameness: { simulated: share(sameness.simulated), real: share(sameness.real) },
    odd: { flagged: flagged.sort(), of: rows.length - realRows.length },
    guards,
    unfit: unfitOf(guards),
    rows,
    scores
  };
}

/**
 * The first score's telling apart less the second's (the plain mean of `bands`), with an interval
 * from the same block draws for both. Lower is better, so a difference above zero puts the second
 * ahead. Scores from different sources or detail levels are never compared.
 */
export function compare(
  a: StrategyScore,
  b: StrategyScore,
  bands: BandIndex[] = [...BAND_INDICES]
): Comparison {
  if (a.source !== b.source)
    throw new Error(`scores from source ${a.source} and ${b.source} are never compared`);
  if (a.detail !== b.detail)
    throw new Error(`scores at detail ${a.detail} and ${b.detail} are never compared`);
  const difference = differenceInterval(
    a.rows,
    b.rows,
    meanOfBands(a.rows, a.scores, bands),
    meanOfBands(b.rows, b.scores, bands)
  );
  const verdict =
    difference.low > 0 ? 'second ahead' : difference.high < 0 ? 'first ahead' : 'too close to call';
  return { difference, verdict };
}
