/**
 * `calibration.baselineFunding` (finance-data spec 4.6): today's public funding of affordable
 * homes as pools and grant programmes, from the hand-transcribed `funding.json` (spec 4.5) and the
 * MOHCD affordable pipeline's income bands and sizes. A pure function of its inputs.
 */
import {
  fiscalYearWindow,
  rosterSums,
  type Bound,
  type FundingFile,
  type ScheduleRun,
  type StateAwardRow,
  type StateGroup,
  type StateStream
} from '../../enrichment/funding-schema';
import { isoOf, num } from '../../project-records/parse';
import type { RawRow } from '../../project-records/types';
import { tierOf } from '../../../src/lib/sim/finance/instruments';
import { inflowArrivals } from '../../../src/lib/sim/world/rules/funding';
import { PROTOTYPES, uncoveredPerHome } from '../../../src/lib/sim/finance/prototypes';
import type { Day } from '../../../src/lib/timelapse/time';
import {
  INCOME_TIERS,
  type Calibration,
  type FundingRoster,
  type IncomeTier,
  type Inflow,
  type Pool,
  type PoolKind,
  type Programme,
  type Provenance
} from '../../../src/lib/timelapse/types';
import { stateStreamDateProblems, type SourceDates } from '../../enrichment/funding-dates-schema';
import { WAITING_REPORT, isFixtureRecord, recordTotalsOf } from './ctcac';
import { datasf } from './provenance';
import { round6, roundShares } from './round';
import { CalibrationError, type CalProfile, type RuleTally } from './types';
import type { CalOutput } from './calibrate';

/**
 * The simulation's window in months: `WINDOW_MONTHS` in src/lib/sim/timeline-client.ts. Not
 * imported, since that module reaches the client and the levers, which are not dataset inputs;
 * pipeline/test/fzp-cal/funding-state-report.test.ts holds the two equal.
 */
export const SIM_WINDOW_MONTHS = 480;

export const AMI_BANDS = [
  '_20_ami',
  '_30_ami',
  '_40_ami',
  '_50_ami',
  '_55_ami',
  '_60_ami',
  '_80_ami',
  '_90_ami',
  '_100_ami',
  '_105_ami',
  '_110_ami',
  '_120_ami',
  '_130_ami',
  '_150_ami'
] as const;
export type AmiBand = (typeof AMI_BANDS)[number];

/** Each band is a ceiling, mapped by its upper bound to California's income categories. */
export const BAND_TIER: Record<AmiBand, IncomeTier> = {
  _20_ami: 'veryLow',
  _30_ami: 'veryLow',
  _40_ami: 'veryLow',
  _50_ami: 'veryLow',
  _55_ami: 'low',
  _60_ami: 'low',
  _80_ami: 'low',
  _90_ami: 'moderate',
  _100_ami: 'moderate',
  _105_ami: 'moderate',
  _110_ami: 'moderate',
  _120_ami: 'moderate',
  _130_ami: 'aboveModerate',
  _150_ami: 'aboveModerate'
};

export const MOHCD_PROGRAM = 'MOHCD 100% Affordable (New Development)';
const NEW_CONSTRUCTION = 'New Construction';
/** The MOHCD pipeline is a snapshot of this date. */
const MOHCD_SNAPSHOT = '2023-09-30';
const NO_ROWS = 'funding: no MOHCD 100% affordable new-construction rows with income bands';
const FIXTURE_PREFIX = 'Fixture (tier 4): ';

export interface MohcdRow {
  projectId: string;
  program: string | null;
  projectType: string | null;
  totalUnits: number | null;
  affordableUnits: number | null;
  bands: Record<AmiBand, number>;
  undeclared: number;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Typed MOHCD rows; a blank band or `ami_undeclared` reads as 0, a blank size as null. */
export function parseMohcdRows(raw: RawRow[]): MohcdRow[] {
  return raw.map((r) => {
    const bands = {} as Record<AmiBand, number>;
    for (const b of AMI_BANDS) bands[b] = num(r[b]) ?? 0;
    return {
      projectId: str(r.project_id) ?? '',
      program: str(r.general_housing_program),
      projectType: str(r.project_type),
      totalUnits: num(r.total_project_units),
      affordableUnits: num(r.mohcd_affordable_units),
      bands,
      undeclared: num(r.ami_undeclared) ?? 0
    };
  });
}

/** nearest-rank: sorted[ceil(0.1 × n) − 1], after dropping null and ≤ 0 */
export function nearestRankP10(xs: (number | null)[]): number {
  const sorted = xs.filter((x): x is number => x !== null && x > 0).sort((a, b) => a - b);
  if (sorted.length === 0) {
    throw new CalibrationError('funding: no MOHCD row with total_project_units above 0');
  }
  return sorted[Math.ceil(0.1 * sorted.length) - 1];
}

export interface MohcdMix {
  used: number;
  tiers: Record<IncomeTier, number>;
  minHomes: number;
  byBand: Record<AmiBand, number>;
  declared: number;
  undeclared: number;
  affordable: number;
}

const isUsed = (r: MohcdRow): boolean =>
  r.program === MOHCD_PROGRAM && r.projectType === NEW_CONSTRUCTION;

/** The income mix and smallest size of the City's own 100% affordable new building. */
export function mohcdMix(rows: MohcdRow[]): MohcdMix {
  const used = rows.filter(isUsed);
  const byBand = {} as Record<AmiBand, number>;
  for (const b of AMI_BANDS) byBand[b] = used.reduce((a, r) => a + r.bands[b], 0);
  const sums: Record<IncomeTier, number> = { veryLow: 0, low: 0, moderate: 0, aboveModerate: 0 };
  for (const b of AMI_BANDS) sums[BAND_TIER[b]] += byBand[b];
  const declared = INCOME_TIERS.reduce((a, t) => a + sums[t], 0);
  if (used.length === 0 || declared <= 0) throw new CalibrationError(NO_ROWS);
  const shares = roundShares(INCOME_TIERS.map((t) => sums[t]));
  const tiers = {} as Record<IncomeTier, number>;
  INCOME_TIERS.forEach((t, i) => (tiers[t] = shares[i]));
  return {
    used: used.length,
    tiers,
    minHomes: nearestRankP10(used.map((r) => r.totalUnits)),
    byBand,
    declared,
    undeclared: used.reduce((a, r) => a + r.undeclared, 0),
    affordable: used.reduce((a, r) => a + (r.affordableUnits ?? 0), 0)
  };
}

/** The check's warning, or null when implied and observed differ by at most half of observed. */
export function fundingWarning(
  implied: number,
  observed: number,
  years: [number, number]
): string | null {
  if (Math.abs(implied - observed) <= 0.5 * observed) return null;
  return (
    `baselineFunding: the baseline pools fully fund ${implied} affordable homes a year; the ` +
    `${years[0]}–${years[1]} bond and tax-credit awards show ${observed} (new construction); ` +
    'they differ by more than half'
  );
}

export interface FundingReport {
  rows: {
    /** null for a pool with no programme */
    programme: string | null;
    pool: string;
    kind: PoolKind;
    fillTier: 1 | 2 | 3;
    /** dollars arriving in the first year */
    firstYear: number;
    share: number;
    /** null for a pool with no programme */
    impliedHomesPerYear: number | null;
    /** `boundEnd(bound)` */
    end: string;
  }[];
  mix: MohcdMix;
  check: { impliedHomesPerYear: number; observedHomesPerYear: number };
  warning: string | null;
  awardRows: number;
}

const DAY_MS = 86_400_000;
const halfUp = (x: number): number => Math.floor(x + 0.5);
/** Whole dollars with thousands separators, without Intl (deterministic across runtimes). */
const count = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',');
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
const utcMonth = (d: Day): number => new Date(d * DAY_MS).getUTCMonth() + 1;
const utcDate = (d: Day): number => new Date(d * DAY_MS).getUTCDate();
const money = (d: number): string => `$${count(d)}`;
const millions = (d: number): string => `$${(d / 1e6).toFixed(1)} million`;
/** A schema-checked 'YYYY-MM-DD' as its UTC day. */
const dayOfIso = (iso: string): Day => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/**
 * Anniversary k of asOf (k from 0), inflowArrivals' rule (src/lib/sim/world/rules/funding.ts): the
 * same UTC month and day k years later, 29 February becoming 28 February in a common year.
 */
