// Serving the funding line and the award (spec rules 10, 11): one scan a month in line order,
// each application tested against the pools as they stand, an award starting its funded project.
import { projectDollars, type Prototype } from '$lib/sim/finance';
import { pathwayFrom } from '$lib/sim/world/rules/stages';
import { isCityTier } from '$lib/sim/finance/instruments';
import {
  POOL_REQUIRED,
  awardPasses,
  awardSet,
  coverageLevel,
  everAwardable,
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
import { linePrototype } from './line-price';
import { sizedPrototype } from '../sized-price';
import { availableOf, commitAward, heldOf, holdingReturns } from './pools';
import { federalLimits, overSize } from './roster';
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
 * The City commits in line order, and federal money moves only at an award
 * (sec-design-city-last). Each waiting affordable application is read in its place:
 * - one that could not be awarded whatever the pools held (`payable`: the City ceiling caps it, its
 *   required federal programme is not offered, or it asks the baseline federal pool more than its
 *   holdYears times its largest arrival this month, sec-design-p4) is passed over;
 * - the City commits to it when the award rule passes with every required (federal) pool taken as
 *   full and the City tier at what it holds less what its earlier commitments in this serving
 *   withheld (`Serving.commit`); the first it cannot commit to ends its commitments: from then on
 *   every later affordable application is offered the City tier at 0 (`Serving.afford`), so only
 *   one whose gap asks nothing of it can be awarded;
 * - one it commits to is awarded when the award rule passes on the pools as the awards before it
 *   left them (the federal pool now as it stands); only then is anything committed;
 * - one it commits to that the federal pool cannot pay is not awarded and commits nothing: its
 *   City asks are withheld from every later application in this serving (`Serving.withheld`),
 *   market ones included, and it is read in its place again next month. One whose gap asks
 *   nothing of the City tier withholds nothing.
 * A market row is served as before, in its place, on the pools less the City money withheld
 * (`Serving.market`); the end of the City's commitments does not bind it. P2 still holds: a
 * market award never delays a start (`awardRow`).
 *
 * An award's chain may take a later lot's rows off the line (an ordinary start marks them
 * `gone`); they are skipped. Money that moves after the scan waits for next month's: there is no
 * second scan. So does money an award's chain returns during the scan (a release or repayment):
 * it is held out of the scan's available money (`holdingReturns`), while commits and losses apply
 * at once.
 *
 * Rule 8's guard is lazy: a row whose lot is no longer free (its ordinary clock fired, also when
 * that start gained no home, which the core does without a 'start') is found when it would move
 * money or end the City's commitments (an award, a withholding, an end), and then its lot's rows
 * leave the line and the scan goes on. Awards, days, events and ledger are those of a guard on
 * every row; only the month a dead row leaves differs.
 *
 * Grouped serving (the rule 1 decision; groups as `line.ts:194-415` makes them, kept in
 * `line-index.ts` across months): applications with one award rule (kind, joined bundle ids and,
 * for market, prototype) share a group, and in a group each test read here is monotone in the
 * size, so it passes for exactly the members of size at most the group's threshold H. A market
 * group's H is the award rule's on `Serving.market`; an affordable group's is `payable`'s before
 * the City's end (it reads no money) and, after it, `payable` and the award rule on
 * `Serving.afford`. A
 * pass takes the earliest member, after the last row decided, among the groups' members at most
 * H, and decides it as the direct scan does; every H is found again after an award, a withholding
 * or the end. The rows awarded, their order and their days are the direct scan's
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

/** One serving's state: the money each kind of row is offered, and the City's commitments. */
interface Serving {
  fm: FrameMoney;
  rowOf: number[];
  /** By frame pool index: City money committed to an application the federal pool could not pay. */
  withheld: Float64Array;
  /** By frame pool index: 1 for a City-tier pool (`isCityTier`). */
  isCity: Uint8Array;
  /** True once the City could not commit to an application in this serving. */
  ended: boolean;
  /** What a market row is offered: the pools as they stand, less the City money withheld. */
  market: (q: number) => number;
  /** What an affordable row is offered: as `market`, the City tier at 0 after the end. */
  afford: (q: number) => number;
  /** The City's test: as `afford`, every required (federal) pool taken as full. */
  commit: (q: number) => number;
  /** The size rule's limit this month, from the month's own money frame (`federalLimits`). */
  limit: ReadonlyMap<number, number>;
}

function servingOf(ctx: StepCtx): Serving {
  const { fm, rowOf, avail } = servingMoney(ctx);
  const P = fm.fin.pools.length;
  const withheld = new Float64Array(P);
  const isCity = Uint8Array.from(fm.fin.pools, (p) => (isCityTier(p.kind) ? 1 : 0));
  const required = fm.index.poolRule;
  const s: Serving = {
    fm,
    rowOf,
    withheld,
    isCity,
    ended: false,
    market: (q) => avail(q) - withheld[q],
    afford: (q) => (s.ended && isCity[q] === 1 ? 0 : avail(q) - withheld[q]),
    commit: (q) => (required[q] === POOL_REQUIRED ? Infinity : s.afford(q)),
    limit: federalLimits(fm, ctx.frame.finance!, ctx.firstDay)
  };
  return s;
}

