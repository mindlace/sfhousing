// The Funding tab's view model (funding-ui spec 4.5, 4.7, 4.8, 4.8a): baseline groups, the
// bundle on a day and its coverage steps, pool and programme previews, sentences and field
// sources. Pure. The page never adds shares itself: every coverage and per-home split here is
// `fundBundle`, the function the engine prices bundles with.
import {
  AVERAGE_DRAWN,
  CERTAIN_TOLERANCE,
  DEBT_LIMITS,
  DRAW_UP_FRONT,
  MARKET_TERMS,
  PROTOTYPES,
  coverage,
  debtService,
  fundBundle,
  grantEquivalentPerHome,
  isCertain,
  missingTerms,
  oddsShift,
  resolveTerms,
  termsNeeded,
  uncoveredPerHome,
  type BundleFunding,
  type BundleItem
} from '$lib/sim/finance';
import type { FinanceLevers } from '$lib/sim/levers/types';
import { CITY_POOL_KINDS } from '$lib/sim/world/score/finance';
import {
  firstStreamOnly,
  inflowArrivals,
  requiredAbsentShare,
  streamPoolsOf
} from '$lib/sim/world/rules/funding';
import {
  formatDollars,
  formatDollarsExact,
  formatMonthYear,
  formatOddsChange
} from '$lib/fzp/format';
import { firstOfMonth } from '$lib/sim/world/dates';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import { monthLastDay } from '$lib/sim/world/months';
import { formatCount, formatPercent } from '$lib/scoreboard/format';
import { isNoCeiling } from '$lib/timelapse/model';
import {
  INCOME_TIERS,
  type Calibration,
  type Day,
  type Dollars,
  type IncomeTier,
  type Instrument,
  type Pool,
  type PoolKind,
  type Programme,
  type ProjectKind,
  type Provenance,
  type RoundsModel,
  type TermKey
} from '$lib/timelapse/types';
import {
  AS_TODAY,
  CUSTOM_MARK,
  CUSTOM_MIX_CLAUSE,
  GROUP_NAME,
  GROUP_OWNER,
  GUARANTEE_NEEDS_TERM,
  NO_CEILING,
  NO_MONEY_ADDED,
  SUMMARY_GROUP_NAME,
  TERM_NAME,
  ratePercent,
  summaryScaleText,
  typedTermSummary
} from './funding-copy';
import { fundingLine, type CardFunding } from '$lib/fzp/card';
import {
  valueSource,
  type FundingPreset,
  type PoolField,
  type ProgrammeField,
  yearsAfter
} from './funding-presets';
import { POOL_KIND_DEFAULTS } from './funding-sources';
import { nextRound, type RoundAt, type RoundSchedule } from './round-view';
import { DEFAULT_POLICY, canonicalJson, type SimPolicy } from './policy';

export type Baseline = NonNullable<Calibration['baselineFunding']>;
export type GroupId = 'city' | 'state' | 'federal';

/** The selected row in the tab. */
export type FundingRowId =
  { kind: 'baselineGroup'; group: 'city' | 'state' | 'federal' } | { kind: 'pool'; id: string };

/** The affordable bundle from a day on, priced by `fundBundle`, ignoring pool balances. */
export interface CoverageStep {
  from: Day;
  coverage: number;
  certain: boolean;
  /** Whole dollars: the sum of the City items' `grantEquivalent`. */
  cityPerHome: Dollars;
  /** Whole dollars: the sum of the City items' `lent`, shown apart. */
  cityLentPerHome: Dollars;
  /** The largest `minHomes` among the step's programmes. */
  minHomes: number;
}

export interface PoolPreview {
  perYear: Dollars | null;
  once: Dollars;
  repayment: { perYear: number; total: number } | null;
  lendingCap: Dollars | null;
}

export interface ProgrammePreview {
  kind: ProjectKind;
  perHome: { low: Dollars; high: Dollars };
  /** The item's `grantEquivalent` in today's bundle; null for private reach. */
  inBundle: Dollars | null;
  /** The item's `lent` in today's bundle; null for private reach. */
  lentInBundle: Dollars | null;
  coverage: { low: number; high: number };
  /** Log-odds shifts (format with `formatOddsChange`); null without a slope. */
  oddsChange: { low: number; high: number } | null;
  sourced: boolean;
  needsTerm: TermKey | null;
}

export type FieldSource =
  { kind: 'sourced'; provenance: Provenance } | { kind: 'custom' } | { kind: 'choice' };

/** City is `CITY_POOL_KINDS`; `state` and `federal` are their own groups. */
export function groupOf(kind: PoolKind): GroupId {
  if (CITY_POOL_KINDS.has(kind)) return 'city';
  return kind === 'state' ? 'state' : 'federal';
}

/** Baseline pools, then the added ones. */
export function poolsOf(f: FinanceLevers, baseline: Baseline | undefined): Pool[] {
  return [...(baseline?.pools ?? []), ...f.pools];
}

/** The latest `baselineScale` entry for `pool` at or before `day`, or undefined. */
function entryAt(f: FinanceLevers, pool: string, day: Day, kind?: Pool['kind']) {
  let best: FinanceLevers['baselineScale'][number] | undefined;
  for (const e of f.baselineScale) {
    // An entry naming `state` is the state group: it holds for every state-kind pool.
    const names = e.pool === pool || (kind === 'state' && e.pool === 'state');
    if (names && e.from <= day && (best === undefined || e.from >= best.from)) best = e;
  }
  return best;
}

/** A pool is off on `day` when its latest entry at or before `day` has scale 0 (F7). */
export function isOff(f: FinanceLevers, pool: string, day: Day, kind?: Pool['kind']): boolean {
  return entryAt(f, pool, day, kind)?.scale === 0;
}

const termsOf = (f: FinanceLevers) => resolveTerms(MARKET_TERMS, f.terms);

/**
 * The affordable bundle on `day`: baseline then added programmes reaching affordable homes,
 * active on `day`, whose pool is not off. A programme needing a term that resolves to null goes
 * to `needsTerm` instead of `items`, since pricing it would throw.
 */
