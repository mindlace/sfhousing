// The round setting's rules on the page: when it runs, when it can be edited, what a pick stores.
// Pure TS.
import type { Limits } from '$lib/game/limits';
import type { Calibration } from '$lib/timelapse/types';

/** The setting that runs: the document's while every lever is open (limits.whole), else the
 *  default (undefined). */
export function roundsInPlay(rounds: string | undefined, limits: Limits): string | undefined {
  return limits.whole ? rounds : undefined;
}

/** As outlookEditable: !readonly && limits.whole. */
export function roundsEditable(readonly: boolean, limits: Limits): boolean {
  return !readonly && limits.whole;
}

/** The document's `rounds` for a pick: undefined for the dataset's default, else the id. */
export function chooseRoundSetting(cal: Calibration, id: string): string | undefined {
  return id === cal.rounds?.settings.default ? undefined : id;
}
