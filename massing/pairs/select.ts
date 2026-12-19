import { createHash } from 'node:crypto';
import { checkSolids } from '../geom/clean';
import { floorAreaM2, simplifyToDetail, type Massing } from '../geom/massing';
import { area, difference, region, union } from '../geom/rings';
import type { LotRun, StrategyRun } from '../judge/run';
import { rngFor, type Rng } from '../lib/rng';
import type { BandIndex, Lot, Population, RealBuilding, ShapeSource } from '../population/types';

export interface Pair {
  /** `pair-1` to `pair-40`, in the order shown: names nothing. */
  id: string;
  lotId: string;
  strategy: string;
  band: BandIndex;
  realSide: 'left' | 'right';
  /** sha256 of the real building's form as drawn and measured. */
  realDigest: string;
  /** sha256 of the strategy's building's form as drawn and measured. */
  simulatedDigest: string;
}

export type Choice = 'left' | 'right' | 'cant-tell';
export const CHOICES: readonly Choice[] = ['left', 'right', 'cant-tell'];

export interface Pick {
  pair: string;
  choice: Choice;
  /** One line, 200 characters at most. */
  reason?: string;
}

export interface PicksFile {
  source: ShapeSource;
  detail: string;
  /** The runs the pairs come from: `<population key>-<measures key>-<seed>`. */
  run: string;
  made: string;
  pairs: Pair[];
  /** In the order made, one per pair; going back one pair changes the last in place. */
  picks: Pick[];
}

/**
 * Lots the partner has already seen with the real building labelled, so a pair on one would be
 * no blind test.
 */
export const SHOWN_LOTS: ReadonlySet<string> = new Set([
  '0346001',
  '0285014',
  '3207028',
  '0728054',
  '0820002',
  '0217025',
  '0323015',
  '0716012',
  '3573074',
  '3556072',
  '4710003',
  '7318001',
  '5914014',
  '6750037',
  '0126019',
  '1779027'
]);

/** Pairs per strategy in each of the three larger bands: 10 a strategy, none from the smallest. */
export type BandPlan = readonly { band: BandIndex; count: number }[];
export const PAIRS_BY_BAND: BandPlan = [
  { band: 1, count: 4 },
  { band: 2, count: 3 },
  { band: 3, count: 3 }
];
export const PAIRS_PER_STRATEGY = PAIRS_BY_BAND.reduce((s, b) => s + b.count, 0);

/** A sheet, and each strategy of the partner's new pairs: 20, from bands 1 to 3. */
export const SHEET_BY_BAND: BandPlan = [
  { band: 1, count: 8 },
  { band: 2, count: 6 },
  { band: 3, count: 6 }
];

/** Two forms closer than this in footprint and in floor area are one shape. */
const SAME_SHAPE_M2 = 1;

/** The form the judge measures and the page draws: the massing at the detail level. */
export const judgedForm = (m: Massing): Massing => simplifyToDetail(m);

/** sha256 of a form, as hex. */
export const massingDigest = (m: Massing): string =>
  createHash('sha256').update(JSON.stringify(m)).digest('hex');

const footprint = (m: Massing): ReturnType<typeof region> =>
  union(...m.columns.map((c) => region(c.rings)));

/** The same building to the eye: footprints and floor areas within a square metre. */
export function sameShape(a: Massing, b: Massing): boolean {
  if (Math.abs(floorAreaM2(a) - floorAreaM2(b)) >= SAME_SHAPE_M2) return false;
  const fa = footprint(a);
  const fb = footprint(b);
  return area(difference(fa, fb)) + area(difference(fb, fa)) < SAME_SHAPE_M2;
}

/**
 * The strategy gave a building the judge scored and its guards found nothing wrong with: solids
 * inside the lot, none overlapping or floating, and every source outside the lot's own group.
 */
