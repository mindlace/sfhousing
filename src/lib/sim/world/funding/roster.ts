// The City's roster (money-limited spec, sec-design-p4): who joins the funding line. An affordable
// application joins only while the affordable homes already waiting are fewer than `rosterHomes`,
// and never when it asks more of the baseline federal pool than that pool can hold under the
// policy in force that month: its holdYears times its largest arrival. One turned away has spent
// its chance: it is not joined, and its clock, which has a single pass per attempt, never gives it
// another day in that attempt.
import {
  POOL_REQUIRED,
  asksOf,
  chooseStream,
  inflowArrivals,
  type FinanceIndex
} from '$lib/sim/world/rules/funding';
import type { Day } from '$lib/timelapse/time';
import type { Pool } from '$lib/timelapse/types';
import { lotRow } from '../columns';
import { LOT_FREE, type StepCtx } from '../types';
import type { Application } from './apply';
import { KIND_AFFORDABLE, type FundLine } from './columns';
import type { FinanceFrame } from '../policy/frame';
import type { FrameMoney } from './frame-money';
import { linePrototype, sizedPrototype } from './line-price';

/**
 * The largest arrival `pool` has on or after `from`: a yearly inflow's yearly dollars when it
 * still arrives, a single payment's dollars when it is still to come; 0 when nothing arrives.
 * Off spans are not read: a pool switched off offers no programme, so nothing asks it.
 */
export function largestArrival(pool: Pool, from: Day): number {
  let most = 0;
  for (const fl of pool.inflows) {
    if (fl.kind === 'once') {
      if (fl.day >= from && fl.dollars > most) most = fl.dollars;
      continue;
    }
    if (fl.dollarsPerYear <= most) continue;
    if (fl.to === null ? true : inflowArrivals(fl, from, fl.to).length > 0)
      most = fl.dollarsPerYear;
  }
  return most;
}

/**
 * What `pool` can hold from `from` on (sec-design-p3, sec-design-p4): `holdYears` (absent, 1)
 * times its largest arrival.
 */
export function holdOf(pool: Pool, from: Day): number {
  return (pool.holdYears ?? 1) * largestArrival(pool, from);
}

/** By the month's money frame, then its first day: what each required pool can hold. */
const limits = new WeakMap<FinanceFrame, Map<Day, Map<number, number>>>();

/**
 * What each required (baseline federal) pool can hold from `from` on (`holdOf`), read from `fin`,
 * the money frame of the month (`ctx.frame.finance`): the definition in force that month, scaled
 * as its policy scales it. Not from `fm.fin`: a `FrameMoney` is shared by every frame of one id,
 * and the frame id leaves inflows out, so a policy that only scales a pool shares it with the
 * months before. `fm` gives only each pool's rule (pools have the same ids and order in every
 * frame of a timeline).
 */
export function federalLimits(
  fm: FrameMoney,
  fin: FinanceFrame,
  from: Day
): ReadonlyMap<number, number> {
  let byDay = limits.get(fin);
  if (byDay === undefined) limits.set(fin, (byDay = new Map()));
  let m = byDay.get(from);
  if (m === undefined) {
    m = new Map();
    for (let q = 0; q < fin.pools.length; q++)
      if (fm.index.poolRule[q] === POOL_REQUIRED) m.set(q, holdOf(fin.pools[q], from));
    byDay.set(from, m);
  }
  return m;
}

/** Every pool full: an application's asks with nothing short. */
const FULL = (): number => Infinity;

/**
 * The asks of an affordable bundle on the required pools, every pool full and the first state
 * award taken, by bundle array (one per frame money and set), then cost multiple (the only part of
 * the prototype affordable pricing reads), then size.
 */
const requiredAsks = new WeakMap<
  FinanceIndex,
  WeakMap<readonly number[], Map<number, Map<number, [number, number][]>>>
>();

