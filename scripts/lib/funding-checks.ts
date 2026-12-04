// The record check's money lines: a current-law world run, read from its events, ledger, money
// series and statics, held to the funding record. The lines are appended to the check's own,
// before its exit code. One line is a gate (homes awarded a year); every other line is a report.
import { FIXTURE_LABEL } from '../../pipeline/lib/fzp-cal/ctcac';
import { dayOf, isoOf } from '../../src/lib/sim/world/dates';
import { monthOfDay } from '../../src/lib/sim/world/months';
import { recordedYearly } from '../../src/lib/sim/world/policy/money';
import type { Statics } from '../../src/lib/sim/world/statics';
import {
  BACKING_CITY,
  BACKING_OWN,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type World
} from '../../src/lib/sim/world/types';
import { MONTH_DAYS, type Day } from '../../src/lib/timelapse/time';
import type { Calibration, FundingRecord } from '../../src/lib/timelapse/types';
import type { CheckLine, WorldRun } from '../record-check';

/** `kind` of an affordable row. */
const KIND_AFFORDABLE = 1;

/** The funding record's money fields (K1), written together by the pipeline's affordable fit. */
const K1_FIELDS = [
  'awardedHomesPerYear',
  'awardedHomesThreeYearRange',
  'firstTryShare',
  'ownShare',
  'stateMoneyShare',
  'pipelineHomes',
  'monthsSiteToConstruction'
] as const satisfies readonly (keyof FundingRecord)[];

export interface FundingWindow {
  years: [number, number, number];
  from: Day; // 1 January of the first year
  to: Day; // 31 December of the third
}

/** The first three calendar years that start after asOf. */
export function fundingWindow(asOf: Day): FundingWindow {
  const first = Number(isoOf(asOf).slice(0, 4)) + 1;
  return {
    years: [first, first + 1, first + 2],
    from: dayOf(first, 1, 1),
    to: dayOf(first + 2, 12, 31)
  };
}

/** The line keys, as printed; `ACCEPTED_MISSES` and the tests use these. */
export const FUNDING_LINE = {
  awarded: 'funding: homes awarded, three years',
  firstTry: 'funding: first-try share',
  own: 'funding: own share of homes awarded',
  state: 'funding: State money share of City-backed awards',
  /** `${pipeline}, against ${asOf}` per record entry. */
  pipeline: 'funding: City pipeline, third December',
  siteLow: 'funding: months from site to construction, 10th percentile',
  siteHigh: 'funding: months from site to construction, 90th percentile',
  awardLongest: 'funding: days from award to construction, longest',
  awardMedian: 'funding: days from award to construction, median',
  /** `${roundDollars}, ${pool}, ${year}`. */
  roundDollars: 'funding: committed dollars',
  siteHomes: "funding: homes of the City's sites, median"
} as const;

/** Linear-interpolation quantile (type 7) of `xs`, `q` in [0, 1]; null for no values. */
export function quantile(xs: readonly number[], q: number): number | null {
  if (xs.length === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below] + (at - below) * (sorted[above] - sorted[below]);
}

/** A line's record: its target, and the tolerance and n where the record gives them. */
interface Recorded {
  target: number;
  tol?: number;
  n?: number | null;
}

/** A report line; with no record it prints "no record". */
function report(
  check: string,
  sim: number | null,
  simN: number,
  recorded: Recorded | null
): CheckLine {
  if (recorded === null)
    return { check, status: 'report', sim, simN, target: null, tol: null, n: null, noRecord: true };
  const { target, tol = null, n = null } = recorded;
  return { check, status: 'report', sim, simN, target, tol, n };
}

const share = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

/**
 * K1's State money share: of `awards`' City-backed rows, the count, and those holding State housing
 * money, a State pool other than one riding with the closing programme's rounds (the State's tax
 * credits). A row's pools are those of its programmes (the dataset's, then `programmes`, a frame's)
 * and, for a recorded row, the pools its record was awarded. The record check's line and
 * `scripts/money-measure.ts` both count it here.
 */