export function bundleOn(
  f: FinanceLevers,
  baseline: Baseline | undefined,
  day: Day
): { programmes: Programme[]; items: BundleItem[]; needsTerm: { id: string; term: TermKey }[] } {
  const pools = new Map(poolsOf(f, baseline).map((p) => [p.id, p]));
  const terms = termsOf(f);
  const programmes: Programme[] = [];
  const items: BundleItem[] = [];
  const needsTerm: { id: string; term: TermKey }[] = [];
  for (const g of [...(baseline?.programmes ?? []), ...f.programmes]) {
    if (g.reach !== 'affordable' || g.from > day || (g.to !== null && g.to < day)) continue;
    const pool = pools.get(g.pool);
    if (pool === undefined || isOff(f, pool.id, day, pool.kind)) continue;
    const missing = missingTerms(g.instrument, terms);
    if (missing.length > 0) {
      needsTerm.push({ id: g.id, term: missing[0] });
      continue;
    }
    programmes.push(g);
    items.push({ instrument: g.instrument, poolKind: pool.kind });
  }
  return { programmes, items, needsTerm };
}

/**
 * `bundleOn(day)` priced by `fundBundle` for an affordable home, as the award rule prices it: the
 * share of the required federal grant not offered that day is held back from the City, and of the
 * state streams offered that day only the first's award is priced, as an application served with
 * every pool full would have it (sec-design-state-awards).
 */
export function priceOn(
  f: FinanceLevers,
  baseline: Baseline | undefined,
  day: Day
): { programmes: Programme[]; funding: BundleFunding } {
  const pools = poolsOf(f, baseline);
  const on = bundleOn(f, baseline, day);
  const streams = streamPoolsOf(pools, on.programmes);
  const keep = firstStreamOnly(
    streams,
    on.programmes.map((_, i) => i)
  );
  const programmes = keep.map((i) => on.programmes[i]);
  const items = keep.map((i) => on.items[i]);
  const absent = requiredAbsentShare(
    pools,
    [...(baseline?.programmes ?? []), ...f.programmes],
    new Set(programmes.map((g) => g.id)),
    'affordable'
  );
  return {
    programmes,
    funding: fundBundle(items, 'affordable', PROTOTYPES[0], termsOf(f), {
      requiredAbsentShare: absent
    })
  };
}

/** Sums of `grantEquivalent` and `lent` over the priced items whose pool is in `group`. */
function groupSums(
  f: FinanceLevers,
  baseline: Baseline | undefined,
  priced: { programmes: Programme[]; funding: BundleFunding },
  group: GroupId
): { perHome: number; lent: number } {
  const kinds = new Map(poolsOf(f, baseline).map((p) => [p.id, p.kind]));
  let perHome = 0;
  let lent = 0;
  priced.programmes.forEach((g, i) => {
    const kind = kinds.get(g.pool);
    if (kind === undefined || groupOf(kind) !== group) return;
    perHome += priced.funding.items[i].grantEquivalent;
    lent += priced.funding.items[i].lent;
  });
  return { perHome, lent };
}

function stepOn(f: FinanceLevers, baseline: Baseline, day: Day): CoverageStep {
  const priced = priceOn(f, baseline, day);
  const city = groupSums(f, baseline, priced, 'city');
  return {
    from: day,
    coverage: priced.funding.coverage,
    certain: isCertain(priced.funding.coverage),
    cityPerHome: Math.round(city.perHome),
    cityLentPerHome: Math.round(city.lent),
    minHomes: priced.programmes.reduce((m, g) => Math.max(m, g.minHomes), 0)
  };
}

/**
 * One step per day the affordable bundle changes, from `asOf` to `horizon`: candidate days are
 * every programme's `from`, every day after a `to`, and every `baselineScale` date; a step is
 * written only when the coverage or the City's part changes.
 */
export function coverageSteps(
  f: FinanceLevers,
  baseline: Baseline,
  asOf: Day,
  horizon: Day
): CoverageStep[] {
  const days = new Set<Day>();
  for (const g of [...baseline.programmes, ...f.programmes]) {
    if (g.reach !== 'affordable') continue;
    days.add(g.from);
    if (g.to !== null) days.add(g.to + 1);
  }
  for (const e of f.baselineScale) days.add(e.from);
  const candidates = [...days].filter((d) => d > asOf && d <= horizon).sort((a, b) => a - b);
  const steps = [stepOn(f, baseline, asOf)];
  for (const day of candidates) {
    const s = stepOn(f, baseline, day);
    const last = steps[steps.length - 1];
    if (
      Math.abs(s.coverage - last.coverage) > CERTAIN_TOLERANCE ||
      s.cityPerHome !== last.cityPerHome
    ) {
      steps.push(s);
    }
  }
  return steps;
}

/** Whether the bundle on `day` holds programmes of different `minHomes` (4.5, project size). */
export function coverageSizeMixed(
  f: FinanceLevers,
  baseline: Baseline | undefined,
  day: Day
): boolean {
  return new Set(bundleOn(f, baseline, day).programmes.map((g) => g.minHomes)).size > 1;
}

/**
 * The money `pool` receives in the year from `asOf`: its `once` and `yearly` arrivals on days
 * `asOf` to `yearsAfter(asOf, 1) - 1`, times the scale in force on `asOf` (1 without an entry),
 * rounded to whole dollars. Null for a pool with a yearly inflow whose amount `isNoCeiling` (an
 * older dataset's federal pool), which has no yearly amount to show.
 */
export function poolYearAmount(f: FinanceLevers, pool: Pool, asOf: Day): Dollars | null {
  if (pool.inflows.some((x) => x.kind === 'yearly' && isNoCeiling(x.dollarsPerYear))) return null;
  const last = yearsAfter(asOf, 1) - 1;
  let sum = 0;
  for (const x of pool.inflows) {
    const amount = x.kind === 'once' ? x.dollars : x.dollarsPerYear;
    sum += inflowArrivals(x, asOf, last).length * amount;
  }
  return Math.round(sum * (entryAt(f, pool.id, asOf)?.scale ?? 1));
}

export interface BaselineGroup {
  group: GroupId;
  name: string;
  pools: Pool[];
  /** The sum of the pools' `poolYearAmount`, the null ones left out. */
  perYear: Dollars;
  /** Every pool of the group has no ceiling (`poolYearAmount` null): its amount reads "No ceiling". */
  noCeiling: boolean;
  /** Every pool of the group is off at the present. */
  off: boolean;
  perHome: Dollars;
  lentPerHome: Dollars;
  /** The earliest dated change on the group's pools. */
  changesFrom: Day | null;
  /** The group's baseline programmes. */
  programmes: Programme[];
}

const GROUPS: GroupId[] = ['city', 'state', 'federal'];

