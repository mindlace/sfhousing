// Serving the funding line and the award (spec rules 10, 11): one scan a month in line order,
// each application tested against the pools as they stand, an award starting its funded project.
import { projectDollars, type Prototype } from '$lib/sim/finance';
import { pathwayFrom } from '$lib/sim/world/rules/stages';
import {
  awardPasses,
  awardSet,
  coverageLevel,
  holdOf,
  type Award
} from '$lib/sim/world/rules/funding';
import { seedHash, streamOf } from '$lib/sim/world/rules/rng';
import type { Day } from '$lib/timelapse/time';
import type { Pathway, ProjectKind } from '$lib/timelapse/types';
import { lotRow } from '../columns';
import { lotEntity, ordinaryStart } from '../rates';
import { LOT_FREE, type FundedStart, type StepCtx } from '../types';
import { leaveLine } from './apply';
import { closeSpent } from './closing';
import { KIND_AFFORDABLE, fundOf, poolRowOf, type FundLine, type FundPools } from './columns';
import { frameMoney, type FrameMoney } from './frame-money';
import { firstAtMost, lineIndex, rowOfSeq, startAfter, type Group } from './line-index';
import { linePrototype, sizedPrototype } from './line-price';
import { availableOf, commitAward, heldOf, holdingReturns } from './pools';
import { shadowAward } from './shadow';

/** Line row `i`'s kind as the award rule reads it. */
export const kindOf = (line: FundLine, i: number): ProjectKind =>
  line.kind[i] === KIND_AFFORDABLE ? 'affordable' : 'market';

/** `serveLine`'s options. */
export interface ServeOpts {
  /** False serves by the direct scan (every waiting row asks the award rule); default true. */
  grouped?: boolean;
  /** True runs `closeSpent` after the scan, inside `holdingReturns`; default false. */
  closing?: boolean;
}

/** The money serving reads in `ctx`'s month (rule 10). */
export interface ServingMoney {
  fm: FrameMoney;
  /** The world pool row of each frame pool index. */
  rowOf: number[];
  /** Available money of frame pool index `q`, less what was returned during this scan. */
  avail: (q: number) => number;
}

/** Serving's view of the pools under `ctx.frame`; `avail` reads them as they stand when called. */
export function servingMoney(ctx: StepCtx): ServingMoney {
  const { pools } = fundOf(ctx.world);
  const fm = frameMoney(ctx.timeline, ctx.frame);
  const fin = fm.fin;
  const rowOf = fin.pools.map((p) => poolRowOf(pools, p.id));
  const avail = (q: number): number =>
    availableOf(pools, rowOf[q], fin.pools[q]) - heldOf(pools, rowOf[q]);
  return { fm, rowOf, avail };
}

/**
 * System 5 (rule 10): one scan in line order (rows 0..n-1, skipping `gone`), each against the
 * pools as they stand.
 *
 * City money comes last (sec-design-city-last). A waiting affordable row holds when `holdOf`
 * says so against the pools less what earlier holders in this scan took: its federal ask and its
 * state award then come out of what every later row is offered, whether or not it is awarded. A
 * holder is awarded by the award rule on the money the awards before it have left, its own
 * holding counted as its (`serveHolder`); the City tier, never held, thus pays holders in line
 * order, each whose whole gap it covers. A holder not awarded commits nothing and is read in its
 * place again next month, when its holding is taken anew; money held that no award spent stays in
 * its pool and lapses with it. An affordable row that does not hold is not awarded. A market row
 * is served as before, in its place. An award's chain may take a later lot's rows off the line (an ordinary
 * start marks them `gone`); they are skipped. Money that moves after the scan waits for next
 * month's: there is no second scan. So does money an award's chain returns during the scan (a
 * release or repayment): it is held out of the scan's available money (`holdingReturns`), while
 * commits and losses apply at once.
 *
 * Rule 8's guard is lazy: a row whose lot is no longer free (its ordinary clock fired, also when
 * that start gained no home, which the core does without a 'start') is found when it would be
 * awarded, and then its lot's rows leave the line and the scan goes on. Awards, days, events and
 * ledger are those of a guard on every row; only the month a dead row leaves differs (it waits
 * until it would pass, or until Task 9 lapses it). Task 9's lapse and replan must therefore never
 * `due.put` a lot that is not free.
 *
 * Grouped serving (the rule 1 decision; groups as `line.ts:194-415` makes them, kept in
 * `line-index.ts` across months): applications with one award rule (kind, joined bundle ids and,
 * for market, prototype) share a group, and in a group the rule is monotone in the size, so it
 * passes for exactly the members of size at most the group's threshold H. A pass takes the
 * earliest member, after the last row decided, among the groups' members at most H; confirms it
 * with the rule at its own size; and drops every H after an award (its commit and its chain's
 * money events move money). The rows awarded, their order and their days are the direct scan's
 * (`opts.grouped === false`, a test seam).
 *
 * With `opts.closing`, the spent pools close after the scan's last row (`closeSpent`), against
 * the money the scan held out.
 */
