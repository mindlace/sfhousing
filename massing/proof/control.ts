import { cleanSolids, columnsToSolids } from '../geom/clean';
import { floorAreaM2, simplifyToDetail, solidsToMassing, type Massing } from '../geom/massing';
import { area, union } from '../geom/rings';
import { measureReal } from '../judge/fitted';
import type { JudgeRow } from '../judge/forest';
import { foldsFor, runStrategy } from '../judge/run';
import { sameGroups, scoreRows, scoreRun, type StrategyScore } from '../judge/score';
import { meshOfPrisms, toModelSpace } from '../mesh/make';
import { buildLayout, prismsToSolids, volumeColumns } from '../layout/build';
import { layoutOf, sidesOfSource } from '../layout/read';
import { CannotRun } from '../lib/cannot-run';
import type { Strategy } from '../strategies/types';
import { rngFor } from '../lib/rng';
import { measureVector } from '../measures';
import { BANDS, type Population, type RealBuilding } from '../population/types';

/** The half of the city blocks labelled simulated: a stream per block, never a bit of a hash. */
export const controlHalf = (block: string): 0 | 1 => (rngFor('control', block)() < 0.5 ? 1 : 0);

/**
 * Real against real: in each hidden group the real buildings of half the blocks are labelled
 * simulated and the judge scores them like any strategy. Each building is one row, measured with
 * the homes its fold's library wants and its own lot. Reads about 0.50 when the judge is fair.
 * With `groups`, only those hidden groups are read.
 */
export function realControl(
  pop: Population,
  opts: { groups?: readonly number[] } = {}
): StrategyScore {
  const rows: JudgeRow[] = [];
  for (const fold of foldsFor(pop))
    for (const b of opts.groups && !opts.groups.includes(fold.group) ? [] : fold.hidden)
      rows.push({
        id: b.id,
        block: b.lot.block,
        band: b.band,
        era: b.era,
        label: controlHalf(b.lot.block),
        x: measureVector(measureReal(b, fold.library.floorPerHome))
      });
  return scoreRows(pop, rows, { strategy: 'real against real' });
}

/**
 * Each hidden building sent down the path every strategy's solids take: its columns as solids,
 * the shared tidy, then the run's height field and detail level. Its source is the hidden
 * building itself, outside the library by design, so it never enters the strategy registry and
 * its guards are not read.
 */
export function copyStrategy(pop: Population): Strategy {
  const byId = new Map(pop.buildings.map((b) => [b.id, b]));
  return {
    id: 'copy',
    version: 1,
    name: 'The real building through the path',
    run: ({ lot }) => {
      const b = byId.get(lot.id);
      if (!b) return null;
      return { solids: cleanSolids(columnsToSolids(b.massing), lot.rings), sources: [b.id] };
    }
  };
}

/** The path control: the copies scored against the real buildings. Reads 0.50 when the path keeps nothing apart. */
export function pathControl(pop: Population): StrategyScore {
  const score = scoreRun(pop, runStrategy(pop, copyStrategy(pop), 0));
  return { ...score, strategy: 'real through the path' };
}

/**
 * Each hidden building's real solids made a mesh in model space, as a mesh strategy would give
 * it, and sent down the run's mesh path (flattened back to solids, tidied, made a height field).
 * Its source is the hidden building itself, outside the library by design, so it is never
 * registered.
 */
export function meshPathStrategy(pop: Population): Strategy {
  const byId = new Map(pop.buildings.map((b) => [b.id, b]));
  return {
    id: 'mesh-path',
    version: 1,
    name: 'The real building through a mesh and back',
    run: ({ lot }) => {
      const b = byId.get(lot.id);
      if (!b) return null;
      const solids = cleanSolids(columnsToSolids(b.massing), lot.rings);
      const mesh = meshOfPrisms(
        solids.map((solid, partIndex) => ({
          rings: [solid.ring],
          bottomM: solid.bottomM,
          topM: solid.topM,
          partIndex
        }))
      );
      return { solids: [], sources: [b.id], mesh: toModelSpace(mesh, lot) };
    }
  };
}

/** One lot's ground and floor through the mesh path, as the share by which they differ from `meshPathReference`. */
export interface MeshPathLot {
  lotId: string;
  /** The mesh path's built ground less the reference's, over the reference's. */
  groundOff: number;
  /** The mesh path's floor area less the reference's, over the reference's. */
  floorOff: number;
}

/** The mesh path control's score and how far each lot's ground and floor moved. */
export interface MeshPathReading {
  score: StrategyScore;
  lots: MeshPathLot[];
}