/** Today's funding by group (4.5); groups with no pool are left out. */
export function baselineGroups(f: FinanceLevers, baseline: Baseline, asOf: Day): BaselineGroup[] {
  const priced = priceOn(f, baseline, asOf);
  const out: BaselineGroup[] = [];
  for (const group of GROUPS) {
    const pools = baseline.pools.filter((p) => groupOf(p.kind) === group);
    if (pools.length === 0) continue;
    const ids = new Set(pools.map((p) => p.id));
    const amounts = pools.map((p) => poolYearAmount(f, p, asOf));
    const sums = groupSums(f, baseline, priced, group);
    const dates = f.baselineScale
      .filter((e) => ids.has(e.pool) || (group === 'state' && e.pool === 'state'))
      .map((e) => e.from);
    out.push({
      group,
      name: GROUP_NAME[group],
      pools,
      perYear: amounts.reduce<number>((s, a) => s + (a ?? 0), 0),
      noCeiling: amounts.every((a) => a === null),
      off: pools.every((p) => isOff(f, p.id, asOf, p.kind)),
      perHome: Math.round(sums.perHome),
      lentPerHome: Math.round(sums.lent),
      changesFrom: dates.length === 0 ? null : Math.min(...dates),
      programmes: baseline.programmes.filter((g) => ids.has(g.pool))
    });
  }
  return out;
}

export interface RoundRow {
  /** The pool that holds the programme's rounds. */
  pool: string;
  label: string;
  /** The first round on or after the day; null: no round to come in the window. */
  next: RoundAt | null;
  /**
   * Labels listed under it: the pools riding on it, then the added State sources of its
   * programme.
   */
  under: string[];
}

/**
 * A State or federal group's programmes that hold rounds, in the rounds model's order (money-page
 * spec, "The Funding tab"). A rider has no row: its label is listed under the programme it rides
 * on; so is an added State source, under the programme `schedule.programmeOf` names, lifted to
 * that programme's holder when it is itself a rider. With no schedule every `next` is null.
 */
export function roundRows(
  baseline: Baseline,
  rounds: RoundsModel,
  f: FinanceLevers,
  schedule: RoundSchedule | null,
  group: 'state' | 'federal',
  day: Day
): RoundRow[] {
  const kindOf = new Map(baseline.pools.map((p) => [p.id, p.kind]));
  const byPool = new Map(rounds.programmes.map((g) => [g.pool, g]));
  const holderOf = (pool: string): string => byPool.get(pool)?.rides?.on ?? pool;
  const added = [...(schedule?.programmeOf ?? [])];
  const labelOf = (id: string): string =>
    f.pools.find((p) => p.id === id)?.label ?? schedule?.labels.get(id) ?? id;
  const out: RoundRow[] = [];
  for (const g of rounds.programmes) {
    if (g.rides !== null) continue;
    const kind = kindOf.get(g.pool);
    if (kind === undefined || groupOf(kind) !== group) continue;
    out.push({
      pool: g.pool,
      label: g.label,
      next: schedule === null ? null : nextRound(schedule, g.pool, day),
      under: [
        ...rounds.programmes.filter((r) => r.rides?.on === g.pool).map((r) => r.label),
        ...added.filter(([, to]) => holderOf(to) === g.pool).map(([id]) => labelOf(id))
      ]
    });
  }
  return out;
}

export interface ScaleLine {
  group: GroupId;
  pools: string[];
  name: string;
  from: Day;
  scale: number;
  /** Every pool of the line was switched off the day before (scale 0). */
  backOn: boolean;
  text: string;
}

const pctOfScale = (scale: number): string => ratePercent(scale);

/**
 * The dated changes on a group's pools, in date order (4.5 item 2). On the City group, entries
 * with the same `from` and `scale` on every City pool are one line, "City money".
 */
export function scaleLines(f: FinanceLevers, baseline: Baseline, group: GroupId): ScaleLine[] {
  const pools = baseline.pools.filter((p) => groupOf(p.kind) === group);
  const order = new Map(pools.map((p, i) => [p.id, i]));
  const byId = new Map(pools.map((p) => [p.id, p]));
  // An entry naming `state` is the one "State money" row, whatever the number of streams.
  // A pool literally named `state` (today's single stream) keeps its own label.
  const stateGroup = (e: { pool: string }) =>
    group === 'state' && e.pool === 'state' && !order.has('state');
  const entries = f.baselineScale.filter((e) => order.has(e.pool) || stateGroup(e));
  const used = new Set<(typeof entries)[number]>();
  const raw: Omit<ScaleLine, 'text' | 'backOn'>[] = [];
  if (group === 'city') {
    for (const e of entries) {
      if (used.has(e)) continue;
      const set = pools.map((p) =>
        entries.find((x) => x.pool === p.id && x.from === e.from && x.scale === e.scale)
      );
      if (set.every((x) => x !== undefined)) {
        set.forEach((x) => used.add(x!));
        raw.push({
          group,
          pools: pools.map((p) => p.id),
          name: 'City money',
          from: e.from,
          scale: e.scale
        });
      }
    }
  }
  for (const e of entries) {
    if (used.has(e)) continue;
    const whole = stateGroup(e);
    raw.push({
      group,
      pools: [e.pool],
      name: whole ? 'State money' : byId.get(e.pool)!.label,
      from: e.from,
      scale: e.scale
    });
  }
  const rank = (l: { pools: string[] }) => order.get(l.pools[0]) ?? -1;
  raw.sort((a, b) => a.from - b.from || rank(a) - rank(b));
  return raw.map((l) => {
    const when = `From ${formatMonthYear(l.from)}`;
    const kind = group === 'state' ? 'state' : undefined;
    const prevZero = l.pools.every((id) => entryAt(f, id, l.from - 1, kind)?.scale === 0);
    const text =
      l.scale === 0
        ? `${when}: switched off`
        : `${when}: ${prevZero ? 'switched back on, ' : ''}${pctOfScale(l.scale)} of today's amount`;
    return { ...l, backOn: prevZero, text };
  });
}

const TIER_WORD: Record<IncomeTier, string> = {
  veryLow: 'very low',
  low: 'low',
  moderate: 'moderate',
  aboveModerate: 'above moderate'
};

