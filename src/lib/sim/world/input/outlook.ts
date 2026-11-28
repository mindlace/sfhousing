// K3: a world setting resolved against the dataset, and applied to a run's input as dated price
// steps and a dated residual. Pure; the applied input is memoised per base input.
import type { PrototypeId } from '$lib/sim/finance/prototypes';
import { LeverFormatError } from '$lib/sim/levers/types';
import {
  NEUTRAL_COST_PARTS,
  stepAt,
  type OutlookChange,
  type PriceStep
} from '$lib/sim/choice/types';
import { canonicalJson } from '$lib/sim-page/policy';
import type { WorldSetting } from '$lib/timeline/world-setting';
import type { Day } from '$lib/timelapse/time';
import type { Calibration, MarketStep } from '$lib/timelapse/types';
import { monthFirstDay, monthOfDay } from '../months';
import { marketLevel, residualPath } from './market';
import type { SimInput } from './types';

export interface ResolvedOutlook {
  id: string;
  /** The dataset date, then each distinct change day. */
  days: Day[];
  /** Each part's multiple in force on `days[i]`, in parts order. */
  cost: number[][];
  value: number[];
  /** The stated multiple of today's residual in force on `days[i]`, or null for the fitted fade. */
  residual: (number | null)[];
}

/** The id of the resolution of a calibration with no outlooks. */
export const NO_OUTLOOK_ID = 'none';

const MAX_CHANGES = 24;
const MAX_DAYS = 12;

type Change = Pick<OutlookChange, 'what' | 'from' | 'to'>;

