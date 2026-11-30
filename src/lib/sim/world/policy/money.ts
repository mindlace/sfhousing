/**
 * The money side of each month's policy frame (policy-timeline spec, rules 6, 7, 15 and 16).
 * Pure TS, worker-safe.
 *
 * Rule 6 needs no per-day cutting here: spans begin on a month's first day and end on a month's
 * last day (rule 4), so the policies in force are the same on every day of a month, and the
 * levers in force on the month's first day hold for the whole month. Building `finance` from
 * those levers and reading only the month's days (offered on the first day, arrivals over the
 * month) is exactly "counts only on days inside a span of its policy".
 */
import { buildFinance, scaleOn } from '$lib/sim/levers/finance';
import type { FinanceLevers } from '$lib/sim/levers/types';
import { financeIndexOf, inflowArrivals, isOff, isOffered } from '$lib/sim/world/rules/funding';
import type { FinanceIndex } from '$lib/sim/world/rules/funding';
import type { SimInput } from '$lib/sim/world/input/types';
import { canonicalJson } from '$lib/sim-page/policy';
import type { Policy, SimPolicy4 } from '$lib/timeline/policy4';
import type { Day } from '$lib/timelapse/time';
import type { Pool, Programme, RoundProgramme, RoundsModel } from '$lib/timelapse/types';
import { monthFirstDay, monthLastDay } from '../months';
import type { FinanceFrame, FrameRound } from './frame';
import { capOn, oddsOf, roundDays } from './round-days';

type Finance = NonNullable<SimInput['finance']>;

/** The `fund` effects of a money policy, span by span. */
function fundsOf(p: Policy): { pool: Pool | null; programmes: Programme[] }[] {
  if (p.where.tag !== 'fund') return [];
  return p.spans.flatMap((s) => (s.what.tag === 'fund' ? [s.what] : []));
}

/**
 * The frame order of pool and programme ids (rule 15): the baseline's, in its order, then the
 * added ones in document order, one entry per id. Every money policy counts, on or off, so the
 * arrays do not change when a policy is switched.
 */
export function moneyOrder(
  doc: SimPolicy4,
  base: SimInput['finance']
): { pools: string[]; programmes: string[] } {
  const pools = new Set<string>(base?.pools.map((p) => p.id) ?? []);
  const programmes = new Set<string>(base?.programmes.map((g) => g.id) ?? []);
  for (const p of doc.kinds.money)
    for (const w of fundsOf(p)) {
      if (w.pool !== null) pools.add(w.pool.id);
      for (const g of w.programmes) programmes.add(g.id);
    }
  return { pools: [...pools], programmes: [...programmes] };
}

/**
 * Where an added id's definition comes from when its policy is not in force: the policy's spans
 * in order, each with its definition of the id.
 */
interface Added<T> {
  policy: Policy;
  spans: { from: Day; def: T }[];
}

function addedDefs(doc: SimPolicy4): {
  pools: Map<string, Added<Pool>>;
  programmes: Map<string, Added<Programme>>;
} {
  const pools = new Map<string, Added<Pool>>();
  const programmes = new Map<string, Added<Programme>>();
  const add = <T>(m: Map<string, Added<T>>, id: string, policy: Policy, from: Day, def: T) => {
    let a = m.get(id);
    if (a === undefined) m.set(id, (a = { policy, spans: [] }));
    a.spans.push({ from, def });
  };
  for (const p of doc.kinds.money) {
    if (p.where.tag !== 'fund') continue;
    for (const s of p.spans) {
      if (s.what.tag !== 'fund') continue;
      if (s.what.pool !== null) add(pools, s.what.pool.id, p, s.from, s.what.pool);
      for (const g of s.what.programmes) add(programmes, g.id, p, s.from, g);
    }
  }
  return { pools, programmes };
}

/**
 * The definition of an id whose policy is not in force on `day`: that of the last span begun by
 * then while the policy is on (the last one in force), else the first span's (builder's call).
 * For an id whose policy is not yet in force, the entry carries its first span's definition as a
 * placeholder that S5 forces: it lies outside the frame identity and is never offered, so nothing
 * reads it as in force.
 */
function restingDef<T>(a: Added<T>, day: Day): T {
  let def = a.spans[0].def;
  if (a.policy.on) for (const s of a.spans) if (s.from <= day) def = s.def;
  return def;
}

/** A pool's definition without its inflows: what the frame identity (rule 16) covers. */
function poolShape(p: Pool): Omit<Pool, 'inflows'> {
  const out: Partial<Pool> = { ...p };
  delete out.inflows;
  return out as Omit<Pool, 'inflows'>;
}

