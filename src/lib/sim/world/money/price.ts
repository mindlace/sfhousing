import type { ChoiceCtx } from '$lib/sim/choice/choose';
import {
  PROTOTYPES,
  fundBundle,
  projectDollars,
  prototypeFor,
  type BundleItem,
  type Prototype
} from '$lib/sim/finance';
import type { AffordableBuilding } from '../affordable';
import { priceStepOf, sizedPrototype } from '../sized-price';
import type { FinanceFrame } from '../policy/frame';
import { NO_BTYPE, type StepCtx, type World } from '../types';
import { moneyOf, type Part } from './pools';

/** The frame's programmes on offer from pool `pool` (frame index) that reach affordable homes. */
export function offeredOf(frame: FinanceFrame, pool: number): number[] {
  const id = frame.pools[pool].id;
  const out: number[] = [];
  for (let g = 0; g < frame.programmes.length; g++) {
    const prog = frame.programmes[g];
    if (frame.offered[g] === 1 && prog.reach === 'affordable' && prog.pool === id) out.push(g);
  }
  return out;
}

/** The closing programmes: those on offer from each pool of the frame's `closing`. */
export function closingOf(frame: FinanceFrame): number[] {
  const seen = new Set<number>();
  for (const q of frame.closing ?? []) for (const g of offeredOf(frame, q)) seen.add(g);
  return [...seen].sort((a, b) => a - b);
}

/** The frame programmes `row` holds a booking of. */
export function heldOf(ctx: StepCtx, row: number): number[] {
  const finance = ctx.frame.finance;
  if (!finance) return [];
  const money = moneyOf(ctx.world);
  const out: number[] = [];
  for (let k = 0; k < money.mN; k++) {
    if (money.mRow[k] !== row) continue;
    // A programme gone from the frame is left out; its booking still carries its own ids.
    const g = finance.programmes.findIndex((p) => p.id === money.mProg[k]);
    if (g >= 0 && !out.includes(g)) out.push(g);
  }
  return out.sort((a, b) => a - b);
}

/** A row priced over a set of programmes. */
export interface RowPrice {
  /** One part for each programme of the set, in the set's order. */
  parts: Part[];
  /** Whether the parts cover the row's whole cost. */
  covered: boolean;
}

/** The row's homes and stories as last proposed: its latest revision's, else its start's. */
function latestOf(world: World, row: number): { homes: number; stories: number } {
  const p = world.projects;
  const last = p.revLast[row];
  return last >= 0
    ? { homes: p.revUnits[last], stories: p.revStories[last] }
    : { homes: p.units[row], stories: p.stories[row] };
}

/**
 * A row with no option, binned by `prototypeFor` (B for unknown stories), at cost step `cstep`:
 * its cost multiple is its anchor's cost per home at the step's price step over the same at the
 * dataset's. At a ratio of 1 the shipped prototype as it is.
 *
 * Tier 4. The binning rule is today's (`prototypeFor`, `src/lib/sim/finance/prototypes.ts`); the
 * cost multiple is ruling money-core-4.
 */
function binnedPrototype(
  choice: ChoiceCtx,
  stories: number,
  homes: number,
  cstep: number
): Prototype {
  const proto = Number.isNaN(stories) ? PROTOTYPES[1] : prototypeFor(stories, homes);
  const now = choice.m.prices[priceStepOf(choice, cstep)].value.anchors[proto.id].costPerHome;
  const base = choice.m.prices[0].value.anchors[proto.id].costPerHome;
  const ratio = now / base;
  return ratio === 1 ? proto : { ...proto, costMultiple: ratio };
}

/** The month's finance frame, choice context and cost step; throws when the frame has no money. */
function monthOf(ctx: StepCtx, who: string) {
  const frame = ctx.frame;
  const finance = frame.finance;
  if (!finance) throw new Error(`${who}: the frame has no finance`);
  const choice = frame.view.pre.choice;
  return { finance, choice, cstep: frame.choiceStep ?? frame.view.pre.choiceStep };
}

/** `homes` homes of prototype `proto` priced over the frame programmes `set`. */
function priceAs(
  finance: FinanceFrame,
  proto: Prototype,
  homes: number,
  set: readonly number[],
  who: string
): RowPrice {
  const items: BundleItem[] = set.map((g) => {
    const prog = finance.programmes[g];
    const pool = finance.pools.find((q) => q.id === prog.pool);
    if (!pool) throw new Error(`${who}: programme ${prog.id} names no pool of the frame`);
    return { instrument: prog.instrument, poolKind: pool.kind };
  });
  const b = fundBundle(items, 'affordable', proto, finance.terms);
  const parts: Part[] = set.map((g, i) => ({
    programme: g,
    granted: projectDollars(b.items[i].granted, homes),
    lent: projectDollars(b.items[i].lent, homes),
    reserve: projectDollars(b.items[i].reserve, homes),
    guaranteed: projectDollars(b.items[i].guaranteed, homes)
  }));
  return { parts, covered: b.certain };
}

/**
 * An option of type code `btype` at `stories` and `homes`, priced this month over `set`: the one
 * path of a row with an option (`priceRow`) and of a building with no row yet (`priceBuilding`).
 */
function priceOption(
  ctx: StepCtx,
  btype: number,
  stories: number,
  homes: number,
  set: readonly number[],
  who: string
): RowPrice {
  const { finance, choice, cstep } = monthOf(ctx, who);
  return priceAs(finance, sizedPrototype(choice, btype, stories, homes, cstep), homes, set, who);
}

/** Prices `row` this month over the frame programmes `set`. */
export function priceRow(ctx: StepCtx, row: number, set: readonly number[]): RowPrice {
  const who = 'priceRow';
  const { homes, stories } = latestOf(ctx.world, row);
  const btype = ctx.world.projects.btype[row];
  if (btype !== NO_BTYPE) return priceOption(ctx, btype, stories, homes, set, who);
  const { finance, choice, cstep } = monthOf(ctx, who);
  return priceAs(finance, binnedPrototype(choice, stories, homes, cstep), homes, set, who);
}

/** Prices `building` on `lot` this month over `set`, as `priceRow` prices a row started with it. */
export function priceBuilding(
  ctx: StepCtx,
  lot: number,
  building: AffordableBuilding,
  set: readonly number[]
): RowPrice {
  const who = 'priceBuilding';
  // `startAffordable` gives the row the type of the lot's option `f` in its view's option table
  // (the month's view, the one `affordableBuilding` and `affordableUpTo` choose from), and the
  // building's homes and stories as its start's.
  const t = ctx.frame.view.pre.choice.t;
  const from = t.offset[lot];
  const f = building.f;
  if (!(Number.isInteger(f) && f >= 0 && from + f < t.offset[lot + 1])) {
    throw new RangeError(`${who}: lot ${lot} has no option ${f}`);
  }
  return priceOption(ctx, t.type[from + f], building.stories, building.units, set, who);
}
