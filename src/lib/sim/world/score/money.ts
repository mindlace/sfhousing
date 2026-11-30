// The plan world's money by calendar month (world-score rule 9): its ledger filed as `poolSeries`
// files it, and the funded homes its series counted (rule 2).
import { addMonths, firstOfMonth } from '$lib/sim/world/dates';
import { poolSeries } from '$lib/sim/world/score/finance';
import { monthsOf } from '$lib/sim/world/score/targets';
import { NO_DAY } from '../types';
import type { Extras } from './series';
import type { MoneyFeed, MoneyRow } from './types';

/**
 * The plan world's money rows for final months `from..through`. The pools' series come from all of
 * its ledger (`feed.ledger`, since month 0) through the last day of month `through`; the
 * pools, programmes, slope and terms are `feed.finance`'s (the same ids and order in every frame)
 * with no off spans, which `poolSeries` does not read. Each pool's `closed` and `shut` are read
 * from the world's shut rows at the last day of the month: `closed` is the first shut row's
 * `shutFrom` once its spent day (`shutFrom - 1`) is within the month, `shut` holds while some such
 * row is not yet open again; a world without funding columns gives null and false. `publicSpent`
 * is `spent + lostCredit` over every pool, summed as `moneyOf` sums it. A pool is a round pool when
 * `feed.finance.round` marks it (absent: none is); its `applications` and `awards` are the series'
 * counts of its 'round' events by month, 0 for a pool with none. `waiting` and `pipeline` are the
 * series' homes waiting for money and in the City's pipeline at the month's end.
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
  // Each pool's shut rows, oldest first: none, the world has no line.
  const shuts = new Map<string, { from: number; to: number }[]>();
  const out: MoneyRow[] = [];
  for (let i = from; i <= through; i++) {
    let publicSpent = 0;
    for (const q of pools) publicSpent = publicSpent + q.spent[i] + q.lostCredit[i];
    const h = homes[i - from];
    const last = addMonths(firstOfMonth(asOf), i + 1) - 1;
    out.push({
      pools: pools.map((q, k) => {
        let closed: number | null = null;
        let shut = false;
        for (const s of shuts.get(q.id) ?? []) {
          if (s.from - 1 > last) continue;
          closed ??= s.from;
          if (s.to === NO_DAY || s.to > last) shut = true;
        }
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
          lapsed: q.lapsed[i],
          closed,
          shut,
          round: f.round?.[k] === 1,
          applications: counts ? counts.applications[i - from] : 0,
          awards: counts ? counts.awards[i - from] : 0
        };
      }),
      fundedHomes: h.funded,
      // Nothing sends 'displaced' under rounds: true until money-results removes the fields.
      displacedHomes: 0,
      displacedHomesCompleted: 0,
      publicSpent,
      waiting: waiting[i - from],
      pipeline: pipeline[i - from]
    });
  }
  return out;
}