export function serveLine(ctx: StepCtx, opts: ServeOpts = {}): void {
  const { pools } = fundOf(ctx.world);
  holdingReturns(pools, () => {
    scanLine(ctx, opts);
    if (opts.closing) closeSpent(ctx);
  });
}

/** `serveLine`'s scan, with money returned during it held (`holdingReturns`). */
function scanLine(ctx: StepCtx, opts: ServeOpts): void {
  const { line } = fundOf(ctx.world);
  const { fm, rowOf, avail: standing } = servingMoney(ctx);
  /** By frame pool index: what holders in this scan took and no award has committed. */
  const held = new Float64Array(fm.fin.pools.length);
  /** What a later row is offered: the pools as they stand, less the holders' money. */
  const avail = (q: number): number => standing(q) - held[q];
  if (opts.grouped === false) {
    const n = line.n;
    for (let i = 0; i < n; i++) {
      if (line.gone[i] === 1) continue;
      const bundle = offeredBundle(fm, line, i);
      const kind = kindOf(line, i);
      const units = line.units[i];
      const proto = linePrototype(ctx.timeline, line, i);
      if (kind === 'affordable') {
        const takes = holdOf(bundle, kind, proto, units, avail, fm.index);
        if (takes !== null) serveHolder(ctx, fm, line, i, bundle, proto, takes, held, avail, rowOf);
        continue;
      }
      if (!awardPasses(bundle, kind, proto, units, avail, fm.index)) continue;
      serveRow(ctx, fm, line, i, bundle, proto, avail, rowOf);
    }
    return;
  }

  const idx = lineIndex(line);
  /** Each group's H for the pools as they stand. */
  const hs = new Map<Group, number>();
  const hOf = (g: Group): number => {
    let h = hs.get(g);
    if (h === undefined) {
      const bundle = fm.bundleIds(g.bundle);
      if (bundle === null) throw notOffered(g.bundle);
      const kind: ProjectKind = g.kind === KIND_AFFORDABLE ? 'affordable' : 'market';
      // Every member of a group shares one price tag (an affordable row's tag is its cost
      // multiple), so the first member prices the group.
      const r = g.rep;
      const choice = ctx.timeline.frameAt(r.viewMonth).view.pre.choice;
      const proto = sizedPrototype(choice, r.btype, r.stories, r.units, r.cstep);
      // An affordable row is read when it holds (`holdOf` is monotone in the size); a market
      // row when the award rule passes.
      h =
        kind === 'affordable'
          ? threshold(g, (u) => holdOf(bundle, kind, proto, u, avail, fm.index) !== null)
          : threshold(g, (u) => awardPasses(bundle, kind, proto, u, avail, fm.index));
      hs.set(g, h);
    }
    return h;
  };
  /** The `seq` of the last row decided in this scan, as the scan's position. */
  let after = -1;
  for (;;) {
    let best: Group | null = null;
    let bestSeq = Infinity;
    for (const g of idx.groups) {
      if (g.alive === 0) continue;
      const h = hOf(g);
      if (g.min[1] > h) continue;
      const k = firstAtMost(g, startAfter(g, after), h);
      if (k >= 0 && g.seqs[k] < bestSeq) {
        best = g;
        bestSeq = g.seqs[k];
      }
    }
    if (best === null) break;
    after = bestSeq;
    const i = rowOfSeq(line, bestSeq);
    if (i < 0 || line.gone[i] === 1)
      throw new Error(`serveLine: the line index names row seq ${bestSeq}, not waiting`);
    const bundle = offeredBundle(fm, line, i);
    const proto = linePrototype(ctx.timeline, line, i);
    const kind = kindOf(line, i);
    if (kind === 'affordable') {
      // A hold moves what later rows are offered, as an award does: every H is dropped.
      const takes = holdOf(bundle, kind, proto, line.units[i], avail, fm.index);
      if (takes === null) continue;
      if (serveHolder(ctx, fm, line, i, bundle, proto, takes, held, avail, rowOf)) hs.clear();
      continue;
    }
    if (!awardPasses(bundle, kind, proto, line.units[i], avail, fm.index)) continue;
    if (serveRow(ctx, fm, line, i, bundle, proto, avail, rowOf)) hs.clear();
  }
}

