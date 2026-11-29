/**
 * The funding part of the lever document (`FinanceLevers`, spec 2026-11-09 sections 4.1 and 4.4):
 * its limits, `parseFinanceLevers`, and `buildFinance`, which compiles it onto the dataset's
 * baseline funding for the plan. Worker-safe: hand-written guards, no zod, no DOM. `types.ts`
 * and this file import each other at call time only.
 */
import { MARKET_TERMS, missingTerms, resolveTerms, validateInstrument } from '$lib/sim/finance';
import { CalibrationFormatError, checkPool } from '$lib/timelapse/model';
import { inflowArrivals } from '../world/rules/funding';
import type { SimInput } from '../world/input/types';
import {
  INCOME_TIERS,
  type Day,
  type Inflow,
  type Instrument,
  type Pool,
  type Programme,
  type TermKey
} from '$lib/timelapse/types';
import { LeverFormatError, array, record, type FinanceLevers } from './types';

/** Tier 4 sanity limits, F7. */
export const FINANCE_LIMITS = {
  pools: 12,
  inflowsPerPool: 12,
  programmes: 24,
  baselineScale: 24,
  labelChars: 80,
  idChars: 40
} as const;

/** 2000-01-01 and 2100-01-01 as days since 1970-01-01. Tier 4 bounds. */
export const FIRST_DAY = 10957;
export const LAST_DAY = 47482;
/** Ten times the Charter's general-obligation limit, rounded. Tier 4. */
export const MAX_DOLLARS = 100_000_000_000;
const MAX_LEVERAGE = 10;
const MAX_MIN_HOMES = 10000;
const SUM_TOLERANCE = 1e-9;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TERM_KEYS = [
  'constructionRate',
  'constructionYears',
  'requiredReturn',
  'guaranteeRateCut',
  'lossOnExit'
] as const satisfies readonly TermKey[];
const INSTRUMENT_KEYS = {
  grant: ['kind', 'share'],
  loan: ['kind', 'costShare', 'rate', 'requiredReturn'],
  guarantee: ['kind', 'costShare', 'reserve']
} as const;

function fail(path: string, message: string): never {
  throw new LeverFormatError(path, message);
}

const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);
const isDay = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= FIRST_DAY && v <= LAST_DAY;
const DAY_MSG = `expected a whole day from ${FIRST_DAY} to ${LAST_DAY}`;

function day(v: unknown, path: string): number {
  if (!isDay(v)) fail(path, DAY_MSG);
  return v;
}

function label(v: unknown, path: string): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (t.length < 1 || t.length > FINANCE_LIMITS.labelChars)
    fail(path, `expected a label of 1 to ${FINANCE_LIMITS.labelChars} characters`);
  return t;
}

function addedId(v: unknown, path: string, seen: Set<string>): string {
  if (!isId(v) || !v.startsWith('u-')) fail(path, 'expected an id starting u-');
  if (seen.has(v)) fail(path, 'duplicate id');
  seen.add(v);
  return v;
}

function dollars(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_DOLLARS)
    fail(path, `expected whole dollars from 1 to ${MAX_DOLLARS}`);
  return v;
}

function parseScale(v: unknown, path: string): FinanceLevers['baselineScale'][number] {
  const r = record(v, path, ['pool', 'from', 'scale']);
  if (!isId(r.pool) || r.pool.startsWith('u-')) fail(`${path}.pool`, 'expected a baseline pool id');
  const from = day(r.from, `${path}.from`);
  const s = r.scale;
  if (typeof s !== 'number' || !Number.isFinite(s) || s < 0 || s > 10)
    fail(`${path}.scale`, 'expected a number from 0 to 10');
  return { pool: r.pool, from, scale: s };
}

function parseInflow(v: unknown, path: string): Inflow {
  const f = v as Record<string, unknown>;
  if (f.kind === 'once') {
    return {
      kind: 'once',
      day: day(f.day, `${path}.day`),
      dollars: dollars(f.dollars, `${path}.dollars`)
    };
  }
  const from = day(f.from, `${path}.from`);
  const to = f.to === null ? null : day(f.to, `${path}.to`);
  return {
    kind: 'yearly',
    from,
    to,
    dollarsPerYear: dollars(f.dollarsPerYear, `${path}.dollarsPerYear`)
  };
}