/** "52% very low, 31% low, 17% moderate": largest remainder, ties earlier, zeros dropped. */
export function tiersText(t: Record<IncomeTier, number>): string {
  const exact = INCOME_TIERS.map((k) => t[k] * 100);
  const whole = exact.map((x) => Math.floor(x + 1e-9));
  const total = Math.round(exact.reduce((s, x) => s + x, 0));
  let left = total - whole.reduce((s, x) => s + x, 0);
  const byRemainder = exact
    .map((x, i) => ({ i, r: x - whole[i] }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    whole[i]++;
    left--;
  }
  return INCOME_TIERS.flatMap((k, i) =>
    whole[i] === 0 ? [] : [`${whole[i]}% ${TIER_WORD[k]}`]
  ).join(', ');
}

const firstInflowDay = (pool: Pool): Day | null =>
  pool.inflows.length === 0
    ? null
    : Math.min(...pool.inflows.map((x) => (x.kind === 'once' ? x.day : x.from)));

const INSTRUMENT_NAME: Record<Instrument['kind'], string> = {
  grant: 'Grant',
  loan: 'Loan',
  guarantee: 'Loan guarantee'
};

type Mark = (field: ProgrammeField) => string;

function instrumentTerms(inst: Instrument, m: Mark): string {
  switch (inst.kind) {
    case 'grant':
      return `${formatPercent(inst.share)}${m('instrument.share')} of the uncovered cost`;
    case 'loan':
      return (
        `${ratePercent(inst.costShare)}${m('instrument.costShare')} of the building cost at ` +
        `${ratePercent(inst.rate)}${m('instrument.rate')}` +
        (inst.requiredReturn === null
          ? ''
          : `, accepting a ${ratePercent(inst.requiredReturn)}${m('instrument.requiredReturn')} return`)
      );
    case 'guarantee':
      return (
        `${ratePercent(inst.costShare)}${m('instrument.costShare')} of the building cost, ` +
        `${ratePercent(inst.reserve)} reserve`
      );
  }
}

/**
 * "{Instrument} to {reach} of {minHomes} homes or more{, from Month Year}{ until Month Year}:
 * {terms}" (4.8). The `from` clause is left out when it equals the pool's first inflow day.
 * `custom` (the summary, 4.14 item 6) names the evidence fields holding custom values: each
 * shown value among them is followed by "(custom, not sourced)", and a custom income mix adds
 * "; income mix (custom, not sourced)".
 */
export function programmeSentence(
  g: Programme,
  pool: Pool,
  custom: ReadonlySet<ProgrammeField> = new Set()
): string {
  const m: Mark = (field) => (custom.has(field) ? CUSTOM_MARK : '');
  const reach = g.reach === 'affordable' ? 'affordable homes' : 'private projects';
  const from =
    g.from === firstInflowDay(pool) ? '' : `, from ${formatMonthYear(g.from)}${m('from')}`;
  const until = g.to === null ? '' : ` until ${formatMonthYear(g.to)}${m('to')}`;
  return (
    `${INSTRUMENT_NAME[g.instrument.kind]} to ${reach} of ${formatCount(g.minHomes)} homes or ` +
    `more${m('minHomes')}${from}${until}: ${instrumentTerms(g.instrument, m)}` +
    (custom.has('tiers') ? CUSTOM_MIX_CLAUSE : '')
  );
}

/** One inflow's phrase; a yearly inflow whose amount `isNoCeiling` is "No ceiling". */
function inflowPhrase(
  x: Pool['inflows'][number],
  m: (key: string) => string = () => '',
  asOf: Day | null = null
): string {
  if (x.kind === 'yearly' && isNoCeiling(x.dollarsPerYear)) return NO_CEILING;
  if (x.kind === 'once')
    return `${formatDollars(x.dollars)}${m('dollars')} in ${formatMonthYear(x.day)}${m('day')}`;
  // A stored end of null runs to the window's last month.
  const until =
    x.to === null
      ? asOf === null
        ? ''
        : ` until ${formatMonthYear(windowLastMonth(asOf))}`
      : ` until ${formatMonthYear(x.to)}${m('to')}`;
  return (
    `${formatDollars(x.dollarsPerYear)}${m('dollarsPerYear')} a year from ` +
    `${formatMonthYear(x.from)}${m('from')}${until}`
  );
}

/**
 * "$300 million in July 2028; repaid at 6% over 20 years" (4.14 item 3). `custom` names the
 * evidence fields holding custom values; each is followed by "(custom, not sourced)". A pool with
 * no inflow has an empty money phrase.
 */
export function poolMoneySentence(
  pool: Pool,
  custom: ReadonlySet<PoolField> = new Set(),
  asOf: Day | null = null
): string {
  const m = (field: PoolField) => (custom.has(field) ? CUSTOM_MARK : '');
  const money = pool.inflows
    .map((x, k) => inflowPhrase(x, (key) => m(`inflows[${k}].${key}` as PoolField), asOf))
    .join(', ');
  const debt =
    pool.debt === null
      ? ''
      : `; repaid at ${ratePercent(pool.debt.rate)}${m('debt.rate')} over ` +
        `${pool.debt.termYears} years${m('debt.termYears')}`;
  return `${money}${debt}`;
}

/** The window's last day: the end of the last model month. */
export const windowEnd = (asOf: Day): Day => monthLastDay(asOf, WINDOW_MONTHS);

/** The first day of the calendar month holding the window's last day: the last month to choose. */
export const windowLastMonth = (asOf: Day): Day => firstOfMonth(windowEnd(asOf));

/**
 * The pool preview (4.7): yearly and once amounts, the repayment of what arrives from `asOf` to
 * the horizon, a bank's lending capacity on the same sum, and the preview's sentences. `sources`
 * holds the vote rule's provenance for a general-obligation bond.
 */
export function poolPreview(
  pool: Pool,
  asOf: Day
): PoolPreview & { lines: string[]; sources: Provenance[] } {
  let received = 0;
  let once = 0;
  let perYear: number | null = null;
  for (const x of pool.inflows) {
    const amount = x.kind === 'once' ? x.dollars : x.dollarsPerYear;
    received += inflowArrivals(x, asOf, windowEnd(asOf)).length * amount;
    if (x.kind === 'once') once += x.dollars;
    else perYear = (perYear ?? 0) + x.dollarsPerYear;
  }
  const ds = pool.debt !== null && received > 0 ? debtService(received, pool.debt) : null;
  const repayment = ds === null ? null : { perYear: ds.annual, total: ds.total };
  const lendingCap = pool.kind === 'bank' ? Math.round(pool.leverage * received) : null;
  const lines = pool.inflows.slice(0, 3).map((x) => `Brings in ${inflowPhrase(x)}.`);
  if (pool.inflows.length > 3) {
    lines[2] = `${lines[2].slice(0, -1)}, and ${pool.inflows.length - 3} more.`;
  }
  if (repayment !== null && pool.debt !== null) {
    lines.push(
      `Repaying it costs about ${formatDollars(repayment.perYear)} a year for ` +
        `${pool.debt.termYears} years, ${formatDollars(repayment.total)} in all, in the dollars ` +
        'of the years it is paid (not adjusted for inflation).'
    );
  }
  const sources: Provenance[] = [];
  if (pool.kind === 'goBond') {
    lines.push('A City general-obligation bond needs two-thirds of voters.');
    sources.push(DEBT_LIMITS.goVote.provenance);
  }
  if (lendingCap !== null) lines.push(`Can have up to ${formatDollars(lendingCap)} lent at once.`);
  return { perYear, once, repayment, lendingCap, lines, sources };
}

const range = (lo: string, hi: string): string => (lo === hi ? lo : `${lo} to ${hi}`);

/** `f` with `g` in it (replacing the programme of the same id) and `pool` among its pools. */
function withProgramme(
  f: FinanceLevers,
  baseline: Baseline,
  g: Programme,
  pool: Pool
): FinanceLevers {
  const isBaseline = baseline.programmes.some((x) => x.id === g.id);
  const known = poolsOf(f, baseline).some((p) => p.id === pool.id);
  const programmes = isBaseline
    ? f.programmes
    : f.programmes.some((x) => x.id === g.id)
      ? f.programmes.map((x) => (x.id === g.id ? g : x))
      : [...f.programmes, g];
  return { ...f, pools: known ? f.pools : [...f.pools, pool], programmes };
}

/**
 * The programme preview (4.8). Affordable: exact per home alone, and its item in the bundle on
 * the later of `asOf` and its `from`. Private: a range over the prototypes, with the odds change
 * from `slope`. `sources` are the sourced, untyped terms it reads, then the draw assumption for a
 * loan or guarantee.
 */
export function programmePreview(
  g: Programme,
  pool: Pool,
  f: FinanceLevers,
  baseline: Baseline,
  asOf: Day,
  slope: number | null
): ProgrammePreview & { lines: string[]; sources: Provenance[] } {
  const terms = termsOf(f);
  const kind: ProjectKind = g.reach === 'affordable' ? 'affordable' : 'market';
  const inst = g.instrument;
  const needed = termsNeeded(inst);
  const sourced = needed.every((k) => !terms.custom.includes(k));
  const missing = missingTerms(inst, terms);
  if (missing.length > 0) {
    const term = missing[0];
    return {
      kind,
      perHome: { low: 0, high: 0 },
      inBundle: null,
      lentInBundle: null,
      coverage: { low: 0, high: 0 },
      oddsChange: null,
      sourced,
      needsTerm: term,
      lines: [
        term === 'guaranteeRateCut'
          ? GUARANTEE_NEEDS_TERM
          : `This programme needs a ${TERM_NAME[term]}: enter one under Market terms you set.`
      ],
      sources: []
    };
  }

  const sources: Provenance[] = [];
  for (const k of needed) {
    const e = MARKET_TERMS[k];
    if ('provenance' in e && !terms.custom.includes(k)) sources.push(e.provenance);
  }
  const lendsOrGuarantees = inst.kind !== 'grant';
  if (lendsOrGuarantees) sources.push(DRAW_UP_FRONT.provenance, AVERAGE_DRAWN.provenance);

  const lines: string[] = [];
  let out: ProgrammePreview;
  if (kind === 'affordable') {
    const p = PROTOTYPES[0];
    const perHome = grantEquivalentPerHome(inst, 'affordable', p, terms);
    const cov = coverage(perHome, 'affordable', p);
    lines.push(
      `On its own it pays ${formatDollarsExact(perHome)} of each affordable home, ` +
        `${formatPercent(cov)} of its uncovered cost.`
    );
    const day = Math.max(asOf, g.from);
    const priced = priceOn(withProgramme(f, baseline, g, pool), baseline, day);
    const i = priced.programmes.findIndex((x) => x.id === g.id);
    let inBundle: number | null = null;
    let lentInBundle: number | null = null;
    if (i >= 0) {
      inBundle = Math.round(priced.funding.items[i].grantEquivalent);
      lentInBundle = Math.round(priced.funding.items[i].lent);
      const when = formatMonthYear(day);
      if (inBundle === 0) {
        lines.push(
          `With the other money on offer from ${when}, it pays nothing: federal and state money ` +
            'already cover the whole cost.'
        );
      } else {
        lines.push(
          `With the other money on offer from ${when}, it pays ${formatDollarsExact(inBundle)}.`
        );
        if (inst.kind === 'loan') {
          lines.push(`It lends ${formatDollarsExact(lentInBundle)} a home, repaid at completion.`);
        }
        // Compare exact amounts, with half a dollar of slack, so rounding never reads as a cut.
        const alone = inst.kind === 'grant' ? inst.share * uncoveredPerHome('affordable', p) : 0;
        if (inst.kind === 'grant' && priced.funding.items[i].grantEquivalent < alone - 0.5) {
          lines.push(
            groupOf(pool.kind) === 'city'
              ? "Federal and state money count first, and the City's sources share what is " +
                  `left, so in this bundle it pays ${formatDollarsExact(inBundle)} of its ` +
                  `${formatDollarsExact(perHome)}.`
              : `Its tier covers more than is left, so it pays ${formatDollarsExact(inBundle)}.`
          );
        }
      }
    }
    out = {
      kind,
      perHome: { low: perHome, high: perHome },
      inBundle,
      lentInBundle,
      coverage: { low: cov, high: cov },
      oddsChange: null,
      sourced,
      needsTerm: null
    };
  } else {
    const rows = PROTOTYPES.map((p) => {
      const ge = grantEquivalentPerHome(inst, 'market', p, terms);
      const cov = coverage(ge, 'market', p);
      return { p, ge, cov, shift: slope === null ? null : oddsShift(ge, 'market', p, slope) };
    });
    const ges = rows.map((r) => r.ge);
    const covs = rows.map((r) => r.cov);
    const open = rows.filter((r) => !isCertain(r.cov) && r.shift !== null);
    const shifts = open.map((r) => r.shift as number);
    const oddsChange =
      shifts.length === 0 ? null : { low: Math.min(...shifts), high: Math.max(...shifts) };
    const lo = Math.min(...ges);
    const hi = Math.max(...ges);
    lines.push(
      `Worth ${range(formatDollarsExact(lo), formatDollarsExact(hi))} a home to a private ` +
        `project, ${range(formatPercent(Math.min(...covs)), formatPercent(Math.max(...covs)))} ` +
        'of what it is short.'
    );
    if (oddsChange !== null) {
      lines.push(
        `Raises its chance of starting by ${range(
          formatOddsChange(oddsChange.low),
          formatOddsChange(oddsChange.high)
        )}.`
      );
    }
    for (const r of rows) {
      if (!isCertain(r.cov)) continue;
      lines.push(
        `It fully covers a ${r.p.stories}-storey building of ${formatCount(r.p.homes)} homes: ` +
          'it gets built if a lot is free.'
      );
    }
    out = {
      kind,
      perHome: { low: lo, high: hi },
      inBundle: null,
      lentInBundle: null,
      coverage: { low: Math.min(...covs), high: Math.max(...covs) },
      oddsChange,
      sourced,
      needsTerm: null
    };
  }
  if (lendsOrGuarantees) {
    lines.push(
      'Counted for what it saves the project in interest while the loan is drawn, by arithmetic ' +
        "on market terms; no study has measured a public loan's effect on building."
    );
  }
  return { ...out, lines, sources };
}

const PRESET_SUFFIX = /^\d+$/;

const isPresetMade = (id: string, presets: FundingPreset[]): boolean =>
  presets.some((p) => {
    const prefix = `u-${p.id}-`;
    return id.startsWith(prefix) && PRESET_SUFFIX.test(id.slice(prefix.length));
  });

/**
 * Where a field's value comes from (4.7): on a preset-made item, `valueSource`; on a hand-made
 * item, an evidence field (debt rate and term, lending per dollar, a loan's rate) is sourced
 * while it equals a `Sourced` `POOL_KIND_DEFAULTS[poolKind]` entry, else custom; every other
 * field of a hand-made item is a choice. A hand-made programme's `tiers` also returns `choice`
 * here: spec 4.8 makes the income mix evidence while it equals the baseline tiers, and the caller
 * (the programme editor) makes that comparison, since this function has no baseline.
 */
export function fieldSource(
  item: Pool | Programme,
  field: PoolField | ProgrammeField,
  presets: FundingPreset[],
  poolKind: PoolKind
): FieldSource {
  if (isPresetMade(item.id, presets)) {
    const v = valueSource(item, field, presets);
    return v === 'custom' ? { kind: 'custom' } : { kind: 'sourced', provenance: v };
  }
  const d = POOL_KIND_DEFAULTS[poolKind];
  const isPool = 'inflows' in item;
  if (field === 'debt.rate' || field === 'debt.termYears') {
    const key = field === 'debt.rate' ? 'rate' : 'termYears';
    const e = d.debt;
    if (!isPool || e === null || !('provenance' in e) || item.debt === null)
      return { kind: 'custom' };
    return item.debt[key] === e.value[key]
      ? { kind: 'sourced', provenance: e.provenance }
      : { kind: 'custom' };
  }
  if (field === 'leverage') {
    const e = d.leverage;
    if (!isPool || e === null || !('provenance' in e)) return { kind: 'custom' };
    return item.leverage === e.value
      ? { kind: 'sourced', provenance: e.provenance }
      : { kind: 'custom' };
  }
  if (field === 'instrument.rate') {
    const e = d.loanRate;
    if (isPool || item.instrument.kind !== 'loan' || !('provenance' in e))
      return { kind: 'custom' };
    return item.instrument.rate === e.value
      ? { kind: 'sourced', provenance: e.provenance }
      : { kind: 'custom' };
  }
  return { kind: 'choice' };
}

/**
 * Where a programme's income mix comes from (4.8): on a preset-made programme, `valueSource` as for
 * its other fields; on a hand-made one, the baseline programmes' source while the mix equals their
 * tiers, else custom. `choice` for a programme with no mix (private reach).
 */
export function tiersSource(
  g: Programme,
  baseline: Baseline,
  presets: FundingPreset[]
): FieldSource {
  if (g.tiers === null) return { kind: 'choice' };
  const s = fieldSource(g, 'tiers', presets, 'generalRevenue');
  if (s.kind !== 'choice') return s;
  const base = baseline.programmes.find((x) => x.reach === 'affordable')?.tiers;
  // The income mix's provenance is the programmes' entry, after the pools' own: the pipeline emits
  // `[...poolProvenance, mixProvenance]` (pipeline/lib/fzp-cal/funding.ts, `baselineFunding`) and
  // the State group's entry after it, so it is at index `pools.length`, as `fundingPresets` reads
  // it for the presets' `minHomes` and `tiers`.
  const prov = baseline.provenance[baseline.pools.length];
  const t = g.tiers;
  if (base && prov && INCOME_TIERS.every((k) => Math.abs(base[k] - t[k]) < 1e-9))
    return { kind: 'sourced', provenance: prov };
  return { kind: 'custom' };
}

/**
 * The evidence fields of an added pool now holding a custom value (4.10): on a preset-made pool,
 * every money-in row's amount and dates; a bond's rate and years; a bank's lending per dollar.
 */
function poolCustomFields(p: Pool, presets: FundingPreset[]): Set<PoolField> {
  const fields: PoolField[] = [];
  if (isPresetMade(p.id, presets)) {
    p.inflows.forEach((x, k) => {
      const keys =
        x.kind === 'once'
          ? (['dollars', 'day'] as const)
          : x.to === null
            ? (['dollarsPerYear', 'from'] as const)
            : (['dollarsPerYear', 'from', 'to'] as const);
      for (const key of keys) fields.push(`inflows[${k}].${key}` as PoolField);
    });
  }
  if (p.debt !== null && (p.kind === 'goBond' || p.kind === 'cop'))
    fields.push('debt.rate', 'debt.termYears');
  if (p.kind === 'bank') fields.push('leverage');
  return new Set(fields.filter((f) => fieldSource(p, f, presets, p.kind).kind === 'custom'));
}

/**
 * The evidence fields of an added programme now holding a custom value (4.10): on a preset-made
 * programme its numbers, dates, smallest project and income mix; on a hand-made one a loan's rate
 * and the income mix. Without a baseline a hand-made programme's mix cannot be compared, so it
 * is not marked.
 */
function programmeCustomFields(
  g: Programme,
  poolKind: PoolKind,
  baseline: Baseline | undefined,
  presets: FundingPreset[]
): Set<ProgrammeField> {
  const made = isPresetMade(g.id, presets);
  const inst = g.instrument;
  const fields: ProgrammeField[] = [];
  if (made) fields.push(inst.kind === 'grant' ? 'instrument.share' : 'instrument.costShare');
  if (inst.kind === 'loan') fields.push('instrument.rate');
  if (made) {
    if (inst.kind === 'loan' && inst.requiredReturn !== null)
      fields.push('instrument.requiredReturn');
    fields.push('from');
    if (g.to !== null) fields.push('to');
    fields.push('minHomes');
  }
  const out = new Set(fields.filter((f) => fieldSource(g, f, presets, poolKind).kind === 'custom'));
  const tiers =
    baseline !== undefined
      ? tiersSource(g, baseline, presets)
      : g.tiers === null
        ? { kind: 'choice' as const }
        : fieldSource(g, 'tiers', presets, poolKind);
  if (tiers.kind === 'custom') out.add('tiers');
  return out;
}

/** Words for a field in "{name}: {field} is your value" (4.10), from tables 4.7 and 4.8. */
const POOL_FIELD_WORD = {
  dollars: 'amount',
  dollarsPerYear: 'amount',
  day: 'when',
  from: 'from',
  to: 'until'
} as const;

/**
 * The presets with something in the policy, in `presets` order (4.10 "each added preset's
 * provenance"): one that added a pool or programme (ids `u-<presetId>-<n>`), or one that only adds
 * dated changes while the policy's changes on its pools hold its (pool, scale) list in its order,
 * on whatever days (a change edited to another amount is the user's own).
 */
export function addedPresets(f: FinanceLevers, presets: FundingPreset[]): FundingPreset[] {
  const ids = [...f.pools, ...f.programmes].map((x) => x.id);
  return presets.filter((p) => {
    const made = new RegExp(`^u-${p.id}-\\d+$`);
    if (ids.some((id) => made.test(id))) return true;
    if (p.pools.length > 0 || p.programmes.length > 0 || p.baselineScale.length === 0) return false;
    // Its (pool, scale) list as a consecutive run among the entries on its pools, whatever the days.
    const pools = new Set(p.baselineScale.map((n) => n.pool));
    const held = f.baselineScale.filter((e) => pools.has(e.pool)).sort((a, b) => a.from - b.from);
    for (let i = 0; i + p.baselineScale.length <= held.length; i++) {
      if (
        p.baselineScale.every(
          (n, k) => held[i + k].pool === n.pool && held[i + k].scale === n.scale
        )
      )
        return true;
    }
    return false;
  });
}

/**
 * Every evidence field of an added item now holding a custom value (4.10), as `{ name, field }`
 * in document order: on a preset-made item, every field `valueSource` covers that the item holds
 * (each money-in row's amount and dates, debt, lending per dollar; a programme's numbers, dates,
 * smallest project and income mix) whose `fieldSource` is custom; on a hand-made item, the
 * evidence fields only (a bond's rate and years, a bank's lending per dollar, a loan's rate, the
 * income mix), never its choice fields.
 */
export function customValues(
  f: FinanceLevers,
  baseline: Baseline,
  presets: FundingPreset[]
): { name: string; field: string }[] {
  const out: { name: string; field: string }[] = [];
  for (const p of f.pools) {
    const made = isPresetMade(p.id, presets);
    const custom = poolCustomFields(p, presets);
    const add = (field: PoolField, word: string): void => {
      if (custom.has(field)) out.push({ name: p.label, field: word });
    };
    if (made) {
      p.inflows.forEach((x, k) => {
        const keys =
          x.kind === 'once'
            ? (['dollars', 'day'] as const)
            : x.to === null
              ? (['dollarsPerYear', 'from'] as const)
              : (['dollarsPerYear', 'from', 'to'] as const);
        for (const key of keys)
          add(`inflows[${k}].${key}` as PoolField, `${POOL_FIELD_WORD[key]}, row ${k + 1}`);
      });
    }
    if (p.debt !== null && (p.kind === 'goBond' || p.kind === 'cop')) {
      add('debt.rate', 'interest rate');
      add('debt.termYears', 'years to repay');
    }
    if (p.kind === 'bank') add('leverage', 'dollars lent per dollar received');
  }
  const pools = poolsOf(f, baseline);
  for (const g of f.programmes) {
    const pool = pools.find((x) => x.id === g.pool);
    if (pool === undefined) continue;
    const name = programmeSentence(g, pool);
    const custom = programmeCustomFields(g, pool.kind, baseline, presets);
    const add = (field: ProgrammeField, word: string): void => {
      if (custom.has(field)) out.push({ name, field: word });
    };
    const inst = g.instrument;
    if (isPresetMade(g.id, presets)) {
      if (inst.kind === 'grant') add('instrument.share', 'grant, % of the uncovered cost');
      else
        add(
          'instrument.costShare',
          inst.kind === 'loan'
            ? 'loan, % of the building cost'
            : 'guaranteed loan, % of the building cost'
        );
    }
    if (inst.kind === 'loan') add('instrument.rate', 'loan interest rate');
    if (isPresetMade(g.id, presets)) {
      if (inst.kind === 'loan' && inst.requiredReturn !== null)
        add('instrument.requiredReturn', 'lender accepts a lower return');
      add('from', 'from');
      if (g.to !== null) add('to', 'until');
      add('minHomes', 'projects of at least, homes');
    }
    if (custom.has('tiers')) out.push({ name, field: 'income mix' });
  }
  return out;
}

const TERM_KEYS = Object.keys(MARKET_TERMS) as TermKey[];

/** One instrument of each kind, shaped so `termsNeeded` lists every term that kind can read. */
const SAMPLE: Record<Instrument['kind'], Instrument> = {
  grant: { kind: 'grant', share: 1 },
  loan: { kind: 'loan', costShare: 1, rate: 0, requiredReturn: 0.05 },
  guarantee: { kind: 'guarantee', costShare: 1, reserve: 0 }
};

/**
 * The rows of "Market terms you set" (4.8a): a term is offered when it is `Unsourced` and some
 * offered instrument needs it, or when the policy holds a typed value for it. `inUse` is whether
 * an added programme's instrument reads it.
 */
export function termRows(
  f: FinanceLevers,
  offered: readonly Instrument['kind'][]
): {
  key: TermKey;
  typed: number | null;
  sourced: Provenance | null;
  sourcedValue: number | null;
  inUse: boolean;
}[] {
  const needed = new Set(offered.flatMap((k) => termsNeeded(SAMPLE[k])));
  return TERM_KEYS.flatMap((key) => {
    const e = MARKET_TERMS[key];
    const typed = f.terms[key] ?? null;
    if (!((e.value === null && needed.has(key)) || typed !== null)) return [];
    return [
      {
        key,
        typed,
        sourced: 'provenance' in e ? e.provenance : null,
        sourcedValue: e.value,
        inUse: f.programmes.some((g) => termsNeeded(g.instrument).includes(key))
      }
    ];
  });
}

/**
 * The baseline provenance a group's editor lists (4.5 item 5): the entries the pipeline labels
 * "{pool label}: …" for the group's pools, then the entries that name no baseline pool (the
 * income mix and smallest size), which hold for every group. The state group's own entry, the
 * last after the programmes' entry and present only with state streams, is the State group's
 * alone (state-streams-13).
 */
export function groupProvenance(baseline: Baseline, group: GroupId): Provenance[] {
  const names = (pools: Pool[]) => pools.map((p) => `${p.label}:`);
  const own = names(baseline.pools.filter((p) => groupOf(p.kind) === group));
  const all = names(baseline.pools);
  const has = (pv: Provenance, prefixes: string[]) => prefixes.some((n) => pv.label.includes(n));
  const stateEntry =
    baseline.provenance.length === baseline.pools.length + 2
      ? baseline.provenance[baseline.pools.length + 1]
      : undefined;
  return [
    ...baseline.provenance.filter((pv) => has(pv, own)),
    ...baseline.provenance.filter((pv) => !has(pv, all) && (pv !== stateEntry || group === 'state'))
  ];
}

/** A row of the read-only summary's "Public money" section (4.14). */
export interface SummaryRow {
  text: string;
  /** A programme under its added pool. */
  indent: boolean;
  muted: boolean;
}

const row = (text: string, indent = false, muted = false): SummaryRow => ({ text, indent, muted });

/** A measure's dates are the player's: the summary marks none of them. */
function withoutDates<T extends string>(fields: ReadonlySet<T>): Set<T> {
  return new Set([...fields].filter((k) => !/(^|\.)(day|from|to)$/.test(k)));
}

/**
 * A policy that changes only its public money: no rules, no painted areas, the default
 * protections and current timing, and funding that differs from the default's. The read-only
 * summary shows only "Public money" for it.
 */
export function moneyOnly(p: SimPolicy): boolean {
  return (
    p.rules.length === 0 &&
    p.custom.length === 0 &&
    canonicalJson(p.protect) === canonicalJson(DEFAULT_POLICY.protect) &&
    canonicalJson(p.timing.current) === canonicalJson(DEFAULT_POLICY.timing.current) &&
    canonicalJson(p.funding) !== canonicalJson(DEFAULT_POLICY.funding)
  );
}

/**
 * The "Public money" rows of the read-only summary (4.14 items 1-6, in order): today's funding
 * ("as today", or one row per dated change, a City-group change once), added programmes on
 * baseline pools, added pools each followed by its programmes (indented), "No money added", then
 * typed market terms. Evidence values holding custom values carry "(custom, not sourced)".
 * Without a baseline (no calibration) a dated change is named by its pool id.
 */
export function summaryRows(
  f: FinanceLevers,
  baseline: Baseline | undefined,
  presets: FundingPreset[],
  asOf: Day | null
): SummaryRow[] {
  const rows: SummaryRow[] = [];
  const asToday = canonicalJson(f) === canonicalJson(DEFAULT_POLICY.funding);
  if (asToday) rows.push(row(AS_TODAY));
  else if (f.baselineScale.length === 0) {
    // A measure that adds only pools or programmes: nothing to say about today's pools.
  } else if (baseline === undefined) {
    for (const e of [...f.baselineScale].sort((a, b) => a.from - b.from)) {
      const backOn = entryAt(f, e.pool, e.from - 1)?.scale === 0;
      rows.push(row(summaryScaleText(e.pool, e.from, e.scale, backOn)));
    }
  } else {
    const lines = GROUPS.flatMap((group) =>
      scaleLines(f, baseline, group).map((l) => ({
        ...l,
        // A single-pool group's change reads as the group; a City pool's own change by its label.
        name: group === 'city' ? l.name : SUMMARY_GROUP_NAME[group]
      }))
    ).sort((a, b) => a.from - b.from);
    for (const l of lines) rows.push(row(summaryScaleText(l.name, l.from, l.scale, l.backOn)));
  }

  const basePools = new Map((baseline?.pools ?? []).map((p) => [p.id, p]));
  for (const g of f.programmes) {
    const pool = basePools.get(g.pool);
    if (pool === undefined) continue;
    const custom = withoutDates(programmeCustomFields(g, pool.kind, baseline, presets));
    rows.push(
      row(`Added to ${GROUP_OWNER[groupOf(pool.kind)]}: ${programmeSentence(g, pool, custom)}`)
    );
  }
  for (const p of f.pools) {
    const custom = withoutDates(poolCustomFields(p, presets));
    rows.push(row(`${p.label}: ${poolMoneySentence(p, custom, asOf)}`));
    for (const g of f.programmes) {
      if (g.pool !== p.id) continue;
      const pc = withoutDates(programmeCustomFields(g, p.kind, baseline, presets));
      rows.push(row(programmeSentence(g, p, pc), true));
    }
  }
  if (asToday) rows.push(row(NO_MONEY_ADDED, false, true));

  // A measure's terms are context, not its own: typed terms read only when nothing else does.
  if (f.baselineScale.length === 0 && f.pools.length === 0 && f.programmes.length === 0) {
    for (const key of TERM_KEYS) {
      const v = f.terms[key];
      if (v !== undefined && v !== null) rows.push(row(typedTermSummary(key, v)));
    }
  }
  return rows;
}

/**
 * The card's funding line: each programme id resolved against `f.programmes`, then the baseline's,
 * and named by its pool, looked up by pool id: a pool that holds rounds by its `RoundProgramme`
 * label, a pool a policy adds by its own label (any tier), a baseline City pool not at all, any
 * other baseline pool by its own label. Ids that no longer resolve are left out; names are
 * distinct, in the card's order; `fundingLine` joins them.
 */
export function fundingName(
  f: FinanceLevers,
  baseline: Baseline | undefined,
  rounds?: RoundsModel
): (c: CardFunding) => string | null {
  // Later entries win: an id in `f.programmes` is resolved there before the baseline.
  const programmes = new Map(
    [...(baseline?.programmes ?? []), ...f.programmes].map((g) => [g.id, g])
  );
  const basePools = new Map((baseline?.pools ?? []).map((p) => [p.id, p]));
  const added = new Map(f.pools.map((p) => [p.id, p]));
  const holders = new Map((rounds?.programmes ?? []).map((r) => [r.pool, r.label]));
  const nameOf = (pool: string): string | undefined => {
    const held = holders.get(pool);
    if (held !== undefined) return held;
    const own = added.get(pool);
    if (own !== undefined) return own.label;
    const base = basePools.get(pool);
    if (base === undefined || groupOf(base.kind) === 'city') return undefined;
    return base.label;
  };
  return (c) => {
    const names: string[] = [];
    for (const id of c.programmes) {
      const g = programmes.get(id);
      const name = g === undefined ? undefined : nameOf(g.pool);
      if (name !== undefined && !names.includes(name)) names.push(name);
    }
    return fundingLine(c, names);
  };
}
