import { checkSolids, corners, staircaseRuns } from '../geom/clean';
import { storiesOf } from '../geom/grid';
import type { Pt, Ring } from '../geom/frame';
import { floorAreaM2, type Column, type Massing } from '../geom/massing';
import { area, boundsNear, boundsOf, intersect, type Bounds } from '../geom/rings';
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
import {
  DISTANCE_MEASURES,
  distanceBetween,
  distanceVectorOf,
  homesWanted,
  measureReal,
  nearCopyBetween,
  outsideFloorPerHomeRange,
  realDistanceVector
} from './fitted';
import { outOfFoldScores, type JudgeRow } from './forest';
import type { Library } from './library';
import { foldsFor, type StrategyRun } from './run';
import type { StrategyOutput } from '../strategies/types';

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
  /**
   * Lots with a solid outside the lot, overlapping or unsupported, a source outside the library,
   * or solids the judge could not make a height field of (`judgeFailures`, dropped whole).
   */
  invalid: number;
  /** Invalid lots by reason (a lot may have several); the judge's own messages as they came. */
  invalidReasons: Record<string, number>;
  judgeFailures: number;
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
  /**
   * Lots whose ground at the most common story count, over the homes, is above the largest such
   * figure among the library's real buildings of the band of their floor (`oneHeightOver`): a slab
   * of one height spread over the lot. Absent in a score kept before it was counted.
   */
  oneHeightOver?: number;
  realOneHeightOver?: number;
  medianMs: number;
  slowestMs: number;
  /**
   * The triangles of the meshes strategies gave, over the lots that gave one; null when none
   * did. `heavy` counts buildings over `HEAVY_TRIANGLES`, a load the map must be asked to draw;
   * `open` counts meshes with gaps (`LotRun.openEdges`). Both are counted, never unfit.
   */
  triangles: { median: number; max: number; heavy: number; open: number } | null;
}

/** Counted, not failed: a mesh over this many triangles is heavy for the map to draw. */
export const HEAVY_TRIANGLES = 5000;

export interface StrategyScore {
  strategy: string;
  source: ShapeSource;
  detail: string;
  populationKey: string;
  tellingApart: { headline: Interval; byBand: Interval[] };
  withoutSize: { headline: Interval; byBand: Interval[] };
  byEra: Record<Era, Interval>;
  variety: Interval;
  giveaways: Giveaway[];
  /** The share of pairs within 200 m that are near copies, each side with a block interval. */
  sameness: { simulated: Interval; real: Interval };
  odd: { flagged: string[]; of: number };
  guards: Guards;
  unfit: string[];
  /** The hidden groups the rows fall in, sorted: `[0, 1, 2, 3, 4]` for a whole run. */
  groups: number[];
  rows: JudgeRow[];
  /** Each row's out-of-fold score, all measures, in `rows` order. */
  scores: Float64Array;
}

/** What a comparison and check 4 read of a score: its keys, rows and each row's score. */
export type RowScores = Pick<
  StrategyScore,
  'strategy' | 'source' | 'detail' | 'populationKey' | 'rows' | 'scores'
> & {
  /** Absent in a score kept before groups were recorded: it holds all five. */
  groups?: number[];
};

const ALL_GROUPS = [0, 1, 2, 3, 4];

/**
 * The groups every score is of, an absent `groups` read as all five. Throws when they differ:
 * scores of different groups are never compared.
 */