export function stateMoneyShareOf(
  world: World,
  statics: Statics,
  cal: Calibration,
  programmes: readonly { id: string; pool: string }[],
  awards: readonly number[]
): { awards: number; withState: number } {
  const p = world.projects;
  const funding = cal.baselineFunding;
  const rounds = cal.rounds?.programmes ?? [];
  const closing = rounds.find((r) => r.closes);
  const ridesWith = new Set(
    rounds
      .filter((r) => closing && r.rides?.how === 'with' && r.rides.on === closing.pool)
      .map((r) => r.pool)
  );
  const statePools = new Set(
    (funding?.pools ?? [])
      .filter((q) => q.kind === 'state' && !ridesWith.has(q.id))
      .map((q) => q.id)
  );
  const poolOf = new Map<string, string>();
  for (const g of funding?.programmes ?? []) poolOf.set(g.id, g.pool);
  for (const g of programmes) poolOf.set(g.id, g.pool);
  const poolsHeld = (row: number): string[] => {
    const held = p.programmes[row] === '' ? [] : p.programmes[row].split(',');
    const pools = held.flatMap((g) => {
      const q = poolOf.get(g);
      return q === undefined ? [] : [q];
    });
    if (p.origin[row] === ORIGIN_PIPELINE)
      pools.push(...(statics.projects[p.src[row]]?.affordable?.awarded ?? []));
    return pools;
  };
  const cityAwards = awards.filter((row) => p.backing[row] === BACKING_CITY);
  const withState = cityAwards.filter((row) => poolsHeld(row).some((q) => statePools.has(q)));
  return { awards: cityAwards.length, withState: withState.length };
}

