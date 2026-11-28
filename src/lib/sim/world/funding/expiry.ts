// The expiry of a waiting application (money-limited spec, sec-design-p4): a row's clock runs from
// the model month it applied in and its day, a re-make keeps both, and at the first month start on
// or after WAIT_EXPIRY_MONTHS model months of waiting the row leaves the line. Its kind's spell
// restarts on the month's first day, as a policy lapse does, and its lot is planned again. No money
// is committed while a row waits, so no ledger identity changes.
import { WAIT_EXPIRY_MONTHS } from '$lib/sim/finance/instruments';
import type { Day } from '$lib/timelapse/time';
import { lotRow } from '../columns';
import { monthFirstDay } from '../months';
import { LOT_FREE, type StepCtx } from '../types';
import { spellsOf } from './apply';
import { KIND_AFFORDABLE, fundOf, setSpell } from './columns';
import { planAgain } from './policy';

/**
 * The model month at whose first day a row applied on `applied`, in month `month`, expires:
 * `month + WAIT_EXPIRY_MONTHS`, plus 1 when it applied after the month's first day.
 */
export function expiryMonth(asOf: Day, month: number, applied: Day): number {
  const wait = WAIT_EXPIRY_MONTHS.value;
  return month + wait + (applied > monthFirstDay(asOf, month) ? 1 : 0);
}

/**
 * System 2, first: expires every waiting row whose `expiryMonth` is at most `ctx.month`. A row
 * whose lot is no longer free (rule 8's lazy guard) just leaves; any other is marked `gone`, its
 * kind's spell restarts on the month's first day on the lot's attempt now, it is counted in
 * `line.expiries`, and its lot is planned again (`planAgain`). The line is ordered by month applied
 * (`joinLine` appends a month's rows after every waiting row, and a re-make keeps the month), so
 * the scan stops at the first waiting row too young to expire.
 */
export function expireRows(ctx: StepCtx): void {
  const { world, statics, month } = ctx;
  const { line } = fundOf(world);
  const asOf = statics.asOf;
  const youngest = month - WAIT_EXPIRY_MONTHS.value;
  const lots: number[] = [];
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
    const kind = line.kind[i] === KIND_AFFORDABLE ? 'affordable' : 'market';
    setSpell(line, lot, line.kind[i], spellsOf(ctx, lot)[kind].k, ctx.firstDay - 1);
    line.expiries++;
    if (!lots.includes(lot)) lots.push(lot);
  }
  if (!changed) return;
  // After the writes: the line's indices (`line-index.ts`) are rebuilt from the rows.
  line.version++;
  planAgain(ctx, lots);
}
