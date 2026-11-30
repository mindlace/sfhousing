// The plan world's money by calendar month (world-score rule 9): its ledger filed as `poolSeries`
// files it, and the funded homes its series counted (rule 2).
import { addMonths, firstOfMonth } from '$lib/sim/world/dates';
import { poolSeries } from '$lib/sim/world/score/finance';
import { monthsOf } from '$lib/sim/world/score/targets';
import type { Extras } from './series';
import type { MoneyFeed, MoneyRow } from './types';

/**
 * The plan world's money rows for final months `from..through`. The pools' series come from all of
 * its ledger (`feed.ledger`, since month 0) through the last day of month `through`; the
 * pools, programmes, slope and terms are `feed.finance`'s (the same ids and order in every frame)
 * with no off spans, which `poolSeries` does not read. `publicSpent` is `spent + lostCredit` over
 * every pool, summed as `moneyOf` sums it. A pool is a round pool when `feed.finance.round` marks
 * it (absent: none is); its `applications` and `awards` are the series' counts of its 'round'
 * events by month, 0 for a pool with none. `waiting` and `pipeline` are the series' homes waiting
 * for money and in the City's pipeline at the month's end.
 */
export function moneyRowsOf(
  feed: MoneyFeed,
  extras: Extras,
  from: number,
  through: number
): MoneyRow[] {
  const homes = extras.homes(from, through);
  const waiting = extras.waiting(feed.world, from, through);
  const pipeline = extras.pipeline(from, through);
  const rounds = extras.rounds(from, through);
  const asOf = feed.statics.asOf;
  const horizon = addMonths(firstOfMonth(asOf), through + 1) - 1;
  const f = feed.finance;
  const pools = poolSeries(
    feed.ledger,
    { pools: f.pools, programmes: f.programmes, off: [], terms: f.terms },
    monthsOf(asOf, horizon),
    horizon
  );
  const out: MoneyRow[] = [];
  for (let i = from; i <= through; i++) {
    let publicSpent = 0;
    for (const q of pools) publicSpent = publicSpent + q.spent[i] + q.lostCredit[i];
    const h = homes[i - from];
    out.push({
      pools: pools.map((q, k) => {
        const counts = rounds[q.id];
        return {
          id: q.id,
          label: q.label,
          kind: q.kind,
          received: q.received[i],
          committed: q.committed[i],
          out: q.out[i],
          spent: q.spent[i],
          repaid: q.repaid[i],
          lost: q.lost[i],
          lostCredit: q.lostCredit[i],
          round: f.round?.[k] === 1,
          applications: counts ? counts.applications[i - from] : 0,
          awards: counts ? counts.awards[i - from] : 0
        };
      }),
      fundedHomes: h.funded,
      publicSpent,
      waiting: waiting[i - from],
      pipeline: pipeline[i - from]
    });
  }
  return out;
}
