import { projectDollars } from '$lib/sim/finance';
import { isCityTier } from '$lib/sim/finance/instruments';
import type { Day } from '$lib/timelapse/time';
import { STAGE_ORDER, type AffordableModel, type Dollars } from '$lib/timelapse/types';
import type { FinanceFrame } from '../policy/frame';
import {
  BACKING_CITY,
  FIN_COMMITTED,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_PHASE,
  ORIGIN_SIM,
  type StepCtx,
  type World
} from '../types';
import {
  availableOf,
  bookPart,
  cityPot,
  commitCity,
  payCity,
  releaseCity,
  type Part
} from './pools';
import { closingOf, heldOf, offeredOf, priceRow } from './price';

/** Entries of a row's `entered` columns: one per stage of `STAGE_ORDER`. */
const STAGES = STAGE_ORDER.length;

/** The frame's affordable model, or null with no `finance` or no `calibration.affordable`. */
function modelOf(ctx: StepCtx): AffordableModel | null {
  if (!ctx.frame.finance) return null;
  return ctx.frame.calibration.affordable ?? null;
}

/**
 * The day `row` started: the earliest of its `entered` days that is not `NO_DAY` (a simulated row's
 * first stage entry, a phase's filing day), `NO_DAY` when none. A phase's `filed` is the dataset
 * date and is not read.
 *
 * Tier 4, the model's own (city-money spec, "Predevelopment loans").
 */
function startDayOf(world: World, row: number): Day {
  const entered = world.projects.entered;
  let start: Day = NO_DAY;
  for (let s = row * STAGES; s < (row + 1) * STAGES; s++) {
    const day = entered[s];
    if (day !== NO_DAY && (start === NO_DAY || day < start)) start = day;
  }
  return start;
}

/**
 * The rows this month's predevelopment loans go to, in row order: `BACKING_CITY`, of origin
 * `ORIGIN_SIM` (a site call's row) or `ORIGIN_PHASE` (a phase's filing), whose start day is in the
 * month. A sponsor's own row is left out by its backing; a recorded row and a multi-phase site's
 * own row by their origin.
 *
 * Tier 4, the model's own (city-money spec, E4 and "Predevelopment loans").
 */
function loanRows(ctx: StepCtx): number[] {
  const p = ctx.world.projects;
  const out: number[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] !== BACKING_CITY) continue;
    if (p.origin[row] !== ORIGIN_SIM && p.origin[row] !== ORIGIN_PHASE) continue;
    const start = startDayOf(ctx.world, row);
    if (start >= ctx.firstDay && start <= ctx.lastDay) out.push(row);
  }
  return out;
}

/**
 * System: the City's predevelopment loans. Each row of `loanRows` is paid `predevelopmentPerHome`
 * times its homes from the City tier (`payCity`), a grant spent on its start day. A row the pot
 * cannot pay gets none and is not delayed. The money counts toward the City's part of the project:
 * the gap committed later is less by it. Nothing with no affordable model or no finance.
 *
 * Tier 4, the model's own (city-money spec, "Predevelopment loans"). The dollars per home are the
 * affordable model's `predevelopmentPerHome` (C1), with their own tier and source.
 */
export function lendPredevelopment(ctx: StepCtx): void {
  const model = modelOf(ctx);
  if (!model) return;
  const p = ctx.world.projects;
  for (const row of loanRows(ctx)) {
    const dollars = projectDollars(model.predevelopmentPerHome.dollars, p.units[row]);
    // A row the pot cannot pay gets none: `payCity` pays nothing and returns false.
    payCity(ctx, row, startDayOf(ctx.world, row), dollars);
  }
}

/** Whether frame pool `q` is a balance pool outside the City tier (a bank pool). */
function outsideCity(fin: FinanceFrame, q: number): boolean {
  return fin.round?.[q] !== 1 && !isCityTier(fin.pools[q].kind);
}

/** The frame pool index of programme `g`'s pool. */
function poolOf(fin: FinanceFrame, g: number): number {
  const id = fin.programmes[g].pool;
  return fin.pools.findIndex((d) => d.id === id);
}

/** What `bookPart` holds of a part: its grant, its loan, or its guarantee's reserve. */
function holdOf(fin: FinanceFrame, part: Part): Dollars {
  const kind = fin.programmes[part.programme].instrument.kind;
  return kind === 'grant' ? part.granted : kind === 'loan' ? part.lent : part.reserve;
}

/**
 * The rows `commitGaps` visits: `BACKING_CITY`, `FIN_SEEKING` and ready, in order of `ready`, then
 * row.
 *
 * Tier 2, an inference (design M3): earliest ready first, and a row the City cannot yet cover does
 * not stop those behind it. The weakest rule in the model, listed in the docs as a limit.
 */
function seekingRows(ctx: StepCtx): number[] {
  const p = ctx.world.projects;
  const out: number[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] === BACKING_CITY && p.fin[row] === FIN_SEEKING && p.ready[row] !== NO_DAY) {
      out.push(row);
    }
  }
  return out.sort((a, b) => p.ready[a] - p.ready[b] || a - b);
}

/**
 * The bundle a commitment prices `row` over: the closing programmes, those it holds and every
 * affordable programme on offer from a balance pool, in the frame's programme order.
 */
