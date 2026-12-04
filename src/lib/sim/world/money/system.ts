import { STAGE_ORDER } from '$lib/timelapse/types';
import { waitsForMoney } from '../pipeline';
import { FIN_AWARDED, type MoneySystem, type StepCtx } from '../types';
import { commitGaps, holdSiteCall, lendPredevelopment, settleGaps } from './city';
import { startOwn } from './own';
import { arrive, initPools, moneyOnEvent } from './pools';
import { holdRounds } from './rounds';

const STAGES = STAGE_ORDER.length;
const PERMIT_ISSUED = STAGE_ORDER.indexOf('permitIssued');

/**
 * The money system (E2): `create` is `initPools`, `moneyIn` is `arrive`, `onProjectEvent` is
 * `moneyOnEvent`. `month` runs E2's order: sponsors' own projects, the City's site call,
 * predevelopment loans, the State housing rounds, the bond and credit rounds, the City's gaps
 * settled, the City's commitments, then releases. It keeps no state of its own: everything is in
 * the world's columns, so a cloned world needs no more than a new system.
 */
export function createMoneySystem(): MoneySystem {
  return {
    create: (world, statics, frame, out) => initPools(world, statics, frame, out),
    moneyIn: (ctx) => arrive(ctx),
    onProjectEvent: (ctx, e) => moneyOnEvent(ctx, e),
    month(ctx) {
      startOwn(ctx);
      holdSiteCall(ctx);
      lendPredevelopment(ctx);
      holdRounds(ctx, false);
      holdRounds(ctx, true);
      settleGaps(ctx);
      commitGaps(ctx);
      releaseAwarded(ctx);
    }
  };
}

/**
 * E2's release: each row with `fin` FIN_AWARDED waiting at permitIssued, in row order, is released
 * on the later of its closing day, the day its permit was issued and the month's first day, when
 * that day is in this month. `n` is read before the loop: a release follows the row's chain, which
 * may file phases and so append rows, but each appended row starts FIN_SEEKING and is not one this
 * visit would release.
 */
function releaseAwarded(ctx: StepCtx): void {
  const p = ctx.world.projects;
  const n = p.n;
  for (let row = 0; row < n; row++) {
    if (p.fin[row] !== FIN_AWARDED || !waitsForMoney(ctx.world, row)) continue;
    const day = Math.max(p.closing[row], p.entered[row * STAGES + PERMIT_ISSUED], ctx.firstDay);
    if (day <= ctx.lastDay) ctx.release(row, day);
  }
}
