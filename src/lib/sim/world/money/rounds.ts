import type { Dollars } from '$lib/timelapse/types';
import type { FinanceFrame, FrameRound } from '../policy/frame';
import { wins } from '../rules/rounds';
import {
  BACKING_CITY,
  BACKING_OWN,
  FIN_AWARDED,
  FIN_NONE,
  NO_DAY,
  ORIGIN_PIPELINE,
  type StepCtx
} from '../types';
import { moneyOf, type Part } from './pools';
import { closingOf, heldOf, offeredOf, priceRow } from './price';

/** Whether `row` holds a booking of, or (recorded) was awarded, a pool whose programmePool is `pool`. */
function awardedBy(ctx: StepCtx, fin: FinanceFrame, row: number, pool: number): boolean {
  const lead = fin.programmePool!;
  const isOf = (id: string): boolean => {
    // A pool the frame lacks is passed over.
    const q = fin.pools.findIndex((d) => d.id === id);
    return q >= 0 && lead[q] === pool;
  };
  const money = moneyOf(ctx.world);
  for (let k = 0; k < money.mN; k++) {
    if (money.mRow[k] === row && isOf(money.mPool[k])) return true;
  }
  const p = ctx.world.projects;
  if (p.origin[row] !== ORIGIN_PIPELINE) return false;
  const rec = ctx.statics.projects[p.src[row]]?.affordable;
  return rec ? rec.awarded.some(isOf) : false;
}

/** Whether `row` may apply to `r` (fin, backing, lead, commitment, awardedBy). */
function applies(ctx: StepCtx, fin: FinanceFrame, row: number, r: FrameRound): boolean {
  const p = ctx.world.projects;
  const f = p.fin[row];
  if (f === FIN_NONE || f >= FIN_AWARDED) return false;
  const by = r.day - r.leadDays;
  const ready = p.ready[row];
  if (ready === NO_DAY || ready > by) return false;
  const backing = p.backing[row];
  if (backing === BACKING_CITY) {
    const committed = p.committedOn[row];
    if (r.closes ? committed === NO_DAY || committed > by : committed !== NO_DAY) return false;
  } else if (backing === BACKING_OWN) {
    if (!r.closes) return false;
  } else return false;
  return !awardedBy(ctx, fin, row, r.pool);
}

/** The sorted set an application of `row` to `r` is priced over. */
function applicationSet(ctx: StepCtx, fin: FinanceFrame, row: number, r: FrameRound): number[] {
  const set = new Set([...closingOf(fin), ...heldOf(ctx, row), ...offeredOf(fin, r.pays)]);
  for (const rider of r.riders) for (const g of offeredOf(fin, rider.pool)) set.add(g);
  return [...set].sort((a, b) => a - b);
}

/** The paying pool's dollars of `parts`: grant, loan or reserve by instrument. */
function askOf(fin: FinanceFrame, parts: Part[], paying: readonly number[]): Dollars {
  let ask = 0;
  for (const part of parts) {
    if (!paying.includes(part.programme)) continue;
    const kind = fin.programmes[part.programme].instrument.kind;
    ask += kind === 'grant' ? part.granted : kind === 'loan' ? part.lent : part.reserve;
  }
  return ask;
}

/**
 * Holds the frame's rounds of this month whose programme has `closes` equal to `closes`: each
 * entry in order, its rows that apply taken by ready, then row, each priced, its ask held against
 * the cap and drawn, with a 'round' event. A round's rows are collected before any draw.
 */
export function holdRounds(ctx: StepCtx, closes: boolean): void {
  const fin = ctx.frame.finance;
  if (!fin || !fin.rounds || fin.rounds.length === 0) return;
  if (!fin.programmePool) {
    throw new Error('holdRounds: the frame has rounds and no programmePool');
  }
  const p = ctx.world.projects;
  for (const r of fin.rounds) {
    if (r.closes !== closes) continue;
    const rows: number[] = [];
    for (let row = 0; row < p.n; row++) if (applies(ctx, fin, row, r)) rows.push(row);
    rows.sort((a, b) => p.ready[a] - p.ready[b] || a - b);
    const paying = offeredOf(fin, r.pays);
    const pool = fin.pools[r.pool].id;
    for (const row of rows) {
      const ask = askOf(fin, priceRow(ctx, row, applicationSet(ctx, fin, row, r)).parts, paying);
      if (ask === 0) continue;
      if (r.cap !== null) {
        // The cap is held against the part priced with no rider: what the row is booked when
        // every rider loses.
        const capped =
          r.riders.length > 0
            ? askOf(
                fin,
                priceRow(ctx, row, applicationSet(ctx, fin, row, { ...r, riders: [] })).parts,
                paying
              )
            : ask;
        if (capped > r.cap) continue;
      }
      const won = wins(p.stream[row], pool, r.day, r.odds);
      ctx.out.event({ kind: 'round', row, day: r.day, pool, won });
    }
  }
}