export function anniversary(asOf: Day, k: number): Day {
  const start = new Date(asOf * DAY_MS);
  const y = start.getUTCFullYear() + k;
  const m = start.getUTCMonth();
  const d = start.getUTCDate();
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return Date.UTC(y, m, m === 1 && d === 29 && !leap ? 28 : d) / DAY_MS;
}

/**
 * The first day on or after asOf whose UTC month and day are `arrives`' (29 February is 28
 * February in a common year).
 */
export function firstArrival(asOf: Day, arrives: { month: number; day: number }): Day {
  const year = new Date(asOf * DAY_MS).getUTCFullYear();
  const on = (y: number): Day => {
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const day = arrives.month === 2 && arrives.day === 29 && !leap ? 28 : arrives.day;
    return Date.UTC(y, arrives.month - 1, day) / DAY_MS;
  };
  const here = on(year);
  return here >= asOf ? here : on(year + 1);
}

/**
 * The pool's inflows for a source of `dollarsPerYear` under `bound` (finite-funding spec), arriving
 * on `arrives` each year from its first arrival on or after asOf; an `opening` amount above 0 is one
 * inflow on asOf and leaves a remaining total whole.
 */
export function boundInflows(
  bound: Bound,
  dollarsPerYear: number,
  asOf: Day,
  arrives: { month: number; day: number },
  opening: number
): Inflow[] {
  const a0 = firstArrival(asOf, arrives);
  const open: Inflow[] = opening > 0 ? [{ kind: 'once', day: asOf, dollars: opening }] : [];
  if (bound.kind === 'none') {
    return [...open, { kind: 'yearly', from: a0, to: null, dollarsPerYear }];
  }
  if (bound.kind === 'ends') {
    const on = dayOfIso(bound.on);
    return on < a0 ? open : [...open, { kind: 'yearly', from: a0, to: on, dollarsPerYear }];
  }
  if (bound.dollars > 0 && !(dollarsPerYear > 0)) {
    throw new CalibrationError('funding: a source with money remaining needs a yearly amount');
  }
  const out: Inflow[] = [...open];
  let left = bound.dollars;
  for (let k = 0; left > 0; k++) {
    const dollars = Math.min(dollarsPerYear, left);
    out.push({ kind: 'once', day: anniversary(a0, k), dollars });
    left -= dollars;
  }
  return out;
}

/** A dated schedule's inflows: one yearly inflow per run that has not ended by asOf, in order. */
export function scheduleInflows(schedule: readonly ScheduleRun[], asOf: Day): Inflow[] {
  return schedule
    .filter((r) => dayOfIso(r.to) >= asOf)
    .map((r) => ({
      kind: 'yearly' as const,
      from: dayOfIso(r.from),
      to: dayOfIso(r.to),
      dollarsPerYear: r.dollarsPerYear
    }));
}

export interface StreamAward {
  id: string;
  /** dollars ÷ homes over rows with homes above 0; the mean of the others when fromMean */
  perHome: number;
  dollars: number;
  homes: number;
  fromMean: boolean;
}

/** A row's homes when it counts toward an award per home: above 0, else null. */
const countedHomes = (r: StateAwardRow): number | null =>
  r.homes !== null && r.homes > 0 ? r.homes : null;

/**
 * Each stream's award per home, in the group's stream order: the dollars of its rows with homes
 * above 0 over those homes (a row with no home count, or 0, leaves its dollars out too). A stream
 * none of whose rows count takes the homes-weighted mean of the streams that do. Throws
 * CalibrationError when no stream's rows give homes.
 */
export function streamAwardsPerHome(group: StateGroup): StreamAward[] {
  const sums = group.streams.map((s) => {
    const rows = s.awards.filter((r) => countedHomes(r) !== null);
    return {
      id: s.id,
      dollars: rows.reduce((a, r) => a + r.dollars, 0),
      homes: rows.reduce((a, r) => a + (countedHomes(r) ?? 0), 0)
    };
  });
  const counted = sums.filter((s) => s.homes > 0);
  if (counted.length === 0) {
    throw new CalibrationError(
      `funding: no stream of the state group has an award row with homes above 0 (${group.streams
        .map((s) => s.id)
        .join(', ')})`
    );
  }
  const mean =
    counted.reduce((a, s) => a + s.dollars, 0) / counted.reduce((a, s) => a + s.homes, 0);
  return sums.map((s) =>
    s.homes > 0
      ? { ...s, perHome: s.dollars / s.homes, fromMean: false }
      : { ...s, perHome: mean, fromMean: true }
  );
}

/** A stream's yearly money: its dollarsPerYear, or a scheduled stream's paying run. */
function streamYearly(s: StateStream): number {
  return s.schedule === undefined
    ? (s.dollarsPerYear ?? 0)
    : Math.max(0, ...s.schedule.map((r) => r.dollarsPerYear));
}

/** One year's take in a pool's record: homes for the federal pool, dollars for a state stream. */
export interface YearTake {
  year: number;
  take: number;
}

