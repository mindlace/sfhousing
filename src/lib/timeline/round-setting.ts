// The document's round setting: the id of a calibration's set of funding rounds. Pure TS.
import { PolicyFormatError } from '$lib/sim-page/policy';
import { isRoundSettingId } from '$lib/timelapse/round-setting-id';
import type { Calibration } from '$lib/timelapse/types';

/** Parses a document's `rounds`; throws a PolicyFormatError at `path`. */
export function parseRoundSetting(v: unknown, path: string): string {
  if (!isRoundSettingId(v)) throw new PolicyFormatError(path, 'expected a round setting id');
  return v;
}

/**
 * Fits the document's setting to the data: absent when the id is absent or the data has no
 * rounds (not dropped), kept when the data lists it, else absent and dropped.
 */
export function reconcileRoundSetting(
  id: string | undefined,
  cal: Calibration
): { rounds: string | undefined; dropped: boolean } {
  if (id === undefined || cal.rounds === undefined) return { rounds: undefined, dropped: false };
  if (cal.rounds.settings.list.some((s) => s.id === id)) return { rounds: id, dropped: false };
  return { rounds: undefined, dropped: true };
}