function parsePool(v: unknown, path: string, seen: Set<string>): Pool {
  const r = record(v, path, ['id', 'kind', 'label', 'inflows', 'debt', 'leverage'], ['uncapped']);
  try {
    const { uncapped: _ignored, ...rest } = r;
    checkPool(rest, path);
  } catch (e) {
    if (e instanceof CalibrationFormatError)
      throw new LeverFormatError(e.path, e.message.slice(e.path.length + 2));
    throw e;
  }
  const id = addedId(r.id, `${path}.id`, seen);
  const lab = label(r.label, `${path}.label`);
  const raw = r.inflows as unknown[];
  if (raw.length < 1 || raw.length > FINANCE_LIMITS.inflowsPerPool)
    fail(`${path}.inflows`, `expected 1 to ${FINANCE_LIMITS.inflowsPerPool} inflows`);
  const inflows = raw.map((f, i) => parseInflow(f, `${path}.inflows[${i}]`));
  const leverage = r.leverage as number;
  if (r.kind === 'bank' && leverage > MAX_LEVERAGE)
    fail(`${path}.leverage`, `expected a number above 0 and at most ${MAX_LEVERAGE}`);
  return {
    id,
    kind: r.kind as Pool['kind'],
    label: lab,
    inflows,
    debt: r.debt === null ? null : { ...(r.debt as NonNullable<Pool['debt']>) },
    leverage
  };
}

function parseInstrument(v: unknown, path: string): Instrument {
  const r = record(v, path, ['kind'], ['share', 'costShare', 'rate', 'requiredReturn', 'reserve']);
  const kind = r.kind;
  if (kind !== 'grant' && kind !== 'loan' && kind !== 'guarantee')
    fail(`${path}.kind`, 'expected one of grant, loan, guarantee');
  record(v, path, INSTRUMENT_KEYS[kind]);
  const inst = { ...r } as unknown as Instrument;
  const msg = validateInstrument(inst);
  if (msg !== null) fail(path, msg);
  return inst;
}

function parseProgramme(
  v: unknown,
  path: string,
  seen: Set<string>,
  addedPools: ReadonlySet<string>
): Programme {
  const r = record(v, path, [
    'id',
    'label',
    'pool',
    'reach',
    'instrument',
    'from',
    'to',
    'minHomes',
    'tiers'
  ]);
  const id = addedId(r.id, `${path}.id`, seen);
  const lab = label(r.label, `${path}.label`);
  if (!isId(r.pool)) fail(`${path}.pool`, 'expected a pool id');
  if (r.pool.startsWith('u-') && !addedPools.has(r.pool))
    fail(`${path}.pool`, 'expected the id of an added pool');
  if (r.reach !== 'market' && r.reach !== 'affordable')
    fail(`${path}.reach`, 'expected one of market, affordable');
  const instrument = parseInstrument(r.instrument, `${path}.instrument`);
  const from = day(r.from, `${path}.from`);
  if (r.to !== null && !(isDay(r.to) && r.to >= from))
    fail(`${path}.to`, 'expected null or a day on or after from');
  const m = r.minHomes;
  if (typeof m !== 'number' || !Number.isInteger(m) || m < 0 || m > MAX_MIN_HOMES)
    fail(`${path}.minHomes`, `expected a whole number from 0 to ${MAX_MIN_HOMES}`);
  let tiers: Programme['tiers'] = null;
  if ((r.reach === 'affordable') !== (r.tiers !== null))
    fail(`${path}.tiers`, 'expected tiers for affordable reach only');
  if (r.tiers !== null) {
    const t = record(r.tiers, `${path}.tiers`, INCOME_TIERS);
    let sum = 0;
    tiers = {} as NonNullable<Programme['tiers']>;
    for (const k of INCOME_TIERS) {
      const x = t[k];
      if (typeof x !== 'number' || !Number.isFinite(x) || x < 0)
        fail(`${path}.tiers.${k}`, 'expected a number of 0 or more');
      tiers[k] = x;
      sum += x;
    }
    if (!(Math.abs(sum - 1) <= SUM_TOLERANCE))
      fail(`${path}.tiers`, `expected values summing to 1, got ${sum}`);
  }
  return {
    id,
    label: lab,
    pool: r.pool,
    reach: r.reach,
    instrument,
    from,
    to: r.to as Programme['to'],
    minHomes: m,
    tiers
  };
}