/**
 * A pool's recorded yearly inflow (money-frame E6): the mean, over its inflows whose dollars are
 * above 0, of each one's yearly dollars, a `yearly` inflow counting once with its
 * `dollarsPerYear` however long it runs and a `once` inflow once with its `dollars`; 0 with none.
 */
export function recordedYearly(pool: Pool): number {
  let sum = 0;
  let count = 0;
  for (const fl of pool.inflows) {
    const dollars = fl.kind === 'once' ? fl.dollars : fl.dollarsPerYear;
    if (dollars > 0) {
      sum += dollars;
      count++;
    }
  }
  return count === 0 ? 0 : sum / count;
}

/**
 * The first day of the twelve months ending on `day`: the day after its date a year earlier
 * (28 February when that year has no 29 February).
 */
function yearWindowFrom(day: Day): Day {
  const dt = new Date(day * 86_400_000);
  const y = dt.getUTCFullYear() - 1;
  const m = dt.getUTCMonth() + 1;
  let d = dt.getUTCDate();
  if (m === 2 && d === 29 && new Date(Date.UTC(y, 1, 29)).getUTCMonth() !== 1) d = 28;
  return Date.UTC(y, m - 1, d) / 86_400_000 + 1;
}

/** The day of a pool's first inflow above 0; Infinity with none. */
function firstInflowDay(pool: Pool): number {
  let first = Infinity;
  for (const fl of pool.inflows) {
    const dollars = fl.kind === 'once' ? fl.dollars : fl.dollarsPerYear;
    if (dollars > 0) first = Math.min(first, fl.kind === 'once' ? fl.day : fl.from);
  }
  return first;
}

/** What the rounds frame (money-frame E6) reads every month, built once per track. */
interface RoundTables {
  /** 1 for a round pool, by frame pool index. */
  round: Uint8Array;
  programmePool: Int32Array;
  /** The setting's multiple on each pool's odds, by frame pool index; 1 for none. */
  multiple: Float64Array;
  /**
   * Each baseline round pool's `recordedYearly` from the input's pools, by frame pool index; 0
   * for others.
   */
  recorded: Float64Array;
  /**
   * For a baseline round pool whose first inflow above 0 in the input's pools is dated in the
   * twelve months from the dataset date, that day: the pool has money from the dataset date until
   * then. -Infinity for every other pool.
   */
  moneyUntil: Float64Array;
  /** The baseline pools riding behind each pool, ascending, by frame pool index. */
  behind: number[][];
  /** The baseline round programmes, by frame pool index. */
  progs: (RoundProgramme | undefined)[];
  /**
   * The baseline pools that hold their own rounds, each with its programme and the pools riding
   * with it, ascending.
   */
  holders: { pool: number; prog: RoundProgramme; with: number[] }[];
  /**
   * The pool whose programme pays at closing, for each programme whose rounds close, in the
   * rounds model's order, once each: the pool itself, or the pool it rides behind.
   */
  closers: number[];
  /** The added pools of kind `state`, and of kind `federal`, in frame order. */
  addedState: number[];
  addedFederal: number[];
  /** The number of baseline pools: frame pools 0 to `baseline - 1`. */
  baseline: number;
}

/**
 * The per-track tables of E6. A baseline pool the rounds model names is a round pool; an added
 * pool of kind `state` or `federal` is one, by its first definition. An added State pool adds to
 * the programme of the baseline round pool its id names after `renew-`, else to `addedState`'s.
 */