const groundM2 = (columns: { rings: Parameters<typeof area>[0] }[]): number =>
  area(union(...columns.map((c) => c.rings)));

/**
 * What the mesh path keeps when the mesh loses nothing: the building's columns as solids,
 * tidied (`cleanSolids` against the lot) twice, as the mesh path tidies them (once before the
 * mesh, once in `meshSolids` after it), then the run's height field and detail level. The tidy is
 * not idempotent, so a reference tidied once would carry the second tidy's drift into the area
 * test. Used by the area test only; `copyStrategy` and the path control are as they were.
 */
export function meshPathReference(building: RealBuilding): Massing {
  const once = cleanSolids(columnsToSolids(building.massing), building.lot.rings);
  return simplifyToDetail(solidsToMassing(cleanSolids(once, building.lot.rings)));
}

/**
 * The mesh path run, scored against the real buildings, with each lot's ground and floor against
 * the same solids tidied twice with no mesh between (`meshPathReference`): what the mesh loses.
 * The tidy (`cleanSolids`) is not idempotent and moves a lot's areas on its own, and the cleaned
 * solids hold hairline strips narrower than the mesh's tolerance.
 */
export function meshPathRun(
  pop: Population,
  opts: { groups?: readonly number[] } = {}
): MeshPathReading {
  const run = runStrategy(pop, meshPathStrategy(pop), 0, opts);
  const byId = new Map(pop.buildings.map((b) => [b.id, b]));
  const lots = run.lots.map((lot): MeshPathLot => {
    const building = byId.get(lot.lotId);
    if (!lot.massing) return { lotId: lot.lotId, groundOff: -1, floorOff: -1 };
    // no reference ground or floor to differ from has no share: not a number, so out
    const off = (own: number, wanted: number): number =>
      wanted > 0 ? (own - wanted) / wanted : NaN;
    if (!building) return { lotId: lot.lotId, groundOff: NaN, floorOff: NaN };
    const reference = meshPathReference(building);
    return {
      lotId: lot.lotId,
      groundOff: off(groundM2(lot.massing.columns), groundM2(reference.columns)),
      floorOff: off(floorAreaM2(lot.massing), floorAreaM2(reference))
    };
  });
  const score = scoreRun(pop, run);
  return { score: { ...score, strategy: 'real through a mesh' }, lots };
}

/** The mesh path control: real solids to a mesh and back, scored against the real buildings. */
export function meshPathControl(
  pop: Population,
  opts: { groups?: readonly number[] } = {}
): StrategyScore {
  return meshPathRun(pop, opts).score;
}

/** Why the pieces stage cannot run. */
export const PIECES_STAGE_MESSAGE = 'the pieces round trip needs Task 35';

export type RoundTripStage = 'volume' | 'pieces';

/** What the builders did over a round trip's lots, kept beside the score. */
export interface RoundTripTally {
  lots: number;
  /** Parts that found no ground, with those standing on them. */
  partsDropped: number;
  /** Lots that dropped a part. */
  lotsDropping: number;
  /** Enclosed courts left uncut because the cut would remove over half the built floor. */
  courtsSkipped: number;
  /** Outlines whose ground was under 1 m2: copies not built. */
  emptyOutlines: number;
  /** Band copies built as their clipped box because their outline kept too little ground. */
  outlineFallbacks: number;
  /** Lots whose layout names a rear yard on a lot with no rear side: nothing is checked. */
  rearYardsSkipped: number;
  /** Rear yards and courts whose open ground came out under 90% of what the layout names. */
  openGroundDifferences: number;
}

/** The share of an open ground's wanted area the build must leave free not to count as a difference. */
const OPEN_KEPT = 0.9;

const tallies = new WeakMap<Strategy, RoundTripTally>();

/** The tally of a round-trip strategy's runs so far (all its runs add to it). */
export function roundTripTally(strategy: Strategy): RoundTripTally {
  const tally = tallies.get(strategy);
  if (!tally) throw new Error(`${strategy.id} is not a round-trip strategy`);
  return tally;
}

/**
 * Each hidden building read into its layout and built again on its own lot, unmirrored, then sent
 * down the path every strategy's solids take. Not a library strategy: it reads the hidden
 * building by design, so it is never registered. Stage 'pieces' is not built yet.
 */