function validBuilding(lot: LotRun, b: RealBuilding, groupOf: Map<string, number>): boolean {
  if (!lot.output || lot.error !== null || lot.invalidReason !== null) return false;
  if (!lot.massing || !lot.massing.columns.length) return false;
  if (lot.output.sources.some((id) => groupOf.get(id) === undefined || groupOf.get(id) === b.group))
    return false;
  const found = checkSolids(lot.output.solids, b.lot.rings);
  return !found.outsideLot && !found.overlapping && !found.unsupported;
}

const shuffled = <T>(items: readonly T[], rng: Rng): T[] => {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

/**
 * Pairs by a plan of bands (`byBand`, default `PAIRS_BY_BAND`: 4, 3 and 3 lots from bands 1, 2
 * and 3, 40 pairs of four strategies): for each strategy, lots where it gave a valid building of
 * another shape than the real one, on different lots, none already shown to the partner or in
 * `exclude`. Lots are drawn in a seeded order; each strategy has the real building on the left
 * for half its pairs and on the right for the rest; then all are shuffled together.
 */
export function selectPairs(
  runs: StrategyRun[],
  pop: Population,
  seed: number,
  opts: { exclude?: ReadonlySet<string>; byBand?: BandPlan } = {}
): Pair[] {
  const groupOf = new Map(pop.buildings.map((b) => [b.id, b.group]));
  const used = new Set<string>();
  const chosen: Omit<Pair, 'id' | 'realSide'>[][] = [];
  for (const run of runs) {
    if (run.populationKey !== pop.key)
      throw new Error(
        `the ${run.strategy} run is of population ${run.populationKey}, not ${pop.key}`
      );
    const lots = new Map(run.lots.map((lot) => [lot.lotId, lot]));
    const own: Omit<Pair, 'id' | 'realSide'>[] = [];
    for (const { band, count } of opts.byBand ?? PAIRS_BY_BAND) {
      const candidates = shuffled(
        pop.buildings.filter(
          (b) => b.band === band && !SHOWN_LOTS.has(b.id) && !opts.exclude?.has(b.id)
        ),
        rngFor('pairs', seed, run.strategy, band)
      );
      let taken = 0;
      for (const b of candidates) {
        if (taken === count) break;
        if (used.has(b.id)) continue;
        const lot = lots.get(b.id);
        if (!lot || !validBuilding(lot, b, groupOf)) continue;
        const real = judgedForm(b.massing);
        const simulated = judgedForm(lot.massing!);
        if (sameShape(real, simulated)) continue;
        used.add(b.id);
        taken++;
        own.push({
          lotId: b.id,
          strategy: run.strategy,
          band,
          realDigest: massingDigest(real),
          simulatedDigest: massingDigest(simulated)
        });
      }
      if (taken < count)
        throw new Error(
          `too few lots for the ${run.strategy} pairs in band ${band}: ${taken} of ${count}`
        );
    }
    chosen.push(own);
  }
  const sided = chosen.flatMap((own, index) => {
    const half = Math.floor(own.length / 2);
    const sides = shuffled(
      own.map((_, k): Pair['realSide'] => (k < half ? 'left' : 'right')),
      rngFor('pairs-sides', seed, runs[index].strategy)
    );
    return own.map((p, k) => ({ ...p, realSide: sides[k] }));
  });
  return shuffled(sided, rngFor('pairs-order', seed)).map((p, k) => ({
    id: `pair-${k + 1}`,
    ...p
  }));
}

/** A pair's lot and its two forms, as the judge measures them, read from the population and runs. */
export function pairForms(
  pair: Pair,
  pop: Population,
  runs: StrategyRun[]
): { lot: Lot; real: Massing; simulated: Massing } {
  const b = pop.buildings.find((building) => building.id === pair.lotId);
  const run = runs.find((r) => r.strategy === pair.strategy);
  const lot = run?.lots.find((l) => l.lotId === pair.lotId);
  if (!b || !lot?.massing) throw new Error(`${pair.id} has no building in the runs`);
  return { lot: b.lot, real: judgedForm(b.massing), simulated: judgedForm(lot.massing) };
}
