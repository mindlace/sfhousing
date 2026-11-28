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
 * K3: the multiples a setting puts in force on each change day. Absent means the set's default,
 * or no change without a set; a named id the set lacks throws. Only a setting whose every change
 * is neutral resolves for now (a part or the value to 1, or the residual to 1 while today's
 * residual persists, `persistence.yearly` 1); anything else throws not implemented.
 */
export function resolveOutlook(
  cal: Calibration,
  asOf: Day,
  world: WorldSetting | undefined
): ResolvedOutlook {
  const { id, changes } = changesOf(cal, world);
  const parts = (cal.choice?.parts ?? NEUTRAL_COST_PARTS).parts;
  const partIds = new Set(parts.map((p) => p.id));
  const held = (cal.market?.persistence.yearly ?? 1) === 1;
  const neutral = changes.every(
    (c) =>
      c.to === 1 && (partIds.has(c.what) || c.what === 'value' || (c.what === 'residual' && held))
  );
  if (!neutral) throw new Error('not implemented: resolveOutlook');
  return { id, days: [asOf], cost: [parts.map(() => 1)], value: [1], residual: [null] };
}

/**
 * K3: the input with the setting's prices and residual path. A setting that changes nothing
 * returns `base` itself; any other throws (through `resolveOutlook`) until the outlook unit lands.
 */
export function applyOutlook(base: SimInput, world: WorldSetting | undefined): SimInput {
  resolveOutlook(base.calibration, base.asOf, world);
  return base;
}