/**
 * How many of a year's arrivals a lapsing pool may hold (ruling closing-37): the largest year's
 * take over the mean year's, half up to four places, never under 1. An empty record, or one whose
 * mean is 0, gives 1.
 */
export function holdYearsOf(takes: readonly number[]): number {
  if (takes.length === 0) return 1;
  const mean = takes.reduce((a, t) => a + t, 0) / takes.length;
  if (!(mean > 0)) return 1;
  return Math.max(1, Math.floor((Math.max(...takes) / mean) * 10_000 + 0.5) / 10_000);
}

/** Rows summed by year over every year from the first to the last; a year with none takes 0. */
function byYear(rows: readonly { year: number; take: number }[]): YearTake[] {
  if (rows.length === 0) return [];
  const years = rows.map((r) => r.year);
  const out: YearTake[] = [];
  for (let year = Math.min(...years); year <= Math.max(...years); year++) {
    out.push({ year, take: rows.filter((r) => r.year === year).reduce((a, r) => a + r.take, 0) });
  }
  return out;
}

/**
 * The federal pool's record: the low-income homes of the new-construction award rows (the
 * transcription's, as `awardRowsOf` writes them) by application year, over the years the level is
 * the mean of, a year with none taking 0.
 */
export function federalYearTakes(awards: FundingFile['awards']): YearTake[] {
  const rows = awards.rows.filter((r) => r.newConstruction);
  return awards.years.map((year) => ({
    year,
    take: rows.filter((r) => r.year === year).reduce((a, r) => a + r.homes, 0)
  }));
}

/**
 * A state stream's record: its San Francisco dollars by year, over the years its money is the mean
 * or the share of. A stream with parts takes its share rows, the rows of the rounds a part reads
 * with `over` null (a part with a fixed denominator, as No Place Like Home's, is not one); a stream
 * without parts takes all its rows. A year in the span with no award takes 0.
 */
export function streamYearTakes(st: StateStream): YearTake[] {
  const shareRounds = new Set(
    (st.parts ?? []).filter((p) => p.over === null).flatMap((p) => p.rounds)
  );
  const rows =
    st.parts === undefined ? st.awards : st.awards.filter((r) => shareRounds.has(r.round));
  return byYear(rows.map((r) => ({ year: r.year, take: r.dollars })));
}

/** The label's words for a lapsing pool's hold: "lapsing yearly" at 1. */
const holdLabel = (holdYears: number): string =>
  holdYears > 1 ? `at most ${holdYears.toFixed(1)} years held` : 'lapsing yearly';

/** The method's sentence giving a lapsing pool's holdYears and its two figures. */
function holdText(takes: readonly YearTake[], holdYears: number, unit: 'homes' | 'dollars') {
  if (takes.length === 0) {
    return 'Its record has no year, so it keeps nothing at an arrival (holdYears 1).';
  }
  const total = takes.reduce((a, t) => a + t.take, 0);
  const best = takes.reduce((a, t) => (t.take > a.take ? t : a));
  const mean = total / takes.length;
  const span = `${takes[0].year} to ${takes[takes.length - 1].year}`;
  const fig = (x: number) =>
    unit === 'dollars'
      ? money(x)
      : `${count(Math.trunc(x))}${(x % 1)
          .toFixed(3)
          .slice(1)
          .replace(/\.?0+$/, '')}`;
  return (
    `On each arrival date it keeps at most holdYears less 1 times that day's arrival: holdYears ` +
    `is its record's largest year over its mean year, ${fig(best.take)}` +
    `${unit === 'homes' ? ' homes' : ''} (${best.year}) over ${fig(mean)} ` +
    `(${fig(total)} over the ${takes.length} years ${span}, a year with no award counting 0), ` +
    `${holdYears}, half up to four places and never under 1. The two figures are the record's. ` +
    "The mechanism is the model's own, tier 4: San Francisco has no pool of federal or state " +
    'money. Its projects apply to statewide rounds and win or lose them, and what they do not ' +
    "win goes to other cities' projects. A pool that fills at the mean year and holds at most " +
    'the best one stands in for that until awards are made round by round, which is the next ' +
    "package's."
  );
}

/** Each source's bound as the funding data gives it, by source id. */
export function fundingBoundsOf(file: FundingFile): Record<string, Bound> {
  const out: Record<string, Bound> = {};
  for (const s of file.city.sources) out[s.id] = s.bound;
  for (const s of file.state.streams) out[s.id] = s.bound;
  out[file.federal.id] = file.federal.bound;
  return out;
}

/** Dollars arriving from asOf to the day before anniversary 1. */
export function firstYearDollars(inflows: readonly Inflow[], asOf: Day): number {
  const end = anniversary(asOf, 1);
  let sum = 0;
  for (const f of inflows) {
    if (f.kind === 'once') {
      if (f.day >= asOf && f.day < end) sum += f.dollars;
      continue;
    }
    for (let k = 0; ; k++) {
      const day = anniversary(f.from, k);
      if (day >= end || (f.to !== null && day > f.to)) break;
      if (day >= asOf) sum += f.dollarsPerYear;
    }
  }
  return sum;
}

/** end(b): 'ends 2043-06-30' | 'ended 2026-06-30' | '$260.3 million left' | 'spent' | 'no end'. */
export function boundEnd(bound: Bound, asOf: Day): string {
  if (bound.kind === 'none') return 'no end';
  if (bound.kind === 'ends') {
    return `${dayOfIso(bound.on) < asOf ? 'ended' : 'ends'} ${bound.on}`;
  }
  return bound.dollars > 0 ? `${millions(bound.dollars)} left` : 'spent';
}

const cited = (b: Bound): string => `(tier ${b.tier}; ${b.cite.label}, ${b.cite.page})`;

