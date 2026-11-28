// K3: a world setting resolved against the dataset, and applied to a run's input. Until the
// outlook unit lands, a setting that changes nothing resolves to the dataset date at 1 and applies
// as the input itself; one that changes something throws.
import { NEUTRAL_COST_PARTS, type OutlookChange } from '$lib/sim/choice/types';
import type { WorldSetting } from '$lib/timeline/world-setting';
import type { Day } from '$lib/timelapse/time';
import type { Calibration } from '$lib/timelapse/types';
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

/** The id and the changes a setting stands for on this calibration. */
function changesOf(
  cal: Calibration,
  world: WorldSetting | undefined
): { id: string; changes: Pick<OutlookChange, 'what' | 'from' | 'to'>[] } {
  if (world?.kind === 'custom') return { id: 'custom', changes: world.changes };
  const set = cal.outlooks;
  const id = world === undefined ? set?.default : world.outlook;
  if (id === undefined) return { id: 'today-holds', changes: [] };
  const outlook = set?.outlooks.find((o) => o.id === id);
  if (outlook === undefined) throw new Error(`unknown outlook: ${id}`);
  return { id, changes: outlook.changes };
}

/**
 * K3: the multiples a setting puts in force on the dataset date and each distinct change day.
 * Absent means the set's default, or no change without a set; a named id the set lacks throws.
 * The latest change of a `what` at or before a day is in force; before its first change a part and
 * the value are at 1 and the residual is null (the fitted fade). A change whose `what` is no part,
 * `value` or `residual` has no effect (reconciling drops it).
 */
export function resolveOutlook(
  cal: Calibration,
  asOf: Day,
  world: WorldSetting | undefined
): ResolvedOutlook {
  const { id, changes } = changesOf(cal, world);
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
 * K3: the input with the setting's prices and residual path. A setting under which no part, value
 * or residual differs from the dataset's own on any day returns `base` itself (a residual held at
 * 1 is the dataset's own while `persistence.yearly` is 1); any other throws until the outlook
 * unit lands.
 */
export function applyOutlook(base: SimInput, world: WorldSetting | undefined): SimInput {
  const r = resolveOutlook(base.calibration, base.asOf, world);
  const held = (base.calibration.market?.persistence.yearly ?? 1) === 1;
  const same =
    r.cost.every((row) => row.every((x) => x === 1)) &&
    r.value.every((x) => x === 1) &&
    r.residual.every((x) => x === null || (x === 1 && held));
  if (!same) throw new Error('not implemented: applyOutlook');
  return base;
}