function parseTerms(v: unknown, path: string): Partial<Record<TermKey, number>> {
  const r = record(v, path, [], TERM_KEYS);
  const out: Partial<Record<TermKey, number>> = {};
  for (const key of TERM_KEYS) {
    if (!(key in r)) continue;
    const x = r[key];
    if (typeof x !== 'number' || !Number.isFinite(x)) fail(`${path}.${key}`, 'expected a number');
    try {
      resolveTerms(MARKET_TERMS, { [key]: x });
    } catch (e) {
      if (e instanceof RangeError) fail(`${path}.${key}`, e.message);
      throw e;
    }
    out[key] = x;
  }
  return out;
}

/** Validate a `FinanceLevers`; throws `LeverFormatError` naming the first bad field. */
export function parseFinanceLevers(v: unknown, path: string): FinanceLevers {
  const r = record(v, path, ['baselineScale', 'pools', 'programmes', 'terms']);

  const rawScale = array(r.baselineScale, `${path}.baselineScale`);
  if (rawScale.length > FINANCE_LIMITS.baselineScale)
    fail(`${path}.baselineScale`, `expected at most ${FINANCE_LIMITS.baselineScale} scale entries`);
  const baselineScale = rawScale.map((x, i) => parseScale(x, `${path}.baselineScale[${i}]`));
  for (let i = 1; i < baselineScale.length; i++) {
    const a = baselineScale[i - 1];
    const b = baselineScale[i];
    if (b.pool < a.pool || (b.pool === a.pool && b.from <= a.from))
      fail(
        `${path}.baselineScale[${i}]`,
        'expected entries sorted by pool, then by from, with no two on one day'
      );
  }

  const rawPools = array(r.pools, `${path}.pools`);
  if (rawPools.length > FINANCE_LIMITS.pools)
    fail(`${path}.pools`, `expected at most ${FINANCE_LIMITS.pools} pools`);
  const poolIds = new Set<string>();
  const pools = rawPools.map((x, i) => parsePool(x, `${path}.pools[${i}]`, poolIds));

  const rawProgs = array(r.programmes, `${path}.programmes`);
  if (rawProgs.length > FINANCE_LIMITS.programmes)
    fail(`${path}.programmes`, `expected at most ${FINANCE_LIMITS.programmes} programmes`);
  const progIds = new Set<string>();
  const programmes = rawProgs.map((x, i) =>
    parseProgramme(x, `${path}.programmes[${i}]`, progIds, poolIds)
  );

  return { baselineScale, pools, programmes, terms: parseTerms(r.terms, `${path}.terms`) };
}

type Finance = NonNullable<SimInput['finance']>;
type ScaleEntry = FinanceLevers['baselineScale'][number];
type OffSpan = Finance['off'][number];
const MS_PER_DAY = 86_400_000;

const isEmpty = (f: FinanceLevers): boolean =>
  f.baselineScale.length === 0 &&
  f.pools.length === 0 &&
  f.programmes.length === 0 &&
  Object.keys(f.terms).length === 0;

/** True when `a` falls on the UTC month and date of `b` (29 February matches only itself). */
function sameMonthDay(a: Day, b: Day): boolean {
  const x = new Date(a * MS_PER_DAY);
  const y = new Date(b * MS_PER_DAY);
  return x.getUTCMonth() === y.getUTCMonth() && x.getUTCDate() === y.getUTCDate();
}

interface Run {
  lo: Day;
  /** Inclusive; null for the open last run. */
  hi: Day | null;
  scale: number;
}