export function roundTripStrategy(pop: Population, stage: RoundTripStage): Strategy {
  if (stage === 'pieces') throw new CannotRun(PIECES_STAGE_MESSAGE);
  const byId = new Map(pop.buildings.map((b) => [b.id, b]));
  const tally: RoundTripTally = {
    lots: 0,
    partsDropped: 0,
    lotsDropping: 0,
    courtsSkipped: 0,
    emptyOutlines: 0,
    outlineFallbacks: 0,
    rearYardsSkipped: 0,
    openGroundDifferences: 0
  };
  const strategy: Strategy = {
    id: 'round-trip',
    version: 1,
    name: 'The real building read into a layout and built again',
    run: ({ lot }) => {
      const b = byId.get(lot.id);
      if (!b) return null;
      const built = buildLayout(layoutOf(b), sidesOfSource(b), { mirror: false });
      tally.lots++;
      tally.partsDropped += built.dropped.length;
      if (built.dropped.length) tally.lotsDropping++;
      tally.courtsSkipped += built.open.skippedCuts;
      tally.emptyOutlines += built.emptyOutlines;
      tally.outlineFallbacks += built.outlineFallbacks;
      if (built.open.rearYardSkipped) tally.rearYardsSkipped++;
      const { rearYard, courts } = built.open;
      if (rearYard && rearYard.freeM2 < rearYard.wantedM2 * OPEN_KEPT)
        tally.openGroundDifferences++;
      for (const court of courts)
        if (court.freeM2 < court.wantedM2 * OPEN_KEPT) tally.openGroundDifferences++;
      const solids = prismsToSolids(volumeColumns(built.prisms));
      return { solids: cleanSolids(solids, lot.rings), sources: [b.id] };
    }
  };
  tallies.set(strategy, tally);
  return strategy;
}

/** Lots the round trip gave no solids for, that threw, or whose solids the judge could not use. */
export interface RoundTripFailures {
  nothing: number;
  threw: number;
  invalid: number;
}

/** Lots the round trip gave no solids for, that threw, or whose solids the judge could not use. */
export interface RoundTripFailures {
  nothing: number;
  threw: number;
  invalid: number;
}

/** A round trip's score with the tally of its builds. */
export function roundTripRun(
  pop: Population,
  stage: RoundTripStage,
  opts: { groups?: readonly number[] } = {}
): { score: StrategyScore; tally: RoundTripTally; failures: RoundTripFailures } {
  const strategy = roundTripStrategy(pop, stage);
  const run = runStrategy(pop, strategy, 0, opts);
  const score = scoreRun(pop, run);
  const failures = {
    nothing: run.lots.filter((l) => !l.output && !l.error).length,
    threw: run.lots.filter((l) => l.error).length,
    invalid: run.lots.filter((l) => l.invalidReason).length
  };
  return {
    score: { ...score, strategy: `round trip (${stage})` },
    tally: roundTripTally(strategy),
    failures
  };
}

/** The round-trip control: the rebuilt buildings scored against the real ones. */
export function roundTripControl(
  pop: Population,
  stage: RoundTripStage,
  opts: { groups?: readonly number[] } = {}
): StrategyScore {
  return roundTripRun(pop, stage, opts).score;
}

/** The overall score a volume round trip must stay under. */
export const ROUND_TRIP_BAR = 0.6;

export interface RoundTripGate {
  passed: boolean;
  lines: string[];
}

export const BAND_NAMES = [
  'under 500 m²',
  '500 to 3,000 m²',
  '3,000 to 10,000 m²',
  '10,000 m² or more'
];
export const two = (value: number): string => (Number.isFinite(value) ? value.toFixed(2) : '–');

/** Under ROUND_TRIP_BAR overall and under refit's estimate in every band. */
export function roundTripGate(roundTrip: StrategyScore, refit: StrategyScore): RoundTripGate {
  sameGroups([roundTrip, refit]);
  const overall = roundTrip.tellingApart.headline.estimate;
  const overallHolds = overall < ROUND_TRIP_BAR;
  const lines = [
    `overall ${two(overall)}, needs under ${ROUND_TRIP_BAR.toFixed(2)}: ` +
      (overallHolds ? 'holds' : 'out')
  ];
  let bands = true;
  BANDS.forEach((_band, index) => {
    const own = roundTrip.tellingApart.byBand[index].estimate;
    const theirs = refit.tellingApart.byBand[index].estimate;
    const holds = own < theirs;
    bands &&= holds;
    lines.push(
      `${BAND_NAMES[index]}: ${two(own)} against refit's ${two(theirs)}, needs under refit's: ` +
        (holds ? 'holds' : 'out')
    );
  });
  return { passed: overallHolds && bands, lines };
}