function roundTables(
  rounds: RoundsModel,
  asOf: Day,
  setting: string,
  order: { pools: string[] },
  basePools: Pool[],
  added: Map<string, Added<Pool>>
): RoundTables {
  const multiples = rounds.settings.list.find((s) => s.id === setting)?.multiples;
  if (multiples === undefined) throw new Error(`no round setting ${setting} in this data`);
  const baseline = basePools.length;
  const n = order.pools.length;
  const at = new Map(order.pools.map((id, q) => [id, q]));
  const progOf = new Map(rounds.programmes.map((p) => [p.pool, p]));
  const round = new Uint8Array(n);
  const programmePool = new Int32Array(n).fill(-1);
  const multiple = Float64Array.from(order.pools, (id) => multiples[id] ?? 1);
  const recorded = new Float64Array(n);
  const moneyUntil = new Float64Array(n).fill(-Infinity);
  const behind: number[][] = order.pools.map(() => []);
  const progs: RoundTables['progs'] = order.pools.map((id, q) =>
    q < baseline ? progOf.get(id) : undefined
  );
  const isBaselineRound = (id: string) => {
    const q = at.get(id);
    return q !== undefined && q < baseline && progOf.has(id);
  };
  for (let q = 0; q < baseline; q++) {
    const prog = progs[q];
    if (prog === undefined) continue;
    round[q] = 1;
    recorded[q] = recordedYearly(basePools[q]);
    const first = firstInflowDay(basePools[q]);
    if (first >= asOf && yearWindowFrom(first) <= asOf) moneyUntil[q] = first;
    const on = prog.rides?.how === 'behind' ? at.get(prog.rides.on) : undefined;
    programmePool[q] = on !== undefined && on < baseline ? on : q;
    if (on !== undefined && on < baseline) behind[on].push(q);
  }
  const addedState: number[] = [];
  const addedFederal: number[] = [];
  for (let q = baseline; q < n; q++) {
    const id = order.pools[q];
    const kind = added.get(id)!.spans[0].def.kind;
    if (kind !== 'state' && kind !== 'federal') continue;
    round[q] = 1;
    if (kind === 'federal') {
      addedFederal.push(q);
      continue;
    }
    addedState.push(q);
    const named = id.startsWith('renew-') ? id.slice('renew-'.length) : '';
    const target = at.get(isBaselineRound(named) ? named : rounds.addedState);
    if (target === undefined || target >= baseline || programmePool[target] < 0)
      throw new Error(`no State programme in this data for the added pool ${id}`);
    programmePool[q] = programmePool[target];
  }
  const holders: RoundTables['holders'] = [];
  for (let q = 0; q < baseline; q++) {
    const prog = progs[q];
    if (prog === undefined || prog.rides !== null) continue;
    const riders: number[] = [];
    for (let r = 0; r < baseline; r++) {
      const rides = progs[r]?.rides;
      if (rides?.how === 'with' && at.get(rides.on) === q) riders.push(r);
    }
    holders.push({ pool: q, prog, with: riders });
  }
  const closers: number[] = [];
  for (const p of rounds.programmes) {
    const q = at.get(p.pool);
    if (!p.closes || q === undefined || q >= baseline) continue;
    const target = programmePool[q];
    if (!closers.includes(target)) closers.push(target);
  }
  return {
    round,
    programmePool,
    multiple,
    recorded,
    moneyUntil,
    behind,
    progs,
    holders,
    closers,
    addedState,
    addedFederal,
    baseline
  };
}

/**
 * The rounds parts of month `m`'s frame and its id's `rounds` member (E6): the scale on each
 * pool, the rounds held for each baseline pool that holds its own, `closing`, and per round pool
 * `[id, multiple, scale]`. An added pool's money at a round is outside the id.
 */