/** The runs a pool's sorted entries cut time into from `asOf`; empty runs are left out. */
function runsOf(entries: readonly ScaleEntry[], asOf: Day): Run[] {
  const runs: Run[] = [];
  const push = (lo: Day, hi: Day | null, scale: number) => {
    const from = Math.max(lo, asOf);
    if (hi === null || hi >= from) runs.push({ lo: from, hi, scale });
  };
  push(asOf, entries[0].from - 1, 1);
  entries.forEach((e, k) => {
    const next = entries[k + 1];
    push(e.from, next === undefined ? null : next.from - 1, e.scale);
  });
  return runs;
}

/**
 * The scale entries naming a baseline pool, in time order (money-frame E6): its own entries and,
 * for a pool of kind `state`, the `state` entries, sorted by `from`; on an equal `from` the
 * pool's own entry wins and the `state` entry is left out.
 */
function entriesOn(entries: readonly ScaleEntry[], pool: Pick<Pool, 'id' | 'kind'>): ScaleEntry[] {
  const own = (e: ScaleEntry) => (e.pool === pool.id ? 1 : 0);
  const sorted = entries
    .filter((e) => e.pool === pool.id || (e.pool === 'state' && pool.kind === 'state'))
    .sort((a, b) => a.from - b.from || own(a) - own(b));
  return sorted.filter((e, k) => sorted[k + 1]?.from !== e.from);
}

/**
 * A baseline pool's scale on `day`: `runsOf` over `entriesOn` the pool (its own entries and, for
 * kind `state`, the `state` entries; the own entry wins a tie); 1 with none, and before `asOf`.
 */
export function scaleOn(
  entries: FinanceLevers['baselineScale'],
  pool: Pick<Pool, 'id' | 'kind'>,
  asOf: Day,
  day: Day
): number {
  const own = entriesOn(entries, pool);
  if (own.length === 0) return 1;
  const run = runsOf(own, asOf).find((r) => r.lo <= day && (r.hi === null || day <= r.hi));
  return run?.scale ?? 1;
}

/** A pool's inflows under its runs (spec 4.4 step 5). Arrivals only from `inflowArrivals`. */
function scaleInflows(inflows: readonly Inflow[], runs: readonly Run[]): Inflow[] {
  const out: { first: Day; inflow: Inflow }[] = [];
  const once = (day: Day, dollars: number) => {
    if (dollars > 0) out.push({ first: day, inflow: { kind: 'once', day, dollars } });
  };
  for (const inflow of inflows) {
    for (const run of runs) {
      if (run.scale === 0) continue;
      const days = inflowArrivals(inflow, run.lo, run.hi ?? LAST_DAY);
      if (days.length === 0) continue;
      if (inflow.kind === 'once') {
        once(days[0], Math.round(inflow.dollars * run.scale));
        continue;
      }
      const dollars = Math.round(inflow.dollarsPerYear * run.scale);
      if (dollars === 0) continue;
      if (run.hi !== null) {
        for (const d of days) once(d, dollars);
        continue;
      }
      // The open run: restart the yearly inflow on a true anniversary, so a 29 February inflow
      // never restarts from a 28 February; any earlier arrival of the run stays a `once`.
      const a = days.find((d) => sameMonthDay(d, inflow.from));
      for (const d of days) if (a === undefined || d < a) once(d, dollars);
      if (a !== undefined)
        out.push({
          first: a,
          inflow: { kind: 'yearly', from: a, to: inflow.to, dollarsPerYear: dollars }
        });
    }
  }
  return out.sort((x, y) => x.first - y.first).map((x) => x.inflow);
}

/** One `off` span per maximal stretch of 0-scale entries (spec 4.4 step 5, `to` inclusive). */
function offSpans(pool: string, entries: readonly ScaleEntry[]): OffSpan[] {
  const spans: OffSpan[] = [];
  let from: Day | null = null;
  for (const e of entries) {
    if (e.scale === 0) from ??= e.from;
    else if (from !== null) {
      spans.push({ pool, from, to: e.from - 1 });
      from = null;
    }
  }
  if (from !== null) spans.push({ pool, from, to: null });
  return spans;
}