/** The bound's sentence in a provenance method: the five templates of the finite-funding spec. */
export function boundSentence(
  bound: Bound,
  inflows: readonly Inflow[],
  asOf: Day,
  arrives: { month: number; day: number },
  opening = 0
): string {
  if (bound.kind === 'none') {
    return (
      `No end: ${bound.reason} ${cited(bound)}. The amount is held level from the first inflow ` +
      '(an assumption, not a forecast).'
    );
  }
  if (bound.kind === 'ends') {
    const on = dayOfIso(bound.on);
    if (on < asOf) {
      return (
        `Ended on ${bound.on}: the pool receives nothing and its programme is not in the ` +
        `baseline. ${bound.method} ${cited(bound)}.`
      );
    }
    const a0 = firstArrival(asOf, arrives);
    if (on < a0) {
      return (
        `Ends on ${bound.on}, before the first arrival on ${isoOf(a0)}: no yearly inflow ` +
        `arrives. ${bound.method} ${cited(bound)}.`
      );
    }
    let last = a0;
    for (let k = 1; anniversary(a0, k) <= on; k++) last = anniversary(a0, k);
    return (
      `Ends: the amount is held level from the first inflow to ${bound.on}; the last inflow is ` +
      `on ${isoOf(last)}. ${bound.method} ${cited(bound)}.`
    );
  }
  if (bound.dollars <= 0) {
    return (
      'Remaining: nothing; the pool receives nothing and its programme is not in the baseline. ' +
      `${bound.method} ${cited(bound)}.`
    );
  }
  const all = inflows.filter((f): f is Extract<Inflow, { kind: 'once' }> => f.kind === 'once');
  // an opening amount is the first inflow and is not part of the total paid
  const once = opening > 0 ? all.slice(1) : all;
  const final = once[once.length - 1];
  return (
    `Remaining: ${money(bound.dollars)}, paid at the yearly amount from the first inflow until ` +
    `used, ${once.length} inflows, the last ${money(final.dollars)} on ${isoOf(final.day)}. ` +
    `${bound.method} ${cited(bound)}.`
  );
}

/** One baseline pool before it is emitted: what the shares, check and provenance need. */
interface PoolSpec {
  pool: Pool;
  perHome: number;
  bound: Bound;
  arrives: { month: number; day: number };
  opening: number;
  /** dollars arriving in the first year */
  firstYear: number;
}