export function sameGroups(scores: readonly RowScores[]): number[] {
  const first = scores[0]?.groups ?? ALL_GROUPS;
  for (const score of scores) {
    const groups = score.groups ?? ALL_GROUPS;
    if (groups.join() !== first.join())
      throw new Error(`scores of groups ${first.join()} and ${groups.join()} are never compared`);
  }
  return [...first];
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
/** A neighbour copy matches over 95% of each side's built ground, in hundredths. */
const NEIGHBOUR_MATCH_PERCENT = 95;
const MODERN: Era = '1990-2022';
/** What the lot and the homes asked for decide, not the strategy: never a giveaway. */
const CONTEXT_MEASURES: readonly MeasureId[] = ['logLotArea', 'logHomes', 'hasNeighbours'];

const MEASURE_IDS = MEASURES.map((m) => m.id);
const DISTANCE_INDEX = DISTANCE_MEASURES.map((id) => MEASURE_IDS.indexOf(id));
const WITHOUT_SIZE_INDEX = MEASURES.flatMap((m, i) => (m.size ? [] : [i]));
const BAND_INDICES: readonly BandIndex[] = [0, 1, 2, 3];
/** The bands from 500 m² up, where the partner's blind pairs come from. */
export const LARGER_BANDS: BandIndex[] = [1, 2, 3];
const NO_VALUE: Interval = { estimate: NaN, low: NaN, high: NaN, skipped: 0 };

const pick = (x: Float64Array, idx: readonly number[]): Float64Array =>
  Float64Array.from(idx, (i) => x[i]);

export function emptyGuards(): Guards {
  return {
    lots: 0,
    invalid: 0,
    invalidReasons: {},
    judgeFailures: 0,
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
    oneHeightOver: 0,
    realOneHeightOver: 0,
    medianMs: 0,
    slowestMs: 0,
    triangles: null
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
  const built = g.lots - g.nothing - g.judgeFailures;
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

/** A built column with its stories and bounds. */
interface BuiltPart {
  rings: Ring[];
  stories: number;
  areaM2: number;
  bounds: Bounds;
}

const builtParts = (columns: readonly Column[]): BuiltPart[] =>
  columns.flatMap((column) => {
    const stories = storiesOf(column.topM);
    const areaM2 = area(column.rings);
    return stories > 0 && areaM2 > 0
      ? [{ rings: column.rings, stories, areaM2, bounds: boundsOf(column.rings) }]
      : [];
  });

const over = (matched: number, of: number): boolean => matched * 100 > NEIGHBOUR_MATCH_PERCENT * of;

/**
 * Whether a simulated building is the building on one adjoining lot moved onto this one. It is
 * moved so the two bounding boxes in the lot's frame line up, at each corner and at the centre;
 * the ground both build with tops within one story must be over 95% of each one's built ground.
 * A match one way only would count every row house that fits inside the one next door. Turned
 * or mirrored copies are not counted. Neighbours are context, never a shape source; reported,
 * not failed.
 */
export function neighbourCopy(
  simulated: Massing,
  lot: Pick<Lot, 'neighbours' | 'neighbourLots'>
): boolean {
  const own = builtParts(simulated.columns);
  if (!own.length) return false;
  const ownArea = own.reduce((sum, part) => sum + part.areaM2, 0);
  const byLot = new Map<string, Column[]>();
  lot.neighbours.columns.forEach((column, k) => {
    const id = lot.neighbourLots[k];
    if (id === undefined) throw new Error(`neighbour column ${k} names no lot`);
    if (!byLot.has(id)) byLot.set(id, []);
    byLot.get(id)!.push(column);
  });
  for (const columns of byLot.values()) {
    const beside = builtParts(columns);
    const besideArea = beside.reduce((sum, part) => sum + part.areaM2, 0);
    if (!beside.length || !over(Math.min(ownArea, besideArea), Math.max(ownArea, besideArea)))
      continue;
    if (sameMoved(own, ownArea, beside, besideArea)) return true;
  }
  return false;
}

/** Some lining up of the bounding boxes matches over 95% of both sides' ground. */
function sameMoved(
  own: BuiltPart[],
  ownArea: number,
  beside: BuiltPart[],
  besideArea: number
): boolean {
  const a = boundsOf(own.flatMap((part) => part.rings));
  const b = boundsOf(beside.flatMap((part) => part.rings));
  const shifts: Pt[] = [
    [b.minX - a.minX, b.minY - a.minY],
    [b.maxX - a.maxX, b.minY - a.minY],
    [b.minX - a.minX, b.maxY - a.maxY],
    [b.maxX - a.maxX, b.maxY - a.maxY],
    [(b.minX + b.maxX - a.minX - a.maxX) / 2, (b.minY + b.maxY - a.minY - a.maxY) / 2]
  ];
  const tried = new Set<string>();
  for (const [dx, dy] of shifts) {
    const key = `${dx.toFixed(3)},${dy.toFixed(3)}`;
    if (tried.has(key)) continue;
    tried.add(key);
    let agree = 0;
    for (const part of own) {
      const moved: Bounds = {
        minX: part.bounds.minX + dx,
        minY: part.bounds.minY + dy,
        maxX: part.bounds.maxX + dx,
        maxY: part.bounds.maxY + dy
      };
      let rings: Ring[] | null = null;
      for (const other of beside) {
        if (Math.abs(other.stories - part.stories) > 1 || !boundsNear(moved, other.bounds, 0))
          continue;
        rings ??= part.rings.map((ring) => ring.map(([x, y]): Pt => [x + dx, y + dy]));
        agree += area(intersect(rings, other.rings));
      }
    }
    if (over(agree, ownArea) && over(agree, besideArea)) return true;
  }
  return false;
}

const libraryVectors = new WeakMap<Library, Float64Array[]>();

/** The library's buildings as distance vectors, measured once per library. */
function vectorsOf(library: Library): Float64Array[] {
  let vectors = libraryVectors.get(library);
  if (!vectors) {
    vectors = library.buildings.map((b) => realDistanceVector(b, library.floorPerHome));
    libraryVectors.set(library, vectors);
  }
  return vectors;
}

/** Under the library's near-copy distance from one of its buildings (`nearCopyBetween`). */
function nearLibraryBuilding(vector: Float64Array, library: Library): boolean {
  for (const other of vectorsOf(library)) if (nearCopyBetween(vector, other, library)) return true;
  return false;
}

/** Outside the library's 5th to 95th percentile of floor per home in the band. */
const outsideBand = (perHome: number, band: BandIndex, library: Library): boolean =>
  outsideFloorPerHomeRange(perHome, band, library.floorPerHomeBands);

/**
 * The ground a massing covers at its most common story count, by ground (the fewer stories on a
 * tie): the columns of each whole story count, their rings' area summed (columns are disjoint).
 */
export function oneHeightGroundM2(m: Massing): number {
  const byStories = new Map<number, number>();
  for (const column of m.columns) {
    const stories = storiesOf(column.topM);
    if (stories < 1) continue;
    byStories.set(stories, (byStories.get(stories) ?? 0) + area(column.rings));
  }
  let most = 0;
  let mostStories = Infinity;
  for (const [stories, ground] of byStories)
    if (ground > most || (ground === most && stories < mostStories)) {
      most = ground;
      mostStories = stories;
    }
  return most;
}

const oneHeightHighest = new WeakMap<Library, number[]>();

/**
 * By band, the largest one-height ground per home among the library's real buildings
 * (`oneHeightGroundM2` over the homes the judge asks of each, `homesWanted`), made once per
 * library; NaN for a band with none, so nothing in it is counted.
 */
export function oneHeightPerHomeHighest(library: Library): number[] {
  let highest = oneHeightHighest.get(library);
  if (!highest) {
    highest = BAND_INDICES.map(() => NaN);
    for (const b of library.buildings) {
      const perHome = oneHeightGroundM2(b.massing) / homesWanted(b, library.floorPerHome);
      highest[b.band] = Number.isNaN(highest[b.band])
        ? perHome
        : Math.max(highest[b.band], perHome);
    }
    oneHeightHighest.set(library, highest);
  }
  return highest;
}

/**
 * One-height ground per home over the band's real maximum: the massing's ground at its most
 * common story count over its homes is above the largest such figure among the library's real
 * buildings of the band of its floor; never in a band the library has no building of.
 */
export const oneHeightOver = (m: Massing, homes: number, library: Library): boolean =>
  oneHeightGroundM2(m) / homes > oneHeightPerHomeHighest(library)[bandOf(floorAreaM2(m))];

const massingStaircases = (m: Massing): number =>
  m.columns.reduce((s, c) => s + c.rings.reduce((t, ring) => t + staircaseRuns(ring), 0), 0);

/** What the guards read of one simulated building, before anything is counted. */
interface SimulatedSide {
  /** Why it is invalid: none when it is valid. */
  problems: string[];
  overSolids: boolean;
  overCorners: boolean;
  staircases: number;
  floorPerHomeOutside: boolean;
  nearCopy: boolean;
  neighbourCopy: boolean;
  oneHeightOver: boolean;
  simulated: Float64Array;
}

const FOREIGN = 'a source outside the library';

function readSimulated(
  output: StrategyOutput,
  massing: Massing,
  b: RealBuilding,
  homes: number,
  library: Library
): SimulatedSide {
  const { solids, sources } = output;
  const found = checkSolids(solids, b.lot.rings);
  const problems: string[] = [];
  if (sources.some((id) => !library.ids.has(id))) problems.push(FOREIGN);
  if (found.outsideLot) problems.push('a solid outside the lot');
  if (found.overlapping) problems.push('overlapping solids');
  if (found.unsupported) problems.push('an unsupported solid');
  const floor = floorAreaM2(massing);
  const measures = measureBuilding(massing, b.lot, homes);
  const simulated = measureVector(measures);
  return {
    problems,
    overSolids: solids.length > MAX_SOLIDS,
    overCorners: corners(solids) > MAX_CORNERS,
    staircases: solids.reduce((s, solid) => s + staircaseRuns(solid.ring), 0),
    floorPerHomeOutside: outsideBand(floor / homes, bandOf(floor), library),
    nearCopy: nearLibraryBuilding(distanceVectorOf(measures), library),
    neighbourCopy: neighbourCopy(massing, b.lot),
    oneHeightOver: oneHeightOver(massing, homes, library),
    simulated
  };
}

const countReason = (g: Guards, reason: string): void => {
  g.invalidReasons[reason] = (g.invalidReasons[reason] ?? 0) + 1;
};

/** The judge could not read the lot's solids: invalid, with the message, and dropped whole. */
function judgeFailure(g: Guards, reason: string): void {
  g.invalid++;
  g.judgeFailures++;
  countReason(g, reason);
}

/** Above every forest score (0 to 1): the judge tells such a lot apart for certain. */
export const NOTHING_SCORE = 2;

/**
 * Scores a run: each hidden lot gives a real row and a simulated row on the same lot with the
 * same homes; a lot that gave nothing, or whose solids the judge could not read, gets a simulated
 * row marked `nothing`, which counts as told apart for certain. Guards are counted here, beside
 * the same tests on the hidden real buildings of the lots that gave a building.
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
  // a run file written before groups were recorded holds all five
  const groups = run.groups ?? ALL_GROUPS;
  for (const fold of foldsFor(pop)) {
    if (!groups.includes(fold.group)) continue;
    const library = fold.library;
    for (const b of fold.hidden) {
      const lot = byLot.get(b.id);
      if (!lot) throw new Error(`the run has no lot ${b.id}`);
      const homes = homesWanted(b, library.floorPerHome);
      if (lot.homes !== homes)
        throw new Error(`lot ${b.id} was asked for ${lot.homes} homes; its fold wants ${homes}`);
      guards.lots++;
      if (lot.error !== null) guards.errors++;
      const row = { id: b.id, block: b.lot.block, band: b.band, era: b.era };
      // a lot with no building to judge keeps its real row, beside a simulated one that counts
      // as told apart for certain
      const giveNothing = (): void => {
        const real = measureVector(measureReal(b, library.floorPerHome));
        rows.push(
          { ...row, label: 0, x: real },
          { ...row, label: 1, x: Float64Array.from(real), nothing: true }
        );
      };
      if (!lot.output) {
        guards.nothing++;
        giveNothing();
        continue;
      }
      if (lot.invalidReason !== null || !lot.massing) {
        judgeFailure(guards, lot.invalidReason ?? 'no height field');
        giveNothing();
        continue;
      }
      // the simulated side first: solids the guards cannot read drop the lot whole
      let simulatedSide: SimulatedSide;
      try {
        simulatedSide = readSimulated(lot.output, lot.massing, b, homes, library);
      } catch (thrown) {
        judgeFailure(guards, thrown instanceof Error ? thrown.message : String(thrown));
        giveNothing();
        continue;
      }
      // the real side over the same lots as the simulated side
      const real = measureVector(measureReal(b, library.floorPerHome));
      guards.realStaircases += massingStaircases(b.massing);
      if (nearLibraryBuilding(pick(real, DISTANCE_INDEX), library)) guards.realNearCopies++;
      if (neighbourCopy(b.massing, b.lot)) guards.realNeighbourCopies++;
      // the real building at the homes the judge asks of it, as the library's are read
      if (oneHeightOver(b.massing, homes, library))
        guards.realOneHeightOver = (guards.realOneHeightOver ?? 0) + 1;
      if (b.era === MODERN) {
        guards.realModern++;
        if (outsideBand(b.floorAreaM2 / b.homesRoll, b.band, library))
          guards.realFloorPerHomeOutside++;
      }
      const { problems, simulated } = simulatedSide;
      if (problems.length) {
        guards.invalid++;
        for (const reason of problems) countReason(guards, reason);
      }
      if (problems.includes(FOREIGN)) guards.foreignSources++;
      if (simulatedSide.overSolids) guards.overSolids++;
      if (simulatedSide.overCorners) guards.overCorners++;
      guards.staircases += simulatedSide.staircases;
      if (simulatedSide.floorPerHomeOutside) guards.floorPerHomeOutside++;
      if (simulatedSide.nearCopy) guards.nearCopies++;
      if (simulatedSide.neighbourCopy) guards.neighbourCopies++;
      if (simulatedSide.oneHeightOver) guards.oneHeightOver = (guards.oneHeightOver ?? 0) + 1;
      rows.push({ ...row, label: 0, x: real }, { ...row, label: 1, x: simulated });
    }
  }
  const times = run.lots.map((lot) => lot.ms);
  guards.medianMs = times.length ? median(times) : 0;
  guards.slowestMs = times.length ? Math.max(...times) : 0;
  const triangles = run.lots.flatMap((lot) => (lot.triangles == null ? [] : [lot.triangles]));
  if (triangles.length)
    guards.triangles = {
      median: median(triangles),
      max: Math.max(...triangles),
      heavy: triangles.filter((n) => n > HEAVY_TRIANGLES).length,
      open: run.lots.filter((lot) => (lot.openEdges ?? 0) > 0).length
    };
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
export function subsetInterval(
  rows: readonly JudgeRow[],
  scores: ArrayLike<number>,
  keep: (row: JudgeRow) => boolean,
  opts: { level?: number } = {}
): Interval {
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
  return blockInterval(subset, (draw) => aucOf(subset, subsetScores, draw), opts);
}

/** The plain mean of the bands' AUCs over some rows; no value when any band has none. */
export function meanOfBands(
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
    // a lot given nothing is never trained on or predicted: it counts as told apart for certain
    const forestIdx = idx.filter((i) => !rows[i].nothing);
    for (const i of idx)
      if (rows[i].nothing) {
        scores[i] = NOTHING_SCORE;
        withoutSizeScores[i] = NOTHING_SCORE;
      }
    if (!forestIdx.length) continue;
    const groupRows = forestIdx.map((i) => rows[i]);
    const full = outOfFoldScores(groupRows, INNER_FOLDS);
    const withoutSize = outOfFoldScores(
      groupRows.map((row) => ({ ...row, x: pick(row.x, WITHOUT_SIZE_INDEX) })),
      INNER_FOLDS
    );
    forestIdx.forEach((i, k) => {
      scores[i] = full[k];
      withoutSizeScores[i] = withoutSize[k];
    });
  }

  const distance = rows.map((row) => pick(row.x, DISTANCE_INDEX));
  const varietyCounts = new Uint8Array(rows.length);
  // sameness: each row's pairs within 200 m on its side and how many are near copies; a pair
  // counts at both ends, so the share over every row is the share of pairs
  const samenessPairs = new Float64Array(rows.length);
  const samenessNear = new Float64Array(rows.length);
  const flagged: string[] = [];
  for (const fold of folds) {
    const { scaler, nearCopy } = fold.library;
    const idx = inGroup[fold.group];
    const real = idx.filter((i) => rows[i].label === 0);
    const simulated = idx.filter((i) => rows[i].label === 1 && !rows[i].nothing);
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
    for (const members of [real, simulated])
      for (let a = 0; a < members.length; a++) {
        const [ax, ay] = ofRow[members[a]].lot.centre7131;
        for (let b = a + 1; b < members.length; b++) {
          const [bx, by] = ofRow[members[b]].lot.centre7131;
          if (Math.hypot(ax - bx, ay - by) > SAMENESS_M) continue;
          samenessPairs[members[a]]++;
          samenessPairs[members[b]]++;
          if (between(members[a], members[b]) < nearCopy.distance) {
            samenessNear[members[a]]++;
            samenessNear[members[b]]++;
          }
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

  const scored = rows.filter((row) => !row.nothing);
  const giveaways: Giveaway[] = MEASURES.flatMap((m, k) => {
    if (CONTEXT_MEASURES.includes(m.id) || !scored.length) return [];
    const values = scored.map((row) => row.x[k]);
    const labelsScored = scored.map((row) => row.label);
    const value = auc(values, labelsScored);
    if (!Number.isFinite(value)) return [];
    const realMedian = median(values.filter((_, i) => labelsScored[i] === 0));
    const simulatedMedian = median(values.filter((_, i) => labelsScored[i] === 1));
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
  // the share of a side's pairs that are near copies, resampling its lots by block
  const samenessOf = (label: 0 | 1): Interval => {
    const side = rows.flatMap((row, i) => (row.label === label && !row.nothing ? [i] : []));
    const stat = (idx: number[]): number | null => {
      let pairs = 0;
      let near = 0;
      for (const i of idx) {
        pairs += samenessPairs[side[i]];
        near += samenessNear[side[i]];
      }
      return pairs ? near / pairs : null;
    };
    const all = side.map((_, i) => i);
    return stat(all) === null
      ? NO_VALUE
      : blockInterval(
          side.map((i) => rows[i]),
          stat
        );
  };
  return {
    strategy: meta.strategy,
    source: pop.source,
    detail: pop.detail,
    populationKey: pop.key,
    tellingApart: tellingApart(rows, scores),
    withoutSize: tellingApart(rows, withoutSizeScores),
    byEra,
    variety,
    giveaways,
    sameness: { simulated: samenessOf(1), real: samenessOf(0) },
    odd: { flagged: flagged.sort(), of: scored.length - realRows.length },
    guards,
    unfit: unfitOf(guards),
    groups: [...new Set(ofRow.map((b) => b.group))].sort((a, b) => a - b),
    rows,
    scores
  };
}

/**
 * The first score's telling apart less the second's (the plain mean of `bands`), with an interval
 * from the same block draws for both. Lower is better, so a difference above zero puts the second
 * ahead. Scores from different populations, sources or detail levels are never compared; runs
 * of different seeds are.
 */
export function compare(
  a: RowScores,
  b: RowScores,
  bands: BandIndex[] = [...BAND_INDICES]
): Comparison {
  if (a.populationKey !== b.populationKey)
    throw new Error(
      `scores of population ${a.populationKey} and ${b.populationKey} are never compared`
    );
  if (a.source !== b.source)
    throw new Error(`scores from source ${a.source} and ${b.source} are never compared`);
  if (a.detail !== b.detail)
    throw new Error(`scores at detail ${a.detail} and ${b.detail} are never compared`);
  sameGroups([a, b]);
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