function requiredAsksOf(
  f: FinanceIndex,
  bundle: readonly number[],
  proto: Parameters<typeof asksOf>[3],
  units: number
): [number, number][] {
  let byBundle = requiredAsks.get(f);
  if (byBundle === undefined) requiredAsks.set(f, (byBundle = new WeakMap()));
  let byCost = byBundle.get(bundle);
  if (byCost === undefined) byBundle.set(bundle, (byCost = new Map()));
  const cost = proto.costMultiple ?? 1;
  let bySize = byCost.get(cost);
  if (bySize === undefined) byCost.set(cost, (bySize = new Map()));
  let out = bySize.get(units);
  if (out === undefined) {
    const { set } = chooseStream(bundle, 'affordable', proto, units, FULL, f);
    out = [];
    for (const [q, ask] of asksOf(f, 'affordable', set, proto, units))
      if (f.poolRule[q] === POOL_REQUIRED) out.push([q, ask]);
    bySize.set(units, out);
  }
  return out;
}

/**
 * True when an affordable application of `bundle` (programme indices of `f`) and `units` homes,
 * priced as `proto`, asks some required pool more than `limit` gives it: its asks with every pool
 * full, the first state award taken (the size rule, sec-design-p4). Monotone in `units`.
 */
export function overSize(
  f: FinanceIndex,
  bundle: readonly number[],
  proto: Parameters<typeof asksOf>[3],
  units: number,
  limit: ReadonlyMap<number, number>
): boolean {
  if (limit.size === 0) return false;
  for (const [q, ask] of requiredAsksOf(f, bundle, proto, units)) {
    const most = limit.get(q);
    if (most !== undefined && ask > most) return true;
  }
  return false;
}

/**
 * The homes of the affordable applications waiting on `line` on lots still free, less those over
 * the size rule this month (`limit`, sec-design-p4): one over keeps its place but not its room.
 */
export function homesWaiting(
  ctx: StepCtx,
  fm: FrameMoney,
  line: FundLine,
  limit: ReadonlyMap<number, number>
): number {
  const lots = ctx.world.lots;
  let homes = 0;
  for (let i = 0; i < line.n; i++) {
    if (line.gone[i] === 1 || line.kind[i] !== KIND_AFFORDABLE) continue;
    const li = lotRow(lots, line.lot[i]);
    if (li >= 0 && lots.state[li] !== LOT_FREE) continue;
    const bundle = fm.bundleIds(line.bundle[i]);
    if (
      bundle !== null &&
      overSize(fm.index, bundle, linePrototype(ctx.timeline, line, i), line.units[i], limit)
    )
      continue;
    homes += line.units[i];
  }
  return homes;
}

/**
 * The applications of `apps` that join the line in `ctx.month`, in joining order (key order). A
 * market application always joins. An affordable one joins when it is not over the size rule
 * (`overSize` against `federalLimits` of the month's own money frame) and, with `rosterHomes` in the frame's money,
 * when the homes waiting with the month's earlier joiners in are fewer than it. With no roster
 * there is no cap.
 */
export function admit(
  ctx: StepCtx,
  fm: FrameMoney,
  line: FundLine,
  apps: Application[]
): Application[] {
  const sorted = [...apps].sort((a, b) => a.key - b.key);
  if (!sorted.some((a) => a.kind === KIND_AFFORDABLE)) return sorted;
  const roster = ctx.frame.finance!.rosterHomes;
  const limit = federalLimits(fm, ctx.frame.finance!, ctx.firstDay);
  let waiting = roster === undefined ? 0 : homesWaiting(ctx, fm, line, limit);
  const out: Application[] = [];
  for (const a of sorted) {
    if (a.kind !== KIND_AFFORDABLE) {
      out.push(a);
      continue;
    }
    if (roster !== undefined && !(waiting < roster)) continue;
    if (overSizeApp(ctx, fm, a, limit)) continue;
    out.push(a);
    waiting += a.units;
  }
  return out;
}

/** `overSize` of application `a`, priced in the view of its month. */
function overSizeApp(
  ctx: StepCtx,
  fm: FrameMoney,
  a: Application,
  limit: ReadonlyMap<number, number>
): boolean {
  if (limit.size === 0) return false;
  const bundle = fm.bundleIds(a.bundle);
  if (bundle === null) return false;
  const choice = ctx.timeline.frameAt(a.viewMonth).view.pre.choice;
  const proto = sizedPrototype(choice, a.btype, a.stories, a.units, a.cstep);
  return overSize(fm.index, bundle, proto, a.units, limit);
}
