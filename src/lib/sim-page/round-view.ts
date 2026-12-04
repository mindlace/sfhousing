/**
 * A State or federal programme's next round and its odds, for the Funding tab (money-page spec,
 * "The Funding tab"). The page builds its own money frames with the engine's money track
 * (`createMoneyTrack`), as `lifetimes` builds a pool's level (src/lib/timeline/pool-level.ts):
 * one track per document, calibration and round setting over months 1 to `WINDOW_MONTHS`, month
 * m's levers those in force on its first day. Built once for that triple, never as the playhead
 * moves. Pure: no Svelte, no DOM.
 */
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance/terms';
import { withoutMarket } from '$lib/sim/levers/finance';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import type { SimInput } from '$lib/sim/world/input/types';
import { monthFirstDay } from '$lib/sim/world/months';
import { inForceAt, moneyLeversOf } from '$lib/sim/world/policy/combine';
import { createMoneyTrack } from '$lib/sim/world/policy/money';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { Day } from '$lib/timelapse/time';
import type { Calibration } from '$lib/timelapse/types';

export interface RoundAt {
  day: Day;
  odds: number;
}

export interface RoundSchedule {
  /**
   * By the id of the pool that holds the rounds: each round held in the window, ascending by
   * day.
   */
  held: ReadonlyMap<string, readonly RoundAt[]>;
  /** By the id of a pool riding with another: each round it is listed in, with its own odds. */
  ridden: ReadonlyMap<string, readonly RoundAt[]>;
  /**
   * By the id of an added State pool: the id of the pool whose programme it is a source of, read
   * from the frames' programmePool (E6); a pool that is a source of none is absent.
   */
  programmeOf: ReadonlyMap<string, string>;
  /**
   * By the id of a pool in `programmeOf`: its label in the frames, the document's, so the Funding
   * tab can name a source the span it edits does not hold.
   */
  labels: ReadonlyMap<string, string>;
}

/**
 * The run's finance as buildSimInput makes it (src/lib/sim/world/input/build.ts), with
 * `roundSetting` the setting (default when undefined); null without market, baseline funding or
 * rounds.
 */
export function pageFinance(
  cal: Calibration,
  rounds: string | undefined
): NonNullable<SimInput['finance']> | null {
  const bf = cal.baselineFunding;
  const model = cal.rounds;
  if (!cal.market || !bf || model === undefined) return null;
  const money = withoutMarket(bf.pools, bf.programmes);
  return {
    // A pool's `lapse` and `holdYears` stay in the calibration: no engine reads them.
    pools: money.pools.map(({ lapse: _lapse, holdYears: _holdYears, ...p }) => structuredClone(p)),
    programmes: structuredClone(money.programmes),
    off: [],
    terms: resolveTerms(MARKET_TERMS),
    rounds: model,
    roundSetting: rounds ?? model.settings.default
  };
}

let last: {
  doc: SimPolicy4;
  cal: Calibration;
  rounds: string | undefined;
  schedule: RoundSchedule | null;
} | null = null;

function file(into: Map<string, RoundAt[]>, id: string, at: RoundAt): void {
  const list = into.get(id);
  if (list === undefined) into.set(id, [at]);
  else list.push(at);
}

/**
 * The rounds of `doc`'s money frames on `cal`'s dataset (its date, baseline pools and rounds
 * model) under setting `rounds`: each frame round filed under the pool that holds it, each rider
 * under its own pool with its own odds. Null with no rounds model. The last result is kept by
 * identity of doc and cal and the value of rounds.
 */
export function roundSchedule(
  doc: SimPolicy4,
  cal: Calibration,
  rounds: string | undefined
): RoundSchedule | null {
  if (last !== null && last.doc === doc && last.cal === cal && last.rounds === rounds)
    return last.schedule;
  const schedule = build(doc, cal, rounds);
  last = { doc, cal, rounds, schedule };
  return schedule;
}

function build(doc: SimPolicy4, cal: Calibration, rounds: string | undefined) {
  const finance = pageFinance(cal, rounds);
  if (finance === null) return null;
  const asOf = cal.asOf;
  const track = createMoneyTrack(doc, { asOf, finance });
  const baseline = new Set(finance.pools.map((p) => p.id));
  const held = new Map<string, RoundAt[]>();
  const ridden = new Map<string, RoundAt[]>();
  const programmeOf = new Map<string, string>();
  const labels = new Map<string, string>();
  for (let m = 1; m <= WINDOW_MONTHS; m++) {
    const got = track.month(m, moneyLeversOf(inForceAt(doc, monthFirstDay(asOf, m))));
    if (got === null) break;
    const { pools, rounds: frameRounds, programmePool } = got.frame;
    if (m === 1 && programmePool) {
      programmePool.forEach((to, q) => {
        if (to < 0 || baseline.has(pools[q].id)) return;
        programmeOf.set(pools[q].id, pools[to].id);
        labels.set(pools[q].id, pools[q].label);
      });
    }
    // A frame's rounds are ascending by day, and months follow each other: each list stays sorted.
    for (const r of frameRounds ?? []) {
      file(held, pools[r.pool].id, { day: r.day, odds: r.odds });
      for (const rider of r.riders)
        file(ridden, pools[rider.pool].id, { day: r.day, odds: rider.odds });
    }
  }
  return { held, ridden, programmeOf, labels };
}

/** The first round at or after `day` in an ascending list; null when none is left. */
function firstFrom(list: readonly RoundAt[] | undefined, day: Day): RoundAt | null {
  if (list === undefined) return null;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (list[mid].day < day) lo = mid + 1;
    else hi = mid;
  }
  return list[lo] ?? null;
}

/**
 * The first round on or after `day` of the pool (held, else ridden); null when none is left in
 * the window.
 */
export function nextRound(s: RoundSchedule, pool: string, day: Day): RoundAt | null {
  const held = s.held.get(pool);
  return firstFrom(held ?? s.ridden.get(pool), day);
}
