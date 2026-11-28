// K2: the document's world setting: a named outlook of the dataset's set, or the reader's own
// changes. Pure TS. The parse and the reconcile are stubs until the outlook unit fills them.
import type { Day } from '$lib/timelapse/time';
import type { Calibration } from '$lib/timelapse/types';

/** One change of a custom setting: `what` is a part id, `value` or `residual`. */
export type CustomChange = { what: string; from: Day; to: number };

export type WorldSetting =
  { kind: 'named'; outlook: string } | { kind: 'custom'; changes: CustomChange[] };

/** Parses a document's or message's `world`; rejects an unknown key. Not implemented yet. */
export function parseWorldSetting(v: unknown, path: string): WorldSetting {
  void v;
  void path;
  throw new Error('not implemented: parseWorldSetting');
}

/**
 * Fits a setting to a dataset: a named id the dataset lacks becomes absent, a custom change whose
 * `what` it lacks is dropped; `dropped` names what was removed. Not implemented yet.
 */
export function reconcileWorldSetting(
  w: WorldSetting | undefined,
  cal: Calibration,
  asOf: Day
): { world: WorldSetting | undefined; dropped: string[] } {
  void w;
  void cal;
  void asOf;
  throw new Error('not implemented: reconcileWorldSetting');
}