export function baselineFunding(
  file: FundingFile,
  mohcd: RawRow[],
  asOf: Day,
  profile: CalProfile,
  dates: Record<string, SourceDates> = {}
): {
  baselineFunding: NonNullable<Calibration['baselineFunding']>;
  report: FundingReport;
  /**
   * sc.funding.ami-undeclared: fired = undeclared homes, of = mohcd_affordable_units of the rows
   * used
   */
  tally: RuleTally;
  warnings: string[];
} {
  const { perHome, city, state } = file;
  const dateProblems = stateStreamDateProblems(dates, state.streams);
  if (dateProblems.length > 0) throw new CalibrationError(dateProblems.join('; '));
  const awards = streamAwardsPerHome(state);
  const uncovered = uncoveredPerHome('affordable', PROTOTYPES[0]);
  const perHomeSum = perHome.city + perHome.state + perHome.federal;
  if (perHomeSum !== uncovered) {
    throw new CalibrationError(
      `funding: perHome city + state + federal ${perHomeSum} is not the uncovered cost ${uncovered}`
    );
  }
  const spec = (
    pool: Omit<Pool, 'inflows'>,
    source: {
      dollarsPerYear: number;
      bound: Bound;
      lapse?: 'yearly';
      /** written on the pool only when it lapses */
      holdYears?: number;
      schedule?: readonly ScheduleRun[];
    },
    perHomeOf: number
  ): PoolSpec => {
    const arrives = dates[pool.id]?.arrives ?? { month: utcMonth(asOf), day: utcDate(asOf) };
    const opening = source.schedule === undefined ? (dates[pool.id]?.opening?.dollars ?? 0) : 0;
    const inflows =
      source.schedule === undefined
        ? boundInflows(source.bound, source.dollarsPerYear, asOf, arrives, opening)
        : scheduleInflows(source.schedule, asOf);
    return {
      pool: {
        id: pool.id,
        kind: pool.kind,
        label: pool.label,
        inflows,
        debt: pool.debt,
        leverage: pool.leverage,
        ...(source.lapse === undefined
          ? {}
          : { lapse: source.lapse, holdYears: source.holdYears ?? 1 })
      },
      perHome: perHomeOf,
      bound: source.bound,
      arrives,
      opening,
      firstYear: firstYearDollars(inflows, asOf)
    };
  };

  const federalTakes = federalYearTakes(file.awards);
  /** The City split's weight: every City source's dollarsPerYear, city.total with no schedule. */
  const cityWeight = city.sources.reduce((a, s) => a + s.dollarsPerYear, 0);
  const specs: PoolSpec[] = [
    ...city.sources.map((s) =>
      spec(
        {
          id: s.id,
          kind: s.kind,
          label: s.label,
          debt: s.debt === null ? null : { rate: s.debt.rate, termYears: s.debt.termYears },
          leverage: 1
        },
        s,
        (perHome.city * s.dollarsPerYear) / cityWeight
      )
    ),
    ...state.streams.map((s, k) =>
      spec(
        { id: s.id, kind: 'state', label: s.label, debt: null, leverage: 1 },
        {
          dollarsPerYear: streamYearly(s),
          bound: s.bound,
          lapse: state.lapse,
          holdYears: holdYearsOf(streamYearTakes(s).map((t) => t.take)),
          ...(s.schedule === undefined ? {} : { schedule: s.schedule })
        },
        awards[k].perHome
      )
    ),
    spec(
      { id: file.federal.id, kind: 'federal', label: file.federal.label, debt: null, leverage: 1 },
      { ...file.federal, holdYears: holdYearsOf(federalTakes.map((t) => t.take)) },
      perHome.federal
    )
  ];
  const nCity = city.sources.length;
  const nState = state.streams.length;
  /** Spec index i's stream, or undefined for a City or the federal pool. */
  const streamAt = (i: number): StateStream | undefined =>
    i >= nCity && i < nCity + nState ? state.streams[i - nCity] : undefined;
  /**
   * The City split, perHome.state and perHome.federal share as before; the state slot is dropped
   * and prices nothing. Each stream's share is its award per home over the uncovered cost.
   */
  const before = roundShares([
    ...specs.slice(0, nCity).map((s) => s.perHome),
    perHome.state,
    perHome.federal
  ]);
  const shares = specs.map((s, i) =>
    i < nCity
      ? before[i]
      : streamAt(i) !== undefined
        ? round6(s.perHome / uncovered)
        : before[before.length - 1]
  );

  const mohcdRows = parseMohcdRows(mohcd);
  const mix = mohcdMix(mohcdRows);
  /** A programme for each pool with an inflow, in pool order; null where there is none. */
  const programmeOf: (Programme | null)[] = specs.map(({ pool }, i) =>
    pool.inflows.length === 0
      ? null
      : {
          id: `baseline-${pool.id}`,
          label: `${pool.label}: grant toward an affordable home`,
          pool: pool.id,
          reach: 'affordable',
          instrument: { kind: 'grant', share: shares[i] },
          from: asOf,
          to: null,
          minHomes: mix.minHomes,
          tiers: { ...mix.tiers }
        }
  );
  const programmes = programmeOf.filter((p): p is Programme => p !== null);

  /** The check's pools: federal and City, never a state stream's (no home requires it). */
  const implied = specs.map((s, i) =>
    s.pool.kind === 'state' || programmeOf[i] === null || shares[i] <= 0 || s.firstYear <= 0
      ? null
      : s.firstYear / (shares[i] * uncovered)
  );
  const counted = implied.filter((x): x is number => x !== null);
  /** Pools with a programme and a share left out of the check for no first-year money. */
  const leftOut = specs
    .filter(
      (s, i) =>
        s.pool.kind !== 'state' && programmeOf[i] !== null && shares[i] > 0 && s.firstYear <= 0
    )
    .map((s) => s.pool.id);
  const leftOutText =
    leftOut.length === 0
      ? ''
      : `; a pool whose first money arrives after the first year is left out (${leftOut.join(', ')})`;
  const impliedHomesPerYear = halfUp(Math.min(...counted));
  const years = file.awards.years;
  const span: [number, number] = [years[0], years[years.length - 1]];
  const newRows = file.awards.rows.filter((r) => r.newConstruction);
  const observedHomesPerYear = halfUp(newRows.reduce((a, r) => a + r.homes, 0) / years.length);
  const warning = fundingWarning(impliedHomesPerYear, observedHomesPerYear, span);
  const awardWindow: [string, string] = [`${span[0]}-01-01`, `${span[1]}-12-31`];
  const fourPercent = newRows.filter((r) => r.credit === '4%');
  const homesOf = (rows: typeof newRows) => count(rows.reduce((a, r) => a + r.homes, 0));
  const awardText =
    `Of the ${newRows.length} new-construction awards of ${span[0]}–${span[1]}, ` +
    `${fourPercent.length} used the 4% credit (${homesOf(fourPercent)} of ${homesOf(newRows)} ` +
    'homes).';

  const fixture = profile.name === 'fixture';
  const mark = (p: Provenance): Provenance =>
    fixture ? { ...p, tier: 4, label: `${FIXTURE_PREFIX}${p.label}` } : p;

  const fy = city.fiscalYear;
  /** The arrival rule, written after a pool's bound sentence. */
  const arrivalText = (s: PoolSpec): string => {
    const a0 = firstArrival(asOf, s.arrives);
    const monthDay = `${s.arrives.day} ${MONTH_NAMES[s.arrives.month - 1]}`;
    const arrivals = s.pool.inflows.length - (s.opening > 0 ? 1 : 0);
    const rule =
      arrivals > 0
        ? `The first inflow is on ${isoOf(a0)}, the first ${monthDay} on or after the dataset ` +
          'date, then yearly on that date.'
        : '';
    const open =
      s.opening > 0
        ? `An opening amount of ${money(s.opening)} arrives on the dataset date, ${isoOf(asOf)}.`
        : '';
    return [rule, open].filter((t) => t !== '').join(' ');
  };
  const shareText = (i: number, dollarsPerHome: string) =>
    `Share: ${dollarsPerHome} a home ÷ ${money(uncovered)} uncovered (Exhibit F: cost ` +
    `${money(perHome.total)} less permanent loans and other ${money(perHome.permanentLoans + perHome.other)}) = ${shares[i]}.`;
  const blaSource = {
    label: `${city.cite.label}, p. 6, Exhibit E; p. 7, Exhibit F`,
    url: city.cite.url
  };

  const fyWindow = fiscalYearWindow(fy);
  const percent = (rate: number) => `${(rate * 100).toFixed(1)}%`;

  /** Today's sources, then the bound's cite unless an equal source is already there. */
  const withBoundCite = (sources: { label: string; url: string }[], b: Bound) => {
    const c = { label: `${b.cite.label}, ${b.cite.page}`, url: b.cite.url };
    return sources.some((x) => x.label === c.label && x.url === c.url) ? sources : [...sources, c];
  };
  const tierOfBound = (b: Bound): 2 | 3 => (b.tier === 3 ? 3 : 2);

  /** Each award row as a source, then the stream's cite, then its bound's, each once. */
  const streamSources = (st: StateStream) => {
    const out: { label: string; url: string }[] = [];
    const add = (label: string, url: string) => {
      if (!out.some((x) => x.label === label && x.url === url)) out.push({ label, url });
    };
    for (const r of st.awards) add(`${r.round}: ${r.cite.label}, ${r.cite.page}`, r.cite.url);
    add(`${st.cite.label}, ${st.cite.page}`, st.cite.url);
    return withBoundCite(out, st.bound);
  };
  const streamProvenance = (
    st: StateStream,
    s: PoolSpec,
    i: number,
    sentence: string,
    end: string,
    inflow: string
  ): Provenance => {
    const award = awards[i - city.sources.length];
    const rows = st.awards.filter((r) => countedHomes(r) !== null);
    const years = st.awards.map((r) => r.year);
    const paying = (st.schedule ?? []).filter((r) => r.dollarsPerYear > 0);
    const hold = s.pool.holdYears ?? 1;
    const label =
      st.schedule === undefined
        ? `${st.label}: ${millions(st.dollarsPerYear ?? 0)} a year, ${holdLabel(hold)} (${end})`
        : `${st.label}: dated, ${paying.length} run${paying.length === 1 ? '' : 's'} of ` +
          `${money(streamYearly(st))}, ${holdLabel(hold)} (${end})`;
    const perHomeText = award.fromMean
      ? `No award row of this stream gives a home count, so it takes the homes-weighted mean ` +
        `award per home of the streams that do: ${money(Math.round(award.perHome))} a home.`
      : `Award per home: ${money(award.dollars)} over the ${count(award.homes)} homes of its ` +
        `${rows.length} award row${rows.length === 1 ? '' : 's'} with a home count (rows ` +
        `without one leave their dollars out) = ${money(Math.round(award.perHome))} a home.`;
    const shareOf =
      `Share: ${money(Math.round(award.perHome))} a home ÷ ${money(uncovered)} uncovered = ` +
      `${shares[i]}; an application takes at most one state award, whole.`;
    let tail = `${sentence}${inflow}`;
    if (st.schedule !== undefined) {
      const left = st.schedule.filter((r) => dayOfIso(r.to) >= asOf);
      const b = st.bound;
      const ends =
        b.kind === 'ends'
          ? `Ends on its last paying run, ${b.on}. ${b.method} ${cited(b)}.`
          : sentence;
      const arrival =
        left.length === 0
          ? 'Every run ended before the dataset date: the pool receives nothing and its ' +
            'programme is not in the baseline.'
          : `Each run arrives on its own date, 1 July; a run that ends before the dataset date ` +
            `pays nothing. It pays ${left
              .map((r) => `${money(r.dollarsPerYear)} on ${r.from}`)
              .join(', ')}; the closing run of $0 lapses what the pool holds.`;
      tail = `${ends} ${arrival}`;
    }
    return {
      tier: st.tier === 1 || st.tier === 3 ? st.tier : 2,
      label,
      sources: streamSources(st),
      method:
        `${st.method} ${perHomeText} ${shareOf} ${tail} ` +
        holdText(streamYearTakes(st), hold, 'dollars'),
      n: rows.length,
      window: [`${Math.min(...years)}-01-01`, `${Math.max(...years)}-12-31`]
    };
  };

  const poolProvenance: Provenance[] = specs.map((s, i) => {
    const sentence = boundSentence(s.bound, s.pool.inflows, asOf, s.arrives, s.opening);
    const end = boundEnd(s.bound, asOf);
    const inflow = s.pool.inflows.length > 0 ? ` ${arrivalText(s)}` : '';
    if (i < city.sources.length) {
      const src = city.sources[i];
      const debt = src.debt;
      const debtText =
        debt === null
          ? ''
          : ` Debt terms: rate ${percent(debt.rate)}, ${debt.termYears} years (${debt.cite.page}` +
            `${debt.cite.quote === undefined ? '' : `: '${debt.cite.quote}'`}), the Analyst's ` +
            'assumption (tier 2); repayment is nominal.';
      if (src.schedule !== undefined) {
        const runs = src.schedule
          .map((r) => `${money(r.dollarsPerYear)} a year from ${r.from} to ${r.to}`)
          .join('; ');
        return mark({
          tier: 2,
          label: `${src.label}: dated, at most ${millions(src.dollarsPerYear)} a year (${end})`,
          sources: withBoundCite(
            [blaSource, { label: `${src.cite.label}, ${src.cite.page}`, url: src.cite.url }],
            s.bound
          ),
          method:
            `Inferred (tier 2): the measure's amounts beside the City's ${fy} spending. The ` +
            `measure pays ${runs}, each run on the anniversaries of its first day; a run that ` +
            'ends before the dataset date pays nothing. Exhibit F (p. 7): the City pays ' +
            `${money(perHome.city)} of an affordable home, split by each source's yearly amount: ` +
            `${money(perHome.city)} × ${money(src.dollarsPerYear)} (its largest run) ÷ ` +
            `${money(cityWeight)} = ${money(Math.round(s.perHome))} a home. ` +
            `${shareText(i, money(Math.round(s.perHome)))} Nominal dollars. ${src.note}${debtText}`,
          n: 1,
          window: fyWindow
        });
      }
      return mark({
        tier: tierOfBound(s.bound),
        label: `${src.label}: ${millions(src.dollarsPerYear)} a year, ${fy} (${end})`,
        sources: withBoundCite(
          debt === null
            ? [blaSource]
            : [blaSource, { label: `${debt.cite.label}, ${debt.cite.page}`, url: debt.cite.url }],
          s.bound
        ),
        method:
          `Recorded (tier 1): Exhibit E (p. 6): ${money(src.dollarsPerYear)} of the City's ` +
          `${money(city.total)} multifamily spending in ${fy}; Exhibit F (p. 7): the City pays ` +
          `${money(perHome.city)} of an affordable home. Inferred (tier 2): Exhibit F gives one ` +
          'figure for the City and no split by source. This source is taken to pay in proportion ' +
          `to its ${fy} spending: ${money(perHome.city)} × ${money(src.dollarsPerYear)} ÷ ` +
          `${money(cityWeight)} = ${money(Math.round(s.perHome))} a home. ` +
          `${shareText(i, money(Math.round(s.perHome)))} ${sentence}${inflow} ${fy} dollars, ` +
          `not adjusted. ${src.note}${debtText}`,
        n: 1,
        window: fyWindow
      });
    }
    const st = streamAt(i);
    if (st !== undefined) return mark(streamProvenance(st, s, i, sentence, end, inflow));
    const fc = file.federal.cite;
    return mark({
      tier: tierOfBound(s.bound),
      label:
        `${file.federal.label}: ${millions(file.federal.dollarsPerYear)} a year` +
        `${s.pool.lapse === undefined ? '' : `, ${holdLabel(s.pool.holdYears ?? 1)}`} (${end})`,
      sources: withBoundCite([{ label: `${fc.label}, ${fc.page}`, url: fc.url }], s.bound),
      method:
        `${file.federal.method} ${awardText} ${shareText(i, money(perHome.federal))} ` +
        `${sentence}${inflow} ${fy} dollars, not adjusted.` +
        (s.pool.lapse === undefined
          ? ''
          : ` ${holdText(federalTakes, s.pool.holdYears ?? 1, 'homes')}`),
      n: newRows.length,
      window: awardWindow
    });
  });

  const bandText = INCOME_TIERS.map(
    (t) =>
      `${t} ${AMI_BANDS.filter((b) => BAND_TIER[b] === t)
        .map((b) => b.replace(/^_/, ''))
        .join(', ')}`
  ).join('; ');
  const mixProvenance = mark({
    tier: 0,
    label: "Income mix and smallest size of the City's 100% affordable new construction",
    sources: [datasf('mohcdPipeline')],
    method:
      `The ${mix.used} MOHCD pipeline rows with general_housing_program '${MOHCD_PROGRAM}' and ` +
      `project_type '${NEW_CONSTRUCTION}'. Each AMI band is a ceiling, mapped by its upper bound ` +
      `to California's income categories (Health and Safety Code): ${bandText}. tiers are the ` +
      `four sums over ${mix.declared} band-coded homes, rounded to 6 decimals summing to 1; ` +
      `undeclared AMI: ${mix.undeclared} homes, left out. minHomes ${mix.minHomes} is the ` +
      'nearest-rank 10th percentile of total_project_units (sorted index ceil(0.1 × n) − 1), ' +
      "rows with 0 or blank homes left out. MOHCD's AMI is the City's published AMI table, not " +
      "the state's income limits (inferred).",
    n: mix.used,
    window: [MOHCD_SNAPSHOT, MOHCD_SNAPSHOT]
  });

  /** Every stream's and ended programme's rows of 2018 to 2025, each round once by name. */
  const roundsOnce = new Map<string, StateAwardRow>();
  for (const r of [...state.streams, ...state.ended].flatMap((x) => x.awards)) {
    if (r.year >= 2018 && r.year <= 2025 && !roundsOnce.has(r.round)) roundsOnce.set(r.round, r);
  }
  const rowsTotal = [...roundsOnce.values()].reduce((a, r) => a + r.dollars, 0);
  const acq = state.acquisitions;
  const acqText =
    acq === undefined
      ? 'Acquisitions: left out.'
      : `Acquisitions (Homekey, report only, priced by nothing): ${acq
          .map(
            (r) =>
              `${r.round} (${r.year}) ${money(r.dollars)} to ${r.projects.length} ` +
              `project${r.projects.length === 1 ? '' : 's'}`
          )
          .join('; ')}; ${acq.reduce((a, r) => a + r.projects.length, 0)} awards, ` +
        `${money(acq.reduce((a, r) => a + r.dollars, 0))}. Homekey Rounds 1 and 2: not read, ` +
        'left out.';
  const endedText = state.ended
    .map(
      (e) =>
        `Ended: ${e.id}, ${money(e.awards.reduce((a, r) => a + r.dollars, 0))}, last award ` +
        `${e.lastAward}.`
    )
    .join(' ');
  const groupProvenance = mark({
    tier: 4,
    label: 'State money: the group',
    sources: state.cites.map((c) => ({ label: `${c.label}, ${c.page}`, url: c.url })),
    method:
      `${state.method} Order (tier 4): ${state.streams.map((s) => s.id).join(', ')}.` +
      `${endedText === '' ? '' : ` ${endedText}`} ${acqText} Cross-check beside the Analyst's total: ` +
      `award rows 2018 to 2025, each round counted once: ${money(rowsTotal)}.`,
    n: roundsOnce.size,
    window: ['2018-01-01', '2025-12-31']
  });

  const awardSources: { label: string; url: string }[] = [];
  for (const r of file.awards.rows) {
    if (!awardSources.some((s) => s.url === r.cite.url)) {
      awardSources.push({ label: r.cite.label, url: r.cite.url });
    }
  }
  const checkProvenance = mark({
    tier: 2,
    label: 'Homes a year the baseline funding pays for, against award records',
    sources: awardSources,
    method:
      'Implied: over the federal and City pools with a programme and a share above 0 (a state ' +
      "stream's pool is left out: no home requires it), the least of their first " +
      `year's dollars ÷ (share × ${money(uncovered)}), rounded half up: ${impliedHomesPerYear}` +
      `${leftOutText}. ` +
      'Observed: the ' +
      `homes of the ${newRows.length} new-construction rows among the ${file.awards.rows.length} ` +
      `CTCAC new-construction award rows of ${years.join(', ')}, divided by the ${years.length} ` +
      `years, rounded half up: ${observedHomesPerYear}. Award homes are low-income units.`,
    n: newRows.length,
    window: awardWindow
  });

  const report: FundingReport = {
    rows: specs.map((s, i) => {
      const st = streamAt(i);
      const homes =
        st === undefined
          ? implied[i]
          : programmeOf[i] === null
            ? null
            : streamYearly(st) / s.perHome;
      return {
        programme: programmeOf[i]?.id ?? null,
        pool: s.pool.id,
        kind: s.pool.kind,
        fillTier: (tierOf(s.pool.kind) + 1) as 1 | 2 | 3,
        firstYear: s.firstYear,
        share: shares[i],
        impliedHomesPerYear: homes === null ? null : halfUp(homes),
        end: boundEnd(s.bound, asOf)
      };
    }),
    mix,
    check: { impliedHomesPerYear, observedHomesPerYear },
    warning,
    awardRows: file.awards.rows.length
  };

  const sample = mohcdRows
    .filter((r) => isUsed(r) && r.undeclared > 0)
    .map((r) => r.projectId)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const rosterTable = file.roster;
  let roster: FundingRoster | undefined;
  if (rosterTable !== undefined) {
    const sums = rosterSums(rosterTable);
    const c = rosterTable.cite;
    roster = {
      homes: sums.homes,
      developments: sums.developments,
      asOf: rosterTable.asOf,
      provenance: mark({
        tier: rosterTable.tier,
        label:
          `City roster: ${count(sums.homes)} homes in ${count(sums.developments)} developments ` +
          `(${MONTH_NAMES[Number(rosterTable.asOf.slice(5, 7)) - 1]} ${rosterTable.asOf.slice(0, 4)})`,
        sources: [{ label: `${c.label}, ${c.page}`, url: c.url }],
        method: rosterTable.method,
        n: sums.rows,
        window: [rosterTable.asOf, rosterTable.asOf]
      })
    };
  }

  return {
    baselineFunding: {
      pools: specs.map((s) => s.pool),
      programmes,
      provenance: [...poolProvenance, mixProvenance, groupProvenance],
      check: { impliedHomesPerYear, observedHomesPerYear, provenance: checkProvenance },
      ...(roster === undefined ? {} : { roster })
    },
    report,
    tally: { fired: mix.undeclared, of: mix.affordable, sample },
    warnings: warning === null ? [] : [warning]
  };
}

