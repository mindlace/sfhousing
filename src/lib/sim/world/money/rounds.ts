import type { Day } from '$lib/timelapse/time';
import type { Dollars } from '$lib/timelapse/types';
import type { FinanceFrame, FrameRound } from '../policy/frame';
import { drawOn, P } from '../rules/rng';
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
import { bookRound, moneyOf, type Part } from './pools';
import { closingOf, heldOf, offeredOf, priceRow } from './price';

/**
 * Whether `row` holds a booking of, or (recorded) was awarded, a pool whose programmePool is
 * `pool`.
 *
 * Tier 4. The rule is the model's own (rounds-engine spec, E3): a row applies to a programme's
 * round once, whichever of its pools pays it.
 */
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

/**
 * Whether `row` may apply to `r` (fin, backing, lead, commitment, awardedBy).
 *
 * The commitment rule, a City-backed row applying to a bond and credit round only once committed
 * at least `leadDays` before the round's day, is tier 1: the State requires a project's subsidies
 * committed at application (bond regulations, §5105(h)); the lead's length is the frame's
 * `leadDays`. Every other rule here (the lead on readiness, a State round open from ready until
 * the bond and credit award, committed or not, a sponsor's own row on bond rounds only, no row at
 * or past `FIN_AWARDED`) is tier 4, the model's own (rounds-engine spec, E3).
 */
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
    if (r.closes && (committed === NO_DAY || committed > by)) return false;
  } else if (backing === BACKING_OWN) {
    if (!r.closes) return false;
  } else return false;
  return !awardedBy(ctx, fin, row, r.pool);
}

/**
 * The sorted set an application of `row` to `r` is priced over.
 *
 * Tier 4. The rule is the model's own (rounds-engine spec, E3 and "The ask").
 */
function applicationSet(ctx: StepCtx, fin: FinanceFrame, row: number, r: FrameRound): number[] {
  const set = new Set([...closingOf(fin), ...heldOf(ctx, row), ...offeredOf(fin, r.pays)]);
  for (const rider of r.riders) for (const g of offeredOf(fin, rider.pool)) set.add(g);
  return [...set].sort((a, b) => a - b);
}

/**
 * The paying pool's dollars of `parts`: grant, loan or reserve by instrument.
 *
 * Tier 4. The rule is the model's own (rounds-engine spec, "The ask").
 */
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
 * The day a bond and credit award of `row` on `day` closes: `day` plus one of the calibration's
 * `closingDays`, picked evenly by the draw P.CLOSING at index 0 on the row's stream.
 *
 * The draw's form is tier 4, the model's own (rounds-engine spec, "The outcome"); the days are the
 * calibration's `affordable.closingDays`.
 */
function closingDay(ctx: StepCtx, row: number, day: Day): Day {
  const days = ctx.frame.calibration.affordable?.closingDays?.days;
  if (!days || days.length === 0) {
    throw new Error('holdRounds: the calibration has no affordable.closingDays');
  }
  const pick = Math.floor(drawOn(ctx.world.projects.stream[row], P.CLOSING, 0) * days.length);
  return day + days[pick];
}

/**
 * Books a win of `row` in `r`, priced over `set` to `parts`: each rider the row is not awarded by
 * draws on its own; a loser's programmes leave the set (kept when closing or held) and the row is
 * priced again; then every part of the paying pool and of each winning rider is booked on the
 * round's day, in the order priced.
 *
 * Tier 4. The rider's own draw, the pricing-out of a loser and the booking on the round's day
 * are the model's own rules (rounds-engine spec, E3 and "The outcome"). Nothing is held against
 * the cap again: with a rider priced out, the paying pool's parts are at most the capped ask.
 */
function bookWin(
  ctx: StepCtx,
  fin: FinanceFrame,
  row: number,
  r: FrameRound,
  set: number[],
  parts: Part[]
): void {
  const stream = ctx.world.projects.stream[row];
  const booked = new Set(offeredOf(fin, r.pays));
  const kept = new Set([...closingOf(fin), ...heldOf(ctx, row)]);
  let left: Set<number> | null = null;
  for (const rider of r.riders) {
    // A rider the row already holds, or was recorded awarded, has no draw and no second booking.
    if (awardedBy(ctx, fin, row, rider.pool)) continue;
    const gs = offeredOf(fin, rider.pool);
    if (wins(stream, fin.pools[rider.pool].id, r.day, rider.odds)) {
      for (const g of gs) booked.add(g);
      continue;
    }
    left ??= new Set(set);
    for (const g of gs) if (!kept.has(g)) left.delete(g);
  }
  const priced = left
    ? priceRow(
        ctx,
        row,
        [...left].sort((a, b) => a - b)
      ).parts
    : parts;
  for (const part of priced) if (booked.has(part.programme)) bookRound(ctx, row, r.day, part);
}

/**
 * Holds the frame's rounds of this month whose programme has `closes` equal to `closes`: each
 * entry in order, its rows that apply taken by ready, then row, each priced, its ask held against
 * the cap and drawn, with a 'round' event. A round's rows are collected before any draw.
 *
 * No round has a budget, so one row's outcome never depends on another's: San Francisco's
 * applications are a few of a statewide round's hundred or more (rounds-engine spec, E3). The
 * order of rows, the ask of 0 and the cap rule are tier 4, the model's own (rounds-engine spec,
 * E3 and "The ask"); the cap's dollars are the frame's `cap`.
 *
 * The 'round' event follows the outcome's columns: a win books the row (`bookWin`) and a bond
 * and credit loss adds one to lost, which stops at 255, the most its column holds, before it. A
 * bond and credit win then sets awarded, funded, fin and closing and sends 'award'. A row's first bond and credit application, won or lost, sets
 * applied to the round's day; a later one leaves it. These are tier 4, the model's own rules
 * (rounds-engine spec, E3 and "The outcome").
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
      const set = applicationSet(ctx, fin, row, r);
      const parts = priceRow(ctx, row, set).parts;
      const ask = askOf(fin, parts, paying);
      if (ask === 0) continue;
      if (r.cap !== null) {
        // The cap is held against the part priced with no rider: what the row is booked when
        // every rider loses. Tier 4, the model's own rule (rounds-engine spec, "The ask").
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
      // A bond win's closing day is drawn before anything is booked, so a calibration with no
      // closingDays throws with the world unchanged by the win.
      const closing = won && closes ? closingDay(ctx, row, r.day) : NO_DAY;
      if (closes && p.applied[row] === NO_DAY) p.applied[row] = r.day;
      if (won) bookWin(ctx, fin, row, r, set, parts);
      else if (closes) p.lost[row] = Math.min(255, p.lost[row] + 1);
      // The 'round' event follows the outcome's columns: a win's bookings, a loss's count.
      ctx.out.event({ kind: 'round', row, day: r.day, pool, won });
      if (!closes || !won) continue;
      p.awarded[row] = r.day;
      p.funded[row] = 1;
      p.fin[row] = FIN_AWARDED;
      p.closing[row] = closing;
      ctx.out.event({ kind: 'award', row, day: r.day });
    }
  }
}
