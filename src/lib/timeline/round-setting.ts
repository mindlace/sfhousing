// The document's round setting: the id of a calibration's set of funding rounds. Pure TS.
import { PolicyFormatError } from '$lib/sim-page/policy';
import type { Calibration } from '$lib/timelapse/types';

const ROUND_SETTING_RE = /^[a-z0-9-]{1,40}$/;

/** Parses a document's `rounds`; throws a PolicyFormatError at `path`. */
export function parseRoundSetting(v: unknown, path: string): string {
  if (typeof v !== 'string' || !ROUND_SETTING_RE.test(v))
    throw new PolicyFormatError(path, 'expected a round setting id');
  return v;
}

/** Neutral stub: keeps the id; the money frame work decides when a dataset lacks it. */
export function reconcileRoundSetting(
  id: string | undefined,
  cal: Calibration
): { rounds: string | undefined; dropped: boolean } {
  void cal;
  return { rounds: id, dropped: false };
}