/** The report's funding lines: the record, the waiting stocks and the federal pool's lapse. */
export function fundingReportExtra(out: CalOutput): string[] {
  const bf = out.calibration?.baselineFunding;
  if (bf === undefined) return [];
  const record = bf.check.record;
  if (record === undefined) return ['Funding record: absent (no transcription).'];
  const lines: string[] = [];
  const totals = recordTotalsOf(record);
  const counted =
    totals === null
      ? ''
      : `${count(totals.awards)} awards, ${count(totals.homes)} low-income homes, `;
  lines.push(
    `Funding record: ${counted}${count(record.federalHomesPerYear)} a year (least and ` +
      `greatest three-year mean: ${record.federalHomesThreeYearRange.map((x) => count(x)).join(' to ')}).`
  );
  for (const w of record.waitingHomes) {
    lines.push(
      `Waiting for funds: ${count(w.homes)} homes in ${count(w.projects)} developments on ${w.asOf}.`
    );
  }
  const reportDate = WAITING_REPORT?.asOf;
  if (!isFixtureRecord(record) && !record.waitingHomes.some((w) => w.asOf === reportDate)) {
    lines.push('December 2025 count: left out (it could not be read).');
  }
  for (const p of bf.pools.filter((x) => x.lapse === 'yearly')) {
    const keep = Math.round(((p.holdYears ?? 1) - 1) * 10_000) / 10_000;
    lines.push(
      keep > 0
        ? `${p.label} lapses: at a yearly arrival it keeps unspent money up to ${keep} times ` +
            `that arrival (holdYears ${p.holdYears}); the rest is lost.`
        : `${p.label} lapses: at a yearly arrival its unspent money is lost (holdYears 1).`
    );
  }
  const asOf = out.calibration?.asOf;
  if (asOf !== undefined) lines.push(...stateGroupLines(bf, asOf));
  return lines;
}