function roundParts(
  t: RoundTables,
  when: { asOf: Day; m: number; first: Day },
  pools: Pool[],
  programmes: Programme[],
  offered: Uint8Array,
  levers: FinanceLevers
): {
  frame: Required<Pick<FinanceFrame, 'round' | 'rounds' | 'scale' | 'programmePool' | 'closing'>>;
  key: [string, number, number][];
} {
  const n = pools.length;
  const scale = new Float64Array(n).fill(1);
  for (let q = 0; q < t.baseline; q++)
    scale[q] = scaleOn(levers.baselineScale, pools[q], when.asOf, when.first);
  // A pool is open in the month when some programme on it is on offer and its scale is above 0.
  // An added pool's scale is 1, so for one this is "has a programme on offer": it is in force and
  // not off.
  const at = new Map(pools.map((p, q) => [p.id, q]));
  const open = new Uint8Array(n);
  programmes.forEach((g, i) => {
    const q = at.get(g.pool)!;
    if (offered[i] === 1 && scale[q] > 0) open[q] = 1;
  });

  /** A pool's inflows in the frame arriving in the twelve months ending on `day`. */
  const yearMoney = (q: number, day: Day): number => {
    const from = yearWindowFrom(day);
    let sum = 0;
    for (const fl of pools[q].inflows) {
      const dollars = fl.kind === 'once' ? fl.dollars : fl.dollarsPerYear;
      sum += dollars * inflowArrivals(fl, from, day).length;
    }
    return sum;
  };
  /** An added pool's money at a round on `day`: 0 while it is not open. */
  const addedMoney = (q: number, day: Day): number => (open[q] === 1 ? yearMoney(q, day) : 0);
  /**
   * Whether baseline round pool `q` pays a round on `day`: open in the month, with money in the
   * twelve months ending on the day, or before a first inflow dated in the dataset's first
   * twelve months.
   */
  const pays = (q: number, day: Day): boolean =>
    open[q] === 1 && (day < t.moneyUntil[q] || yearMoney(q, day) > 0);
  /** Dollars over a pool's recorded yearly inflow; 0 when that is 0. */
  const share = (dollars: number, q: number) => (t.recorded[q] > 0 ? dollars / t.recorded[q] : 0);
  /**
   * The added State pools funding the programme of pool `q` on `day`, in frame order, each with
   * its money.
   */
  const fundersOf = (q: number, day: Day): [number, number][] =>
    t.addedState.flatMap((a): [number, number][] => {
      if (t.programmePool[a] !== q) return [];
      const dollars = addedMoney(a, day);
      return dollars > 0 ? [[a, dollars]] : [];
    });
  // The pays rule: its own pool when that pays, else the first pool riding behind it that pays,
  // else the first added State pool that funds it; -1 for none. With the programme's money.
  const payerOf = (q: number, day: Day): { payer: number; money: number } => {
    const funders = fundersOf(q, day);
    const own = pays(q, day) ? q : (t.behind[q].find((r) => pays(r, day)) ?? -1);
    const payer = own >= 0 ? own : (funders[0]?.[0] ?? -1);
    let money = own >= 0 ? scale[own] : 0;
    for (const [, dollars] of funders) money += share(dollars, q);
    return { payer, money };
  };

  const rounds: FrameRound[] = [];
  // The round days this month of each holder, and of each pool riding with it.
  const daysOf = new Map<number, Day[]>();
  for (const h of t.holders) {
    const days = roundDays(h.prog, when.asOf, when.m);
    for (const q of [h.pool, ...h.with]) daysOf.set(q, days);
    for (const day of days) {
      const { payer, money } = payerOf(h.pool, day);
      if (payer < 0) continue;
      // The added federal pools' boost on a round whose programme closes, while they have a
      // programme on offer: 1 plus the sum of their shares, so two pools of a size act as one of
      // twice the size.
      let boost = 1;
      if (h.prog.closes) for (const f of t.addedFederal) boost += share(addedMoney(f, day), h.pool);
      const riders: FrameRound['riders'] = [];
      // A rider is listed only while it pays itself on the round's day; its money then adds its
      // programme's added State pools' share.
      for (const r of h.with) {
        if (!pays(r, day)) continue;
        const { money: riderMoney } = payerOf(r, day);
        riders.push({ pool: r, odds: oddsOf(t.progs[r]!, t.multiple[r] * riderMoney) });
      }
      rounds.push({
        pool: h.pool,
        pays: payer,
        day,
        leadDays: h.prog.leadDays,
        closes: h.prog.closes,
        odds: oddsOf(h.prog, t.multiple[h.pool] * money * boost),
        cap: capOn(h.prog, day),
        riders
      });
    }
  }
  rounds.sort((a, b) => a.day - b.day || a.pool - b.pool);
  // A closing programme's payer at its first round this month that has one, read on the round's
  // day; on the month's first day when the programme has no round day this month. A programme
  // with round days this month of which none is held is left out.
  const closing = t.closers
    .map((q) => {
      const days = daysOf.get(q) ?? [];
      if (days.length === 0) return payerOf(q, when.first).payer;
      for (const day of days) {
        const { payer } = payerOf(q, day);
        if (payer >= 0) return payer;
      }
      return -1;
    })
    .filter((q) => q >= 0);

  const key: [string, number, number][] = [];
  for (let q = 0; q < n; q++)
    if (t.round[q] === 1) key.push([pools[q].id, t.multiple[q], scale[q]]);
  return {
    frame: {
      round: t.round.slice(),
      rounds,
      scale,
      programmePool: t.programmePool.slice(),
      closing
    },
    key
  };
}

export interface MoneyTrack {
  /**
   * Call for m = 1, 2, … in order; null when `input.finance` or its `rounds` is undefined (frames
   * then have `finance: null`: a dataset without rounds runs with no public money).
   */
  month(m: number, levers: FinanceLevers): { frame: FinanceFrame; key: string } | null;
}

/**
 * The money frames of `doc` on `input`'s dataset. `levers` for month m are the money in force on
 * its first day (`moneyLeversOf(inForceAt(doc, monthFirstDay(asOf, m)))`). `buildFinance` runs
 * once per distinct levers for the track's life, so its calls are bounded by the distinct sets of
 * spans in force, not by months.
 */