/** The lines of tbl-lines, in the table's order. */
export function fundingCheckLines(run: WorldRun, cal: Calibration): CheckLine[] {
  const win = fundingWindow(cal.asOf);
  const thirdDecember = monthOfDay(cal.asOf, win.to);
  const world = run.world;
  if (world.month < thirdDecember)
    throw new Error(
      `funding checks need model month ${thirdDecember}; the run reached ${world.month}`
    );
  const { events, money, statics } = run;
  if (!events || !money || !statics)
    throw new Error("funding checks need the run's events, money series and statics");

  const funding = cal.baselineFunding;
  const record = funding?.check.record;
  // The award-to-construction and round-dollar lines read their figures from the rounds model and
  // the pools, not the record: they stand beside a record that carries the money fields.
  const moneyRecord = record !== undefined && K1_FIELDS.some((k) => record[k] !== undefined);
  const fixture = record?.provenance[0]?.label.startsWith(FIXTURE_LABEL) ?? false;
  const p = world.projects;
  const inWindow = (d: Day): boolean => d >= win.from && d <= win.to;

  // Each row's first start, award and entry to construction, from the run's events.
  const started = new Map<number, Day>();
  const awarded = new Map<number, Day>();
  const built = new Map<number, Day>();
  for (const e of events) {
    const days =
      e.kind === 'start'
        ? started
        : e.kind === 'award'
          ? awarded
          : e.kind === 'enter' && e.stage === 'construction'
            ? built
            : null;
    if (days !== null && !days.has(e.row)) days.set(e.row, e.day);
  }
  const awards = [...awarded].filter(([, d]) => inWindow(d)).map(([row]) => row);
  const homesOf = (rows: readonly number[]): number =>
    rows.reduce((total, row) => total + p.units[row], 0);
  const homes = homesOf(awards);

  const lines: CheckLine[] = [];

  // The gate: homes awarded a year, the mean of the window's three years.
  const range = record?.awardedHomesThreeYearRange;
  const perYear = homes / 3;
  if (range) {
    const [lo, hi] = range;
    const status = fixture ? 'report' : perYear >= lo && perYear <= hi ? 'pass' : 'miss';
    lines.push({
      ...report(FUNDING_LINE.awarded, perYear, awards.length, {
        target: (lo + hi) / 2,
        tol: (hi - lo) / 2,
        n: record.provenance[0]?.n ?? null
      }),
      status
    });
  } else lines.push(report(FUNDING_LINE.awarded, perYear, awards.length, null));

  // First try: a row stops applying once awarded, so its lost rounds at the run's end are those
  // before its award.
  const first = awards.filter((row) => p.lost[row] === 0).length;
  const firstTry = record?.firstTryShare;
  lines.push(
    report(
      FUNDING_LINE.firstTry,
      share(first, awards.length),
      awards.length,
      firstTry ? { target: firstTry.first / firstTry.awarded } : null
    )
  );

  const own = homesOf(awards.filter((row) => p.backing[row] === BACKING_OWN));
  const ownShare = record?.ownShare;
  lines.push(
    report(
      FUNDING_LINE.own,
      share(own, homes),
      awards.length,
      ownShare ? { target: ownShare.own / ownShare.homes } : null
    )
  );

  // State money: K1's share, counted where `scripts/money-measure.ts` counts it.
  const state = stateMoneyShareOf(
    world,
    statics,
    cal,
    run.timeline?.frameAt(thirdDecember).finance?.programmes ?? [],
    awards
  );
  const stateShare = record?.stateMoneyShare;
  lines.push(
    report(
      FUNDING_LINE.state,
      share(state.withState, state.awards),
      state.awards,
      stateShare ? { target: stateShare.withState / stateShare.awards } : null
    )
  );

  // The City's pipeline at the third December's row.
  const third = win.years[2];
  const decemberRow = run.months.findIndex(
    (d) => d >= dayOf(third, 12, 1) && d <= dayOf(third, 12, 31)
  );
  const pipeline = decemberRow < 0 ? null : (money.pipeline[decemberRow] ?? null);
  const entries = record?.pipelineHomes ?? [];
  if (entries.length === 0) lines.push(report(FUNDING_LINE.pipeline, pipeline, 0, null));
  for (const entry of entries)
    lines.push(
      report(`${FUNDING_LINE.pipeline}, against ${entry.asOf}`, pipeline, 0, {
        target: entry.homes
      })
    );

  // Months from a site to construction: affordable rows started in the window that entered
  // construction by the run's end.
  const siteMonths: number[] = [];
  for (const [row, start] of started) {
    const construction = built.get(row);
    if (p.kind[row] !== KIND_AFFORDABLE || !inWindow(start) || construction === undefined) continue;
    siteMonths.push((construction - start) / MONTH_DAYS);
  }
  const site = record?.monthsSiteToConstruction;
  lines.push(
    report(
      FUNDING_LINE.siteLow,
      quantile(siteMonths, 0.1),
      siteMonths.length,
      site ? { target: site.low } : null
    ),
    report(
      FUNDING_LINE.siteHigh,
      quantile(siteMonths, 0.9),
      siteMonths.length,
      site ? { target: site.high } : null
    )
  );

  // Days from award to construction, against the closing programme's deadline.
  const rounds = cal.rounds?.programmes ?? [];
  const closing = rounds.find((r) => r.closes);
  const awardDays: number[] = [];
  for (const row of awards) {
    const construction = built.get(row);
    if (construction !== undefined) awardDays.push(construction - awarded.get(row)!);
  }
  const deadline =
    moneyRecord && closing?.startWithin ? { target: closing.startWithin.days } : null;
  lines.push(
    report(
      FUNDING_LINE.awardLongest,
      awardDays.length === 0 ? null : Math.max(...awardDays),
      awardDays.length,
      deadline
    ),
    report(FUNDING_LINE.awardMedian, quantile(awardDays, 0.5), awardDays.length, deadline)
  );

  // Each round pool's committed dollars a year; a commitment on the dataset date is a recorded
  // award booked at load, not the year's.
  for (const programme of rounds) {
    const pool = funding?.pools.find((q) => q.id === programme.pool);
    const recorded = moneyRecord && pool ? { target: recordedYearly(pool) } : null;
    for (const year of win.years) {
      const from = dayOf(year, 1, 1);
      const to = dayOf(year, 12, 31);
      let dollars: number | null = null;
      let commits = 0;
      if (run.ledger) {
        dollars = 0;
        for (const e of run.ledger)
          if (
            e.kind === 'commit' &&
            e.pool === programme.pool &&
            e.day >= from &&
            e.day <= to &&
            e.day !== cal.asOf
          ) {
            dollars += e.dollars;
            commits++;
          }
      }
      lines.push(
        report(
          `${FUNDING_LINE.roundDollars}, ${programme.pool}, ${year}`,
          dollars,
          commits,
          recorded
        )
      );
    }
  }

  // The homes of the sites the City's calls started in the window, beside the median of the
  // calibration's `call.homes`, the sizes a call's sites take.
  const siteHomes: number[] = [];
  for (const [row, start] of started)
    if (
      p.origin[row] === ORIGIN_SIM &&
      p.backing[row] === BACKING_CITY &&
      p.kind[row] === KIND_AFFORDABLE &&
      inWindow(start)
    )
      siteHomes.push(p.units[row]);
  const callHomes = cal.affordable?.call.homes ?? [];
  lines.push(
    report(
      FUNDING_LINE.siteHomes,
      quantile(siteHomes, 0.5),
      siteHomes.length,
      moneyRecord && callHomes.length > 0
        ? { target: quantile(callHomes, 0.5)!, n: callHomes.length }
        : null
    )
  );
  return lines;
}