const isoDay = (d: Day): string => isoOf(d);
const monthsAfter = (asOf: Day, months: number): Day => {
  const s = new Date(asOf * DAY_MS);
  return Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + months, s.getUTCDate()) / DAY_MS;
};

/** A state pool's bound and money as the report words them, from its inflows alone. */
function streamMoneyText(inflows: readonly Inflow[]): { money: string; bound: string } {
  const yearly = inflows.filter(
    (f): f is Extract<Inflow, { kind: 'yearly' }> => f.kind === 'yearly'
  );
  const paying = yearly.filter((f) => f.dollarsPerYear > 0);
  const closing = yearly.filter((f) => f.dollarsPerYear === 0);
  if (paying.length === 0) return { money: 'no money', bound: 'no end' };
  const first = paying[0];
  if (paying.length === 1 && first.to === null && closing.length === 0) {
    return { money: `${money(first.dollarsPerYear)} a year`, bound: 'no end' };
  }
  const close = closing.map((f) => `, $0 on ${isoDay(f.from)}`).join('');
  if (paying.length === 1 && first.to !== null && first.to > first.from && closing.length === 0) {
    return {
      money: `${money(first.dollarsPerYear)} a year`,
      bound: `ends ${isoDay(first.to)}`
    };
  }
  const same = paying.every((f) => f.dollarsPerYear === first.dollarsPerYear);
  const amount = same
    ? money(first.dollarsPerYear)
    : paying.map((f) => money(f.dollarsPerYear)).join(', ');
  const last = paying[paying.length - 1];
  const span =
    paying.length === 1
      ? `on ${isoDay(first.from)}`
      : `from ${isoDay(first.from)} to ${isoDay(last.from)}`;
  return {
    money: `${paying.length} run${paying.length === 1 ? '' : 's'} of ${amount} ${span}${close}`,
    bound: closing.length > 0 ? `ends ${isoDay(last.from)}` : `ends ${isoDay(last.to ?? last.from)}`
  };
}