function bad(path: string, message: string): never {
  throw new LeverFormatError(path, message);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The custom changes of a setting, checked against the parts and K2's bounds. */
function checkedChanges(raw: unknown, partIds: readonly string[], asOf: Day): Change[] {
  if (!Array.isArray(raw)) bad('world.changes', 'must be a list');
  if (raw.length > MAX_CHANGES) bad('world.changes', `at most ${MAX_CHANGES} changes`);
  const seen = new Set<string>();
  const days = new Set<number>();
  const out: Change[] = [];
  raw.forEach((c: unknown, i) => {
    const at = `world.changes[${i}]`;
    if (!isRecord(c)) return bad(at, 'must be an object');
    const { what, from, to } = c;
    if (
      typeof what !== 'string' ||
      !(what === 'value' || what === 'residual' || partIds.includes(what))
    ) {
      return bad(`${at}.what`, 'must be a cost part, value or residual');
    }
    if (typeof from !== 'number' || !Number.isInteger(from) || from <= asOf) {
      return bad(`${at}.from`, 'must be a model month first day after the dataset date');
    }
    if (monthFirstDay(asOf, monthOfDay(asOf, from)) !== from) {
      return bad(`${at}.from`, 'must be a model month first day');
    }
    const [lo, hi] = what === 'residual' ? [0, 2] : [0.25, 4];
    if (typeof to !== 'number' || !Number.isFinite(to) || to < lo || to > hi) {
      return bad(`${at}.to`, `must be from ${lo} to ${hi}`);
    }
    const key = `${what}@${from}`;
    if (seen.has(key)) return bad(at, `a second change of ${what} on one day`);
    seen.add(key);
    days.add(from);
    if (days.size > MAX_DAYS) return bad('world.changes', `at most ${MAX_DAYS} change days`);
    out.push({ what, from, to });
  });
  return out;
}

/** The id and the changes a setting stands for on this calibration. */
function changesOf(
  cal: Calibration,
  asOf: Day,
  world: WorldSetting | undefined
): { id: string; changes: Change[] } {
  const set = cal.outlooks;
  let id: string | undefined;
  if (world === undefined) {
    id = set?.default;
  } else {
    const w: unknown = world;
    if (!isRecord(w)) return bad('world', 'must be an object');
    if (w.kind === 'custom') {
      const partIds = (cal.choice?.parts ?? NEUTRAL_COST_PARTS).parts.map((p) => p.id);
      return { id: 'custom', changes: checkedChanges(w.changes, partIds, asOf) };
    }
    if (w.kind !== 'named') return bad('world.kind', 'must be named or custom');
    if (typeof w.outlook !== 'string') return bad('world.outlook', 'must be an outlook id');
    id = w.outlook;
  }
  if (id === undefined) return { id: NO_OUTLOOK_ID, changes: [] };
  const outlook = set?.outlooks.find((o) => o.id === id);
  if (outlook === undefined) {
    const have = set?.outlooks.map((o) => o.id).join(', ') || 'none';
    return bad('world.outlook', `no outlook ${id}; the dataset has ${have}`);
  }
  return { id, changes: outlook.changes };
}

/**
 * K3: the multiples a setting puts in force on the dataset date and each distinct change day.
 * Absent means the set's default, or no change without a set; a named id the set lacks, or a
 * custom setting outside K2's bounds, throws a `LeverFormatError` rooted at `world`. The latest
 * change of a `what` at or before a day is in force; before its first change a part and the value
 * are at 1 and the residual is null (the fitted fade).
 */
export function resolveOutlook(
  cal: Calibration,
  asOf: Day,
  world: WorldSetting | undefined
): ResolvedOutlook {
  const { id, changes } = changesOf(cal, asOf, world);
  const parts = (cal.choice?.parts ?? NEUTRAL_COST_PARTS).parts;
  const days = [asOf, ...[...new Set(changes.map((c) => c.from))].sort((a, b) => a - b)];
  const inForce = (what: string, day: Day): number | null => {
    let to: number | null = null;
    let from = -Infinity;
    for (const c of changes) {
      if (c.what === what && c.from <= day && c.from >= from) {
        to = c.to;
        from = c.from;
      }
    }
    return to;
  };
  return {
    id,
    days,
    cost: days.map((d) => parts.map((p) => inForce(p.id, d) ?? 1)),
    value: days.map((d) => inForce('value', d) ?? 1),
    residual: days.map((d) => inForce('residual', d))
  };
}

/**
 * `shipped` with each anchor's cost times sum(shares[id][k] * cost[k]) and value times `value`,
 * whole dollars; `aboveTopCostRatio` and `carrying` are the shipped ones.
 */
export function scaledPriceStep(
  shipped: PriceStep,
  shares: Record<PrototypeId, number[]>,
  cost: readonly number[],
  value: number
): PriceStep {
  const anchors = {} as PriceStep['anchors'];
  for (const id of Object.keys(shipped.anchors) as PrototypeId[]) {
    const a = shipped.anchors[id];
    let multiple = 0;
    shares[id].forEach((share, k) => {
      multiple += share * cost[k];
    });
    anchors[id] = {
      ...a,
      costPerHome: Math.round(a.costPerHome * multiple),
      valuePerHome: Math.round(a.valuePerHome * value)
    };
  }
  return {
    anchors,
    aboveTopCostRatio: shipped.aboveTopCostRatio,
    carrying: shipped.carrying
  };
}

/**
 * `fade` before the first non-null residual day; from it, `today * residual[i]` on `days[i]`, a
 * step equal to the one before it dropped.
 */
export function outlookMarketSteps(
  fade: readonly MarketStep[],
  today: number,
  days: readonly Day[],
  residual: readonly (number | null)[]
): MarketStep[] {
  const first = residual.findIndex((r) => r !== null);
  if (first < 0) return fade.map((s) => ({ ...s }));
  const out = fade.filter((s) => s.from < days[first]).map((s) => ({ ...s }));
  for (let i = first; i < days.length; i++) {
    const r = residual[i];
    if (r === null) continue;
    const logOdds = today * r;
    if (out.length > 0 && out[out.length - 1].logOdds === logOdds) continue;
    out.push({ from: days[i], logOdds });
  }
  return out;
}

const MEMO_SIZE = 4;
const memo = new WeakMap<SimInput, Map<string, SimInput>>();

function sameSteps(a: readonly MarketStep[], b: readonly MarketStep[]): boolean {
  return (
    a.length === b.length && a.every((s, i) => s.from === b[i].from && s.logOdds === b[i].logOdds)
  );
}

/**
 * K3: the input with the setting's price steps and residual path. `base` itself when no cost or
 * value multiple differs from 1 on any day and the market steps are the base's own. Otherwise a
 * new input sharing every other key, memoised by base and canonical resolution (four entries,
 * least recently used dropped).
 */
export function applyOutlook(base: SimInput, world: WorldSetting | undefined): SimInput {
  const r = resolveOutlook(base.calibration, base.asOf, world);
  const key = canonicalJson(r);
  const cache = memo.get(base);
  const hit = cache?.get(key);
  if (cache !== undefined && hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  const cal = base.calibration;
  const priced = r.cost.some((row) => row.some((x) => x !== 1)) || r.value.some((x) => x !== 1);
  const choice = cal.choice;
  let prices = choice?.prices;
  if (priced && choice !== undefined) {
    const kept = choice.prices.filter((p) => p.from <= base.asOf);
    prices = [
      ...kept,
      ...r.days.slice(1).map((day, j) => ({
        from: day,
        value: scaledPriceStep(
          stepAt(choice.prices, day).value,
          choice.parts.shares,
          r.cost[j + 1],
          r.value[j + 1]
        )
      }))
    ];
  }

  let market = base.market;
  const model = cal.market;
  if (model !== undefined) {
    const level = marketLevel(cal);
    const steps = outlookMarketSteps(
      residualPath(model, base.asOf, level),
      model.today[level],
      r.days,
      r.residual
    );
    if (!sameSteps(steps, base.market ?? [])) market = steps;
  }

  const unchanged = prices === choice?.prices && market === base.market;
  if (unchanged) return base;
  const applied: SimInput = {
    ...base,
    calibration: { ...cal, ...(choice && prices ? { choice: { ...choice, prices } } : {}) },
    ...(market !== undefined ? { market } : {})
  };
  const entries = cache ?? new Map<string, SimInput>();
  entries.set(key, applied);
  if (entries.size > MEMO_SIZE) entries.delete(entries.keys().next().value as string);
  memo.set(base, entries);
  return applied;
}
