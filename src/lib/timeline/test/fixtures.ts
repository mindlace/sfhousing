// Test support: hand-built score statics and series chunks (test values, not data). Browser-safe.
import type {
  MonthRow,
  MoneyRow,
  ScoreStatics,
  SeriesChunk,
  TimelineView
} from '$lib/sim/world/score/types';
import { dayFromUtc } from '$lib/fzp/time';
import type { PoolKind } from '$lib/timelapse/types';

/** Score statics with `lastIndex + 1` months (default 23); with `finance`, empty limits and debts. */
export function statics(opts: { finance?: boolean; lastIndex?: number } = {}): ScoreStatics {
  const lastIndex = opts.lastIndex ?? 23;
  return {
    asOf: 0,
    months: Array.from({ length: lastIndex + 1 }, (_, i) => i * 30),
    lastIndex,
    baseline: {
      units: 1000,
      since: 0,
      provenance: { tier: 0, label: 'test', sources: [], method: 'test' }
    },
    tierBaseline: null,
    phasing: {
      masters: 0,
      enrichedMasters: 0,
      phasesScheduled: 0,
      phasesEstimated: 0,
      unenriched: []
    },
    references: [],
    compare: 'plan',
    limits: opts.finance ? [] : null,
    debts: opts.finance ? [] : null
  };
}

function row(v: number): MonthRow {
  return {
    completedNet: v,
    completedNetPipeline: v / 2,
    completedNetNew: v / 2,
    entitledNew: v + 1,
    inProgress: {
      preApplication: 1,
      filed: 1,
      entitled: 2,
      permitFiled: 1,
      permitIssued: 1,
      construction: 3
    },
    exitedUnits: 1
  };
}

const KINDS: PoolKind[] = ['goBond', 'generalRevenue', 'state', 'bank'];

/** A pool row for `id` at calendar month `k` (values grow with the month). */
export function poolRow(id: string, k: number, base = 0): MoneyRow['pools'][number] {
  const v = base + 10 * (k + 1);
  return {
    id,
    label: `Pool ${id}`,
    kind: KINDS[id.length % KINDS.length],
    received: v,
    committed: v,
    out: v / 2,
    spent: v / 2,
    repaid: 0,
    lost: 0,
    lostCredit: 0,
    lapsed: 0,
    round: false,
    applications: 0,
    awards: 0
  };
}

/**
 * Months `from` to `from + n - 1`. `base` shifts every value; with `pools`, the plan world's money with
 * one row per pool (funded homes above displaced ones, so per added home is a number); with
 * `cars`, the plan world's cars.
 */
export function chunk(
  from: number,
  n: number,
  opts: { pools?: string[]; base?: number; cars?: boolean } = {}
): SeriesChunk {
  const base = opts.base ?? 0;
  const ks = Array.from({ length: n }, (_, i) => from + i);
  const pools = opts.pools;
  return {
    from,
    rows: ks.map((k) => row(base + 3 * k + 1)),
    planEffect: ks.map((k) => ({ entitledNew: base + k, completedNetNew: base + k })),
    money: pools
      ? ks.map((k) => ({
          pools: pools.map((id) => poolRow(id, k, base)),
          fundedHomes: 2 * (k + 1),
          displacedHomes: 0,
          displacedHomesCompleted: k > 2 ? 1 : 0,
          publicSpent: base + 100 * (k + 1),
          waiting: 0,
          pipeline: 0
        }))
      : null,
    tiers: null,
    // With `cars`: 1,000 households, 1,200 cars less one a month, two zones (the second empty).
    cars: opts.cars
      ? ks.map((k) => ({
          households: 1000,
          cars: 1200 - k,
          carless: 300,
          spacesPerHome: null,
          zones: new Float32Array([(1200 - k) / 1000, Number.NaN])
        }))
      : null
  };
}

/** The view trimmed to months 0 to `n` (`filledThrough` n): a forecast still filling. */
export function cut(view: TimelineView, n: number): TimelineView {
  const k = n + 1;
  return {
    ...view,
    filledThrough: n,
    rows: view.rows.slice(0, k),
    planEffect: view.planEffect.slice(0, k),
    targets: view.targets.slice(0, k),
    tierTargets: view.tierTargets?.slice(0, k) ?? null,
    tiers: view.tiers?.slice(0, k) ?? null,
    cars: view.cars && {
      households: view.cars.households.slice(0, k),
      cars: view.cars.cars.slice(0, k),
      carless: view.cars.carless.slice(0, k),
      perHousehold: view.cars.perHousehold.slice(0, k),
      spacesPerHome: view.cars.spacesPerHome.slice(0, k),
      zones: view.cars.zones.slice(0, k)
    }
  };
}

/**
 * The view with its months on calendar month starts (Nov 2026 on). `statics()` spaces months 30
 * days apart, so a goal deadline placed at `months[k]` would land a calendar month early.
 */
export function calendarMonths(view: TimelineView): TimelineView {
  return { ...view, months: view.months.map((_, i) => dayFromUtc(2026, 11 + i, 1)) };
}
