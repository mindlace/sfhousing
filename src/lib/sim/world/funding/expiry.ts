// The expiry of a waiting application (money-limited spec, sec-design-p4): a row's clock runs from
// the model month it applied in and its day, and a re-make keeps both. A row still waiting at the
// end of the month it reaches WAIT_EXPIRY_MONTHS model months of waiting, after that month's
// arrivals and awards, expires and applies again at once: the same lot, kind, building and size
// join the line on the next month's first day, behind every earlier row, with a fresh clock. Its
// spell does not restart and no draw is taken, so its lot's plan does not change. No money is
// committed while a row waits, so no ledger identity changes.
import { WAIT_EXPIRY_MONTHS } from '$lib/sim/finance/instruments';
import type { Day } from '$lib/timelapse/time';
import { lotRow } from '../columns';
import { monthFirstDay } from '../months';
import { LOT_FREE, type StepCtx } from '../types';
import { joinLine, type Application } from './apply';
import { fundOf } from './columns';

/**
 * The model month in which a row applied in month `month` (on any of its days) reaches
 * WAIT_EXPIRY_MONTHS model months of waiting, counted from the day applied: `month +
 * WAIT_EXPIRY_MONTHS`. It expires at that month's end. `_asOf` and `_applied` are kept for the
 * callers: the day within the month does not move the month.
 */
export function expiryMonth(_asOf: Day, month: number, _applied: Day): number {
  return month + WAIT_EXPIRY_MONTHS.value;
}

/**
 * System 7, first (after the month's arrivals, awards and ordinary starts): expires every waiting
 * row whose `expiryMonth` is at most `ctx.month`. A row whose lot is no longer free (rule 8's lazy
 * guard) just leaves. Any other is marked `gone`, counted in `line.expiries`, and applies again at
 * once: a row of the same lot, kind, bundle, building, size, level and key joins the line in month
 * `ctx.month + 1` on its first day, after every row now on it (in their line order). Its kind's
 * spell is left as it is and the lot is not planned again: a waiting kind has no clock, and the
 * kind is still waiting. The line is ordered by month applied (`joinLine` appends a month's rows
 * after every waiting row, and a re-make keeps the month), so the scan stops at the first waiting
 * row too young to expire.
 */
export function expireRows(ctx: StepCtx): void {
  const { world, statics, month } = ctx;
  const { line } = fundOf(world);
  const asOf = statics.asOf;
  const youngest = month - WAIT_EXPIRY_MONTHS.value;
  const again: Application[] = [];
  let changed = false;
  for (let i = 0; i < line.n; i++) {
    if (line.gone[i] === 1) continue;
    if (line.month[i] > youngest) break;
    if (expiryMonth(asOf, line.month[i], line.applied[i]) > month) continue;
    changed = true;
    line.gone[i] = 1;
    const lot = line.lot[i];
    const li = lotRow(world.lots, lot);
    if (li >= 0 && world.lots.state[li] !== LOT_FREE) continue;
    line.expiries++;
    again.push({
      lot,
      kind: line.kind[i],
      applied: 0,
      keyDay: line.keyDay[i],
      key: line.key[i],
      bundle: line.bundle[i],
      f: line.f[i],
      btype: line.btype[i],
      cstep: line.cstep[i],
      price: line.price[i],
      units: line.units[i],
      stories: line.stories[i],
      level: line.level[i],
      viewMonth: line.viewMonth[i]
    });
  }
  if (!changed) return;
  // After the writes: the line's indices (`line-index.ts`) are rebuilt from the rows.
  line.version++;
  if (again.length === 0) return;
  // The fresh clock: the next month's first day. The rows keep their keys, so `joinLine`, which
  // sorts a batch by key, keeps their line order (they applied in one month, in key order).
  const next = month + 1;
  const first = monthFirstDay(asOf, next);
  joinLine(
    line,
    next,
    again.map((a) => ({ ...a, applied: first }))
  );
}