export function createMoneyTrack(
  doc: SimPolicy4,
  input: Pick<SimInput, 'asOf' | 'finance'>
): MoneyTrack {
  const base = input.finance;
  const asOf = input.asOf;
  if (base === undefined || base.rounds === undefined) return { month: () => null };

  const order = moneyOrder(doc, base);
  const poolAt = new Map(order.pools.map((id, q) => [id, q]));
  const added = addedDefs(doc);
  const built = new Map<string, FinanceIndex>();
  // Under rounds (money-frame E6) the setting is the input's alone.
  const tables =
    base.rounds === undefined
      ? null
      : roundTables(base.rounds, asOf, base.roundSetting!, order, base.pools, added.pools);
  // The dataset's own lapsing pools and their yearly inflows, unscaled and whatever is off; none
  // under rounds.
  const lapsing = (tables === null ? base.pools : []).flatMap((p) =>
    p.lapse === 'yearly'
      ? p.inflows.flatMap((fl) => (fl.kind === 'yearly' ? [{ pool: poolAt.get(p.id)!, fl }] : []))
      : []
  );

  const indexOf = (levers: FinanceLevers): FinanceIndex => {
    const k = canonicalJson(levers);
    let idx = built.get(k);
    if (idx === undefined) {
      idx = financeIndexOf(buildFinance(base, levers, asOf, base.roundSetting) as Finance);
      built.set(k, idx);
    }
    return idx;
  };

  return {
    month(m, levers) {
      const idx = indexOf(levers);
      const fin = idx.finance;
      const first = monthFirstDay(asOf, m);
      const last = monthLastDay(asOf, m);

      const finPool = new Map(fin.pools.map((p, q) => [p.id, q]));
      const finProg = new Map(fin.programmes.map((g, i) => [g.id, i]));
      const pools = order.pools.map((id) => {
        const q = finPool.get(id);
        return q !== undefined ? fin.pools[q] : restingDef(added.pools.get(id)!, first);
      });
      const offered = new Uint8Array(order.programmes.length);
      const programmes = order.programmes.map((id, g) => {
        const i = finProg.get(id);
        if (i === undefined) return restingDef(added.programmes.get(id)!, first);
        if (isOffered(idx, i, first)) offered[g] = 1;
        return fin.programmes[i];
      });

      // The engine's treasury built them, over this month's days only.
      const lo = m === 1 ? asOf : first;
      const arrivals: FinanceFrame['arrivals'] = [];
      fin.pools.forEach((p, q) => {
        const pool = poolAt.get(p.id)!;
        if (tables?.round[pool] === 1) return; // a round pool's inflows reach no balance
        for (const fl of p.inflows) {
          const dollars = fl.kind === 'once' ? fl.dollars : fl.dollarsPerYear;
          for (const day of inflowArrivals(fl, lo, last))
            if (!isOff(idx, q, day)) arrivals.push({ pool, day, dollars });
        }
      });
      arrivals.sort((a, b) => a.day - b.day || a.pool - b.pool); // stable: inflow order

      const lapses: NonNullable<FinanceFrame['lapses']> = [];
      for (const { pool, fl } of lapsing)
        for (const day of inflowArrivals(fl, lo, last))
          if (day !== asOf) lapses.push({ pool, day });
      lapses.sort((a, b) => a.day - b.day || a.pool - b.pool);

      const onOffer: [string, Programme][] = [];
      const drawn = new Set<number>();
      programmes.forEach((g, i) => {
        if (offered[i] !== 1) return;
        onOffer.push([g.id, g]);
        drawn.add(poolAt.get(g.pool)!);
      });
      const parts =
        tables === null
          ? null
          : roundParts(tables, { asOf, m, first }, pools, programmes, offered, levers);
      const key = canonicalJson({
        offered: onOffer,
        pools: [...drawn].sort((a, b) => a - b).map((q) => [pools[q].id, poolShape(pools[q])]),
        terms: fin.terms,
        slope: fin.slope,
        ...(parts === null ? {} : { rounds: parts.key })
      });

      return {
        frame: {
          pools,
          programmes,
          offered,
          slope: fin.slope,
          terms: fin.terms,
          arrivals,
          ...(parts !== null
            ? parts.frame
            : {
                ...(lapses.length > 0 ? { lapses } : {}),
                ...(base.rosterHomes !== undefined ? { rosterHomes: base.rosterHomes } : {})
              })
        },
        key
      };
    }
  };
}