function commitBundle(ctx: StepCtx, fin: FinanceFrame, row: number): number[] {
  const set = new Set([...closingOf(fin), ...heldOf(ctx, row)]);
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round?.[q] !== 1) for (const g of offeredOf(fin, q)) set.add(g);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * `row` priced over its commit bundle with the pools outside the City tier fitted: walking the
 * parts in the bundle's order, each such pool's total of what `bookPart` would hold is kept, and
 * the first programme whose pool's total passes `availableOf` is taken out and the row priced
 * again, until no total passes. So of one pool's programmes the later leaves first, and `bookPart`
 * never throws at a commitment.
 */
function fittedPrice(ctx: StepCtx, fin: FinanceFrame, row: number) {
  const set = commitBundle(ctx, fin, row);
  for (;;) {
    const price = priceRow(ctx, row, set);
    const total = new Map<number, Dollars>();
    let over = -1;
    for (const part of price.parts) {
      const q = poolOf(fin, part.programme);
      if (!outsideCity(fin, q)) continue;
      const held = (total.get(q) ?? 0) + holdOf(fin, part);
      total.set(q, held);
      if (held > availableOf(ctx, q)) {
        over = part.programme;
        break;
      }
    }
    if (over < 0) return price;
    set.splice(set.indexOf(over), 1);
  }
}

/**
 * System: the City's gap commitments, on the month's last day. Each row of `seekingRows` is priced
 * over its commit bundle (`fittedPrice`); its gap is the City tier's granted part of that price
 * (the City's ceiling per home is in the price) less the City dollars already paid to the row,
 * never below 0. A row is committed when the bundle covers its whole cost and `cityPot` holds its
 * gap: `commitCity` holds the gap (a gap of 0 with no dollars), `bookPart` books each part of the
 * other balance pools, the row is `FIN_COMMITTED` with `committedOn` that day, and `'committed'`
 * carries the City's dollars. Any other row is passed over and visited again next month; the pot
 * is read again after each commitment. A row the ceiling leaves short waits for a State award.
 * Nothing with no affordable model or no finance.
 *
 * The order is tier 2, an inference (design M3), and a limit (`seekingRows`). The rest is tier 4,
 * the model's own (city-money spec, E4 and "Commitments").
 */
export function commitGaps(ctx: StepCtx): void {
  if (!modelOf(ctx)) return;
  const fin = ctx.frame.finance!;
  const p = ctx.world.projects;
  const day = ctx.lastDay;
  for (const row of seekingRows(ctx)) {
    const price = fittedPrice(ctx, fin, row);
    let city = 0;
    const outside: Part[] = [];
    for (const part of price.parts) {
      const q = poolOf(fin, part.programme);
      if (outsideCity(fin, q)) outside.push(part);
      else if (fin.round?.[q] !== 1) city += part.granted;
    }
    const gap = Math.max(0, city - p.paid[row]);
    if (!price.covered || cityPot(ctx) < gap) continue;
    commitCity(ctx, row, day, gap);
    for (const part of outside) bookPart(ctx, row, day, part);
    p.fin[row] = FIN_COMMITTED;
    p.committedOn[row] = day;
    ctx.out.event({ kind: 'committed', row, day, dollars: gap });
  }
}

/**
 * System: settling a gap at the award. Each row, in row order, with `BACKING_CITY` and `awarded`
 * in the month is priced over the sorted union of what it holds and what the City tier's balance
 * pools offer; the City tier's granted parts are what the City still owes, `city`. The row keeps
 * `city` less what it was paid, never below 0, and what it holds above that goes back to the pools
 * (`releaseCity`, on the award's day). A row whose price rose keeps its commitment; one whose City
 * part fell below what was paid is released down to 0, no further. Nothing with no affordable
 * model or no finance.
 *
 * Tier 4, the model's own (city-money spec, "Settling a gap at the award": the record's
 * preliminary gap commitment, then the final gap loan).
 */
export function settleGaps(ctx: StepCtx): void {
  if (!modelOf(ctx)) return;
  const fin = ctx.frame.finance!;
  const p = ctx.world.projects;
  const cityPools: number[] = [];
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round?.[q] !== 1 && isCityTier(fin.pools[q].kind)) cityPools.push(q);
  }
  for (let row = 0; row < p.n; row++) {
    if (p.backing[row] !== BACKING_CITY) continue;
    if (p.awarded[row] < ctx.firstDay || p.awarded[row] > ctx.lastDay) continue;
    const set = new Set(heldOf(ctx, row));
    for (const q of cityPools) for (const g of offeredOf(fin, q)) set.add(g);
    let city = 0;
    for (const part of priceRow(
      ctx,
      row,
      [...set].sort((a, b) => a - b)
    ).parts) {
      if (cityPools.includes(poolOf(fin, part.programme))) city += part.granted;
    }
    const keep = Math.max(0, city - p.paid[row]);
    if (keep < p.held[row]) releaseCity(ctx, row, p.awarded[row], p.held[row] - keep);
  }
}

export function holdSiteCall(ctx: StepCtx): void {
  void ctx;
  throw new Error('not implemented: holdSiteCall');
}