/**
 * Affordable line row `i`, which holds `takes` (sec-design-city-last): rule 8's lazy guard (a lot
 * no longer free takes its rows off the line and holds nothing), else its holding is added to
 * `held` and the award rule is asked on what later rows are offered plus its own holding. When it
 * passes, the award commits its money and its holding leaves `held`; when not, the holding stays
 * for the rest of the scan and nothing is committed. True when it held.
 */
function serveHolder(
  ctx: StepCtx,
  fm: FrameMoney,
  line: FundLine,
  i: number,
  bundle: readonly number[],
  proto: Prototype,
  takes: ReadonlyMap<number, number>,
  held: Float64Array,
  avail: (q: number) => number,
  rowOf: readonly number[]
): boolean {
  const li = lotRow(ctx.world.lots, line.lot[i]);
  if (li >= 0 && ctx.world.lots.state[li] !== LOT_FREE) {
    leaveLine(line, line.lot[i]);
    return false;
  }
  for (const [q, d] of takes) held[q] += d;
  const own = (q: number): number => avail(q) + (takes.get(q) ?? 0);
  if (!awardPasses(bundle, 'affordable', proto, line.units[i], own, fm.index)) return true;
  // An affordable award is always made (`awardRow` refuses only a market one); its commit
  // replaces the holding.
  awardRow(ctx, fm, line, i, bundle, proto, own, rowOf);
  for (const [q, d] of takes) held[q] -= d;
  return true;
}

/**
 * The error for a waiting row whose bundle names a programme the frame does not offer. Never
 * legitimate: `policyChanged` re-makes every waiting row when the money changes (rule 17), and an
 * application joins under the frame of its month (`applyLots`).
 */
function notOffered(bundle: string): Error {
  return new Error(`serveLine: the frame does not offer every programme of bundle '${bundle}'`);
}

/** Row `i`'s bundle as programme indices of the frame; throws when it names one not offered. */
function offeredBundle(fm: FrameMoney, line: FundLine, i: number): number[] {
  const bundle = fm.bundleIds(line.bundle[i]);
  if (bundle === null) throw notOffered(line.bundle[i]);
  return bundle;
}

/**
 * The largest size from 1 to the group's largest live size at which `passes` holds (`line.ts`
 * threshold): exact on [least, largest] of the live members, so it stays right while members
 * only leave.
 */
