// The document's round setting: the id of a calibration's set of funding rounds. Pure TS.
import { PolicyFormatError } from '$lib/sim-page/policy';
import { isRoundSettingId } from '$lib/timelapse/round-setting-id';
import type { Calibration } from '$lib/timelapse/types';

/** Parses a document's `rounds`; throws a PolicyFormatError at `path`. */
export function parseRoundSetting(v: unknown, path: string): string {
  if (!isRoundSettingId(v)) throw new PolicyFormatError(path, 'expected a round setting id');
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
