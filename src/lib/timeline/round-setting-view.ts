// The round setting's rules on the page: when it runs, when it can be edited, what a pick stores.
// Pure TS.
import type { Limits } from '$lib/game/limits';
import type { Calibration, Provenance } from '$lib/timelapse/types';
import type { OutlookView } from './outlook-view';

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

export interface RoundSettingView {
  id: string;
  label: string;
  line: string;
  provenance: Provenance;
  /** The dataset's settings, the default's label followed by ' (default)'. */
  choices: { id: string; label: string }[];
  /** The dataset's default setting: a pick of it stores nothing. */
  defaultId: string;
  editable: boolean;
}

/** Null when the dataset has no rounds model; an id the list lacks shows the default. */
export function roundSettingViewOf(
  cal: Calibration,
  rounds: string | undefined,
  editable: boolean
): RoundSettingView | null {
  const set = cal.rounds?.settings;
  if (!set) return null;
  const shown = set.list.find((s) => s.id === rounds) ?? set.list.find((s) => s.id === set.default);
  if (!shown) return null;
  return {
    id: shown.id,
    label: shown.label,
    line: shown.line,
    provenance: shown.provenance,
    choices: set.list.map((s) => ({
      id: s.id,
      label: s.id === set.default ? `${s.label} (default)` : s.label
    })),
    defaultId: set.default,
    editable
  };
}

/** The Outlook row's text: the outlook's label, then ' · ' and the setting's label while `rounds`
 *  (the setting in play) is not the default; the outlook's alone otherwise. */
export function outlookRowText(
  outlook: OutlookView,
  cal: Calibration,
  rounds: string | undefined
): string {
  const set = cal.rounds?.settings;
  if (!set || rounds === undefined || rounds === set.default) return outlook.label;
  const named = set.list.find((s) => s.id === rounds);
  return named ? `${outlook.label} · ${named.label}` : outlook.label;
}