/** `decideAffordable`'s outcomes. */
const NONE = 0;
const AWARDED = 1;
const WITHHELD = 2;
const ENDED = 3;
const LEFT = 4;
type Outcome = typeof NONE | typeof AWARDED | typeof WITHHELD | typeof ENDED | typeof LEFT;

/** True when line row `i`'s lot is free; otherwise its lot's rows leave the line (rule 8). */
function guard(ctx: StepCtx, line: FundLine, i: number): boolean {
  const li = lotRow(ctx.world.lots, line.lot[i]);
  if (li >= 0 && ctx.world.lots.state[li] !== LOT_FREE) {
    leaveLine(line, line.lot[i]);
    return false;
  }
  return true;
}

/**
 * Whether an affordable application could be awarded whatever the pools held: `everAwardable`
 * (not capped by the City ceiling, its federal programme offered) and not over the size rule this
 * month (sec-design-p4). One that is not is passed over: no commitment, no end. Monotone in `units`.
 */
function payable(s: Serving, bundle: readonly number[], proto: Prototype, units: number): boolean {
  const f = s.fm.index;
  return (
    everAwardable(bundle, 'affordable', proto, units, f) &&
    !overSize(f, bundle, proto, units, s.limit)
  );
}

/** Waiting affordable line row `i` read in its place (sec-design-city-last, `serveLine`). */
function decideAffordable(
  ctx: StepCtx,
  s: Serving,
  line: FundLine,
  i: number,
  bundle: readonly number[],
  proto: Prototype
): Outcome {
  const f = s.fm.index;
  const units = line.units[i];
  if (!payable(s, bundle, proto, units)) return NONE;
  if (s.ended) {
    if (!awardPasses(bundle, 'affordable', proto, units, s.afford, f)) return NONE;
    return serveRow(ctx, s.fm, line, i, bundle, proto, s.afford, s.rowOf) ? AWARDED : LEFT;
  }
  const c = awardSet(bundle, 'affordable', proto, units, s.commit, f);
  if (c === null) {
    if (!guard(ctx, line, i)) return LEFT;
    s.ended = true;
    return ENDED;
  }
  if (awardPasses(bundle, 'affordable', proto, units, s.afford, f))
    return serveRow(ctx, s.fm, line, i, bundle, proto, s.afford, s.rowOf) ? AWARDED : LEFT;
  let city = false;
  for (const [q, d] of c.asks) if (s.isCity[q] === 1 && d > 0) city = true;
  if (!city) return NONE;
  if (!guard(ctx, line, i)) return LEFT;
  for (const [q, d] of c.asks) if (s.isCity[q] === 1) s.withheld[q] += d;
  return WITHHELD;
}

/** `serveLine`'s scan, with money returned during it held (`holdingReturns`). */
function scanLine(ctx: StepCtx, opts: ServeOpts): void {
  const { line } = fundOf(ctx.world);
  const s = servingOf(ctx);
  const { fm } = s;
  if (opts.grouped === false) {
    const n = line.n;
    for (let i = 0; i < n; i++) {
      if (line.gone[i] === 1) continue;
      const bundle = offeredBundle(fm, line, i);
      const proto = linePrototype(ctx.timeline, line, i);
      if (kindOf(line, i) === 'affordable') {
        decideAffordable(ctx, s, line, i, bundle, proto);
        continue;
      }
      if (!awardPasses(bundle, 'market', proto, line.units[i], s.market, fm.index)) continue;
      serveRow(ctx, fm, line, i, bundle, proto, s.market, s.rowOf);
    }
    return;
  }

  const idx = lineIndex(line);
  /** Each group's H for the money and the City's end as they stand. */
  const hs = new Map<Group, number>();
  const hOf = (g: Group): number => {
    let h = hs.get(g);
    if (h === undefined) {
      const bundle = fm.bundleIds(g.bundle);
      if (bundle === null) throw notOffered(g.bundle);
      // Every member of a group shares one price tag (an affordable row's tag is its cost
      // multiple), so the first member prices the group.
      const r = g.rep;
      const choice = ctx.timeline.frameAt(r.viewMonth).view.pre.choice;
      const proto = sizedPrototype(choice, r.btype, r.stories, r.units, r.cstep);
      const f = fm.index;
      if (g.kind !== KIND_AFFORDABLE)
        h = threshold(g, (u) => awardPasses(bundle, 'market', proto, u, s.market, f));
      else if (!s.ended) h = threshold(g, (u) => payable(s, bundle, proto, u));
      else
        h = threshold(
          g,
          (u) =>
            payable(s, bundle, proto, u) && awardPasses(bundle, 'affordable', proto, u, s.afford, f)
        );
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
    if (best.kind === KIND_AFFORDABLE) {
      const o = decideAffordable(ctx, s, line, i, bundle, proto);
      // An award, a withholding or the end moves what some group is offered.
      if (o === AWARDED || o === WITHHELD || o === ENDED) hs.clear();
      continue;
    }
    if (!awardPasses(bundle, 'market', proto, line.units[i], s.market, fm.index)) continue;
    if (serveRow(ctx, fm, line, i, bundle, proto, s.market, s.rowOf)) hs.clear();
  }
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
  if (!guard(ctx, line, i)) return false;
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
    const grant = award.granted?.[n] ?? projectDollars(it.granted, units);
    if (grant > 0 || it.lent > 0 || it.guaranteed > 0) programmes.push(fm.fin.programmes[g].id);
    granted += grant;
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