function threshold(g: Group, passes: (units: number) => boolean): number {
  const lo0 = g.min[1];
  const hi0 = g.max[1];
  if (lo0 === Infinity) return 0;
  if (!passes(lo0)) return lo0 - 1;
  if (passes(hi0)) return hi0;
  let lo = lo0;
  let hi = hi0;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (passes(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * Line row `i`, which the award rule passes: rule 8's lazy guard (a lot no longer free takes its
 * rows off the line; same test as startRow's), else its award (which P2 may refuse to a market
 * row, `awardRow`). True when it was awarded.
 */
function serveRow(
  ctx: StepCtx,
  fm: FrameMoney,
  line: FundLine,
  i: number,
  bundle: readonly number[],
  proto: Prototype,
  avail: (q: number) => number,
  rowOf: readonly number[]
): boolean {
  const li = lotRow(ctx.world.lots, line.lot[i]);
  if (li >= 0 && ctx.world.lots.state[li] !== LOT_FREE) {
    leaveLine(line, line.lot[i]);
    return false;
  }
  return awardRow(ctx, fm, line, i, bundle, proto, avail, rowOf);
}

/**
 * P2: true when free `lot`'s ordinary start, the attempt an award would pre-empt, falls in this
 * month on a day before `day`. Read as system 6 reads it (`world.ts` startOf): the lot's attempt
 * and the day it became free, frames through `ctx.month`. Such a lot is in this month's ordinary
 * starts, which make it after the scan.
 */
function startsBefore(ctx: StepCtx, lot: number, day: Day): boolean {
  const l = ctx.world.lots;
  const li = lotRow(l, lot);
  const r = li < 0 ? ctx.statics.asOf : l.r[li];
  const k = li < 0 ? 0 : l.k[li];
  const s = ordinaryStart(ctx.statics, ctx.timeline, ctx.month, seedHash(ctx.seed), lot, r, k);
  return s !== null && s.month === ctx.month && s.day < day;
}

/**
 * The award of line row `i` (rule 11), which the award rule passes against the pools as they
 * stand: its set, day and `FundedStart`, the commit, the row leaving the line, the shadow of the
 * ordinary start it pre-empts (rule 20), the funded start and the `'award'` event. Both scans
 * award through this one function. P2: a market award never delays a start. When the lot's
 * ordinary start falls this month before the award day, no award is made and nothing moves: the
 * lot's rows leave the line (it starts on its ordinary day, unfunded, in system 6). False then.
 */
function awardRow(
  ctx: StepCtx,
  fm: FrameMoney,
  line: FundLine,
  i: number,
  bundle: readonly number[],
  proto: Prototype,
  avail: (q: number) => number,
  rowOf: readonly number[]
): boolean {
  const { pools } = fundOf(ctx.world);
  const units = line.units[i];
  const kind = kindOf(line, i);
  const award = awardSet(bundle, kind, proto, units, avail, fm.index);
  if (award === null) throw new Error('serveLine: awardPasses and awardSet disagree');
  const asked: number[] = [];
  for (const q of award.asks.keys()) asked.push(rowOf[q]);
  const day = awardDay(ctx, line, i, pools, asked);
  const lot = line.lot[i];
  if (kind === 'market' && startsBefore(ctx, lot, day)) {
    leaveLine(line, lot);
    return false;
  }
  const funded = fundedStartOf(ctx, fm, line, i, award);
  // A funded start appends exactly one row first (`world.ts` startRow); its chain may append
  // more, so the row is read before the call and checked against what it returns.
  const row = ctx.world.projects.n;
  commitAward(ctx, fm, row, day, award, units);
  leaveLine(line, lot);
  // Rule 20: the shadow of the attempt the award pre-empts, read before the start's chain can
  // free the lot and start it again.
  shadowAward(ctx, line, lot, row);
  const got = ctx.startProject(lot, day, funded);
  if (got === -1)
    throw new Error(`serveLine: startProject returned -1 for a funded start on lot ${lot}`);
  if (got !== row)
    throw new Error(`serveLine: startProject made row ${got}, not the predicted row ${row}`);
  ctx.out.event({ kind: 'award', row, day });
  return true;
}

/**
 * Rule 11's award day for line row `i`: the latest of its `applied` day (when it applied this
 * month, else the month's first day) and the day of the latest money that reached, this month,
 * any of the world pool rows `asked` (the capped pools the award asks money of).
 */
export function awardDay(
  ctx: StepCtx,
  line: FundLine,
  i: number,
  pools: FundPools,
  asked: readonly number[]
): Day {
  let day = line.month[i] === ctx.month ? line.applied[i] : ctx.firstDay;
  for (const q of asked) {
    if (pools.moneyMonth[q] === ctx.month && pools.moneyDay[q] > day) day = pools.moneyDay[q];
  }
  return day;
}

/**
 * Rule 11's `FundedStart` for line row `i`: the size of its view, its paying programme ids and its
 * dollars as `fundingOf` computes them, `certain` from the award's
 * coverage and the route drawn from it.
 */
export function fundedStartOf(
  ctx: StepCtx,
  fm: FrameMoney,
  line: FundLine,
  i: number,
  award: Award
): FundedStart {
  const lot = line.lot[i];
  const kind = kindOf(line, i);
  const units = line.units[i];
  const programmes: string[] = [];
  let granted = 0;
  let lent = 0;
  let guaranteed = 0;
  award.set.forEach((g, n) => {
    const it = award.priced.items[n];
    if (it.granted > 0 || it.lent > 0 || it.guaranteed > 0)
      programmes.push(fm.fin.programmes[g].id);
    granted += projectDollars(it.granted, units);
    lent += projectDollars(it.lent, units);
    guaranteed += projectDollars(it.guaranteed, units);
  });
  const certain = coverageLevel(award.priced.coverage) === 1;
  const view = ctx.timeline.frameAt(line.viewMonth[i]).view;
  let pathway: Pathway | null = null;
  if (view.parcels.localProgram[lot] === 1) pathway = 'streamlined';
  else if (certain && kind === 'affordable') {
    // The attempt's stream, as `startRow` makes it.
    const li = lotRow(ctx.world.lots, lot);
    const k = li < 0 ? 0 : ctx.world.lots.k[li];
    const stream = streamOf(seedHash(ctx.seed), lotEntity(ctx.statics, lot), k);
    pathway = pathwayFrom(ctx.frame.newCalibration.affordableRoutes!, stream);
  }
  return {
    kind,
    view,
    f: line.f[i],
    units,
    stories: line.stories[i],
    applied: line.applied[i],
    programmes,
    granted,
    lent,
    guaranteed,
    certain,
    pathway
  };
}