/**
 * The plan's `finance` (spec 2026-11-09 section 4.4, F17): the dataset's baseline `base` under
 * the levers' baseline scales, then the added pools and programmes, on the resolved terms. Empty
 * levers return `base` itself; no baseline returns undefined. Throws `LeverFormatError` for a
 * baseline id the data lacks or a programme needing a term that is not resolved. Never mutates.
 */
export function buildFinance(
  base: SimInput['finance'],
  f: FinanceLevers,
  asOf: Day,
  roundSetting?: string
): SimInput['finance'] {
  if (base === undefined) return undefined;
  const rounds = base.rounds;
  if (roundSetting !== undefined && !rounds?.settings.list.some((s) => s.id === roundSetting))
    fail('rounds', `no round setting ${roundSetting} in this data`);
  if (isEmpty(f))
    return roundSetting === undefined || roundSetting === base.roundSetting
      ? base
      : { ...base, roundSetting };

  const baseIds = new Set(base.pools.map((p) => p.id));
  const addedIds = new Set(f.pools.map((p) => p.id));
  // In a policy the pool `state` names every state stream's pool (and a lone pool `state`).
  const stateStreams = base.pools.filter((p) => p.kind === 'state').map((p) => p.id);
  const namesPool = (entryPool: string, id: string) =>
    entryPool === id || (entryPool === 'state' && stateStreams.includes(id));
  f.baselineScale.forEach((e, i) => {
    if (!baseIds.has(e.pool) && !(e.pool === 'state' && stateStreams.length > 0))
      fail(`finance.baselineScale[${i}].pool`, `no baseline pool ${e.pool} in this data`);
  });
  f.programmes.forEach((g, i) => {
    if (!g.pool.startsWith('u-') && !baseIds.has(g.pool) && !addedIds.has(g.pool))
      fail(`finance.programmes[${i}].pool`, `no baseline pool ${g.pool} in this data`);
  });

  const terms = resolveTerms(MARKET_TERMS, f.terms);
  const needs = (g: Programme, path: string) => {
    const key = missingTerms(g.instrument, terms)[0];
    if (key !== undefined) fail(path, `${g.instrument.kind} needs ${key}, which is not sourced`);
  };
  base.programmes.forEach((g, i) => needs(g, `base.programmes[${i}].instrument`));
  f.programmes.forEach((g, i) => needs(g, `finance.programmes[${i}].instrument`));

  const off: OffSpan[] = [...base.off];
  const pools = base.pools.map((pool) => {
    // Under rounds in time order, as `scaleOn` reads them; without rounds as today.
    const entries =
      rounds === undefined
        ? f.baselineScale.filter((e) => namesPool(e.pool, pool.id))
        : entriesOn(f.baselineScale, pool);
    if (entries.length === 0) return pool;
    off.push(...offSpans(pool.id, entries));
    return { ...pool, inflows: scaleInflows(pool.inflows, runsOf(entries, asOf)) };
  });

  if (rounds === undefined)
    return {
      pools: [...pools, ...f.pools],
      programmes: [...base.programmes, ...f.programmes],
      off,
      slope: base.slope,
      terms
    };
  // Under rounds (money-frame E6) a market programme is not in the input, nor an added pool it
  // leaves with no programme; the base's own were left out when the input was built.
  const kept = withoutMarket(f.pools, f.programmes);
  return {
    pools: [...pools, ...kept.pools],
    programmes: [...base.programmes, ...kept.programmes],
    off,
    slope: base.slope,
    terms,
    rounds,
    roundSetting: roundSetting ?? base.roundSetting
  };
}

/**
 * `programmes` without those of reach `market`, and `pools` without each pool that had a
 * programme and has none left; a pool that had none stays. Order is kept.
 */
export function withoutMarket(
  pools: readonly Pool[],
  programmes: readonly Programme[]
): { pools: Pool[]; programmes: Programme[] } {
  const kept = programmes.filter((g) => g.reach !== 'market');
  const had = new Set(programmes.map((g) => g.pool));
  const has = new Set(kept.map((g) => g.pool));
  return { pools: pools.filter((p) => !had.has(p.id) || has.has(p.id)), programmes: kept };
}