/**
 * The report's state lines, from the calibration alone (state-streams-2): each stream's money,
 * rows, bound, award per home and homes a year; the stream order; the ended programmes; the state
 * pools' total in each calendar year of the window; the Analyst's cross-check; the acquisitions.
 * Nothing for a calibration with no state pool.
 */
export function stateGroupLines(
  bf: NonNullable<Calibration['baselineFunding']>,
  asOf: Day
): string[] {
  const states = bf.pools
    .map((pool, i) => ({ pool, prov: bf.provenance[i] as Provenance | undefined }))
    .filter((x) => x.pool.kind === 'state');
  if (states.length === 0) return [];
  const uncovered = uncoveredPerHome('affordable', PROTOTYPES[0]);
  const lines: string[] = [];
  const group = [...bf.provenance].reverse().find((p) => p.method.includes('Order (tier 4):'));
  const gm = group?.method ?? '';
  const order =
    /Order \(tier 4\): ([^.]+)\./.exec(gm)?.[1] ?? states.map((x) => x.pool.id).join(', ');
  lines.push(`State order (tier 4): ${order}`);
  for (const { pool, prov } of states) {
    const { money: what, bound } = streamMoneyText(pool.inflows);
    const programme = bf.programmes.find((p) => p.id === `baseline-${pool.id}`);
    const share = programme?.instrument.kind === 'grant' ? programme.instrument.share : null;
    const perHome = share === null ? null : Math.round(share * uncovered);
    const paying = pool.inflows.filter(
      (f) => (f.kind === 'yearly' ? f.dollarsPerYear : f.dollars) > 0
    );
    const yearly = Math.max(
      0,
      ...paying.map((f) => (f.kind === 'yearly' ? f.dollarsPerYear : f.dollars))
    );
    const homes =
      perHome === null || perHome <= 0
        ? 'homes a year: left out'
        : `${count(halfUp(yearly / perHome))} homes a year at its award per home`;
    const prelim =
      prov !== undefined && /preliminary/.test(prov.method)
        ? (/certification is due by (\d{4}-\d{2}-\d{2})/.exec(prov.method)?.[1] ?? null)
        : undefined;
    lines.push(
      [
        `State stream ${pool.id}: ${what}`,
        prov === undefined ? 'rows left out' : `${prov.n ?? 0} row${prov.n === 1 ? '' : 's'}`,
        bound,
        perHome === null ? 'award per home left out' : `award per home ${money(perHome)}`,
        homes,
        ...(prelim === undefined
          ? []
          : [prelim === null ? 'preliminary (date left out)' : `preliminary until ${prelim}`])
      ].join(', ')
    );
  }
  const ended = [...gm.matchAll(/Ended: ([^,]+), (\$[\d,]+), last award (\d{4}-\d{2}-\d{2})\./g)];
  for (const m of ended) lines.push(`Ended: ${m[1]}, ${m[2]}, last award ${m[3]}`);
  // an "Ended:" the pattern did not read is named, never dropped
  if ((gm.match(/Ended:/g) ?? []).length > ended.length) lines.push('Ended: left out (not read)');
  const horizon = monthsAfter(asOf, SIM_WINDOW_MONTHS);
  const first = new Date(asOf * DAY_MS).getUTCFullYear();
  const last = new Date(horizon * DAY_MS).getUTCFullYear();
  const byYear = new Map<number, number>();
  for (const { pool } of states) {
    for (const f of pool.inflows) {
      const per = f.kind === 'yearly' ? f.dollarsPerYear : f.dollars;
      for (const d of inflowArrivals(f, asOf, horizon)) {
        const y = new Date(d * DAY_MS).getUTCFullYear();
        byYear.set(y, (byYear.get(y) ?? 0) + per);
      }
    }
  }
  const years: string[] = [];
  for (let y = first; y <= last; y++) years.push(`${y}: ${money(byYear.get(y) ?? 0)}`);
  lines.push(`State pools by year: ${years.join('; ')}`);
  const analyst = /more than (\$[\d.,]+ (?:billion|million))/.exec(gm)?.[1];
  const rows = /award rows 2018 to 2025, each round counted once: (\$[\d,]+)/.exec(gm)?.[1];
  lines.push(
    `Analyst cross-check: ${analyst === undefined ? 'Analyst total: left out' : `more than ${analyst} (Budget and Legislative Analyst, since 2018)`}; ` +
      `award rows 2018 to 2025: ${rows ?? 'left out'} (each round counted once)`
  );
  const acq = /(\d+) awards, (\$[\d,]+)\./.exec(gm);
  lines.push(
    acq === null || !/Acquisitions \(Homekey/.test(gm)
      ? 'Acquisitions (Homekey): left out'
      : `Acquisitions (Homekey): ${acq[1]} awards, ${acq[2]}` +
          `${/Homekey Rounds 1 and 2: not read/.test(gm) ? '; Homekey Rounds 1 and 2: not read, left out' : ''}`
  );
  return lines;
}
