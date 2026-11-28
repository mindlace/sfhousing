// U1: the Outlook row's view model on the timeline. Pure TS. A stub until the outlook page unit.
import type { Day } from '$lib/timelapse/time';
import type { Calibration, Provenance } from '$lib/timelapse/types';
import type { WorldSetting } from './world-setting';

export interface OutlookLine {
  what: string;
  label: string;
  from: Day;
  /** The change in words, for example "Materials 6% lower from Jan 2028". */
  text: string;
  /** Null on a custom change, which reads "custom, not sourced". */
  size: Provenance | null;
  date: Provenance | null;
}

export interface OutlookView {
  id: string;
  label: string;
  line: string;
  lines: OutlookLine[];
  /** The sentence on today's slowdown for an outlook with no residual change; null otherwise. */
  fade: string | null;
  /** The named outlooks, then "Custom" when editable. */
  choices: { id: string; label: string }[];
  editable: boolean;
}

export function outlookViewOf(
  cal: Calibration,
  asOf: Day,
  world: WorldSetting | undefined,
  editable: boolean
): OutlookView {
  void cal;
  void asOf;
  void world;
  void editable;
  throw new Error('not implemented: outlookViewOf');
}
