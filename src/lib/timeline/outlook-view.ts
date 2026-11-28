// U1: the Outlook row's view model on the timeline. Pure TS. A stub until the outlook page unit.
import { formatShortMonthYear } from '$lib/fzp/format';
import type { Limits } from '$lib/game/limits';
import { NEUTRAL_COST_PARTS, type OutlookChange } from '$lib/sim/choice/types';
import { log } from '$lib/timelapse/math';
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

export const CUSTOM_ID = 'custom';
export const CUSTOM_LABEL = 'Custom';
export const CUSTOM_LINE = 'Changes you set.';
export const CUSTOM_NOT_SOURCED = 'custom, not sourced';
export const NO_OUTLOOK_ID = 'none';
export const NO_OUTLOOK_LABEL = "Today's costs and values";

const VALUE_LABEL = 'Home values';
const RESIDUAL_LABEL = "Today's slowdown";

/** The dataset's label for a cost part; fixed words for the value and the residual. */
export function whatLabel(cal: Calibration, what: string): string {
  if (what === 'value') return VALUE_LABEL;
  if (what === 'residual') return RESIDUAL_LABEL;
  const parts = (cal.choice?.parts ?? NEUTRAL_COST_PARTS).parts;
  return parts.find((p) => p.id === what)?.label ?? what;
}

export function outlookChangeText(cal: Calibration, what: string, from: Day, to: number): string {
  const when = formatShortMonthYear(from);
  if (what === 'residual') {
    if (to === 1) return `${RESIDUAL_LABEL} held`;
    if (to === 0) return `${RESIDUAL_LABEL} ended from ${when}`;
    return `${RESIDUAL_LABEL} at ${Math.round(to * 100)}% from ${when}`;
  }
  const label = whatLabel(cal, what);
  if (Math.abs(to - 1) < 0.005) return `${label} unchanged from ${when}`;
  const p = Math.round((to - 1) * 100);
  return `${label} ${Math.abs(p)}% ${p < 0 ? 'lower' : 'higher'} from ${when}`;
}

export function fadeText(persistence: number): string {
  if (persistence >= 1) return `${RESIDUAL_LABEL} is held`;
  if (persistence <= 0) return `${RESIDUAL_LABEL} ends after a year`;
  const n = Math.max(1, Math.round(log(0.5) / log(persistence)));
  return `${RESIDUAL_LABEL} halves about every ${n === 1 ? 'year' : `${n} years`}`;
}

function lineOf(cal: Calibration, c: OutlookChange): OutlookLine {
  return {
    what: c.what,
    label: whatLabel(cal, c.what),
    from: c.from,
    text: outlookChangeText(cal, c.what, c.from, c.to),
    size: c.size,
    date: c.date
  };
}

export function outlookViewOf(
  cal: Calibration,
  asOf: Day,
  world: WorldSetting | undefined,
  editable: boolean
): OutlookView {
  void asOf;
  const set = cal.outlooks;
  const custom: { id: string; label: string }[] = editable
    ? [{ id: CUSTOM_ID, label: CUSTOM_LABEL }]
    : [];
  const choices = [
    ...(set?.outlooks ?? []).map((o) => ({
      id: o.id,
      label: o.id === set?.default ? `${o.label} (default)` : o.label
    })),
    ...custom
  ];
  let id: string;
  let label: string;
  let line: string;
  let lines: OutlookLine[];
  let hasResidual: boolean;
  if (world?.kind === 'custom') {
    id = CUSTOM_ID;
    label = CUSTOM_LABEL;
    line = CUSTOM_LINE;
    const changes = world.changes
      .map((c, i) => ({ c, i }))
      .sort((a, b) => a.c.from - b.c.from || a.i - b.i);
    lines = changes.map(({ c }) => ({
      what: c.what,
      label: whatLabel(cal, c.what),
      from: c.from,
      text: outlookChangeText(cal, c.what, c.from, c.to),
      size: null,
      date: null
    }));
    hasResidual = world.changes.some((c) => c.what === 'residual');
  } else if (set) {
    const wanted = world?.kind === 'named' ? world.outlook : set.default;
    const o =
      set.outlooks.find((x) => x.id === wanted) ?? set.outlooks.find((x) => x.id === set.default);
    if (!o) {
      return {
        id: NO_OUTLOOK_ID,
        label: NO_OUTLOOK_LABEL,
        line: '',
        lines: [],
        fade: null,
        choices,
        editable
      };
    }
    id = o.id;
    label = o.label;
    line = o.line;
    const changes = o.changes
      .map((c, i) => ({ c, i }))
      .sort((a, b) => a.c.from - b.c.from || a.i - b.i);
    lines = changes.map(({ c }) => lineOf(cal, c));
    hasResidual = o.changes.some((c) => c.what === 'residual');
  } else {
    id = NO_OUTLOOK_ID;
    label = NO_OUTLOOK_LABEL;
    line = '';
    lines = [];
    hasResidual = false;
  }
  const fade = cal.market && !hasResidual ? fadeText(cal.market.persistence?.yearly ?? 1) : null;
  return { id, label, line, lines, fade, choices, editable };
}

/** The distinct line days of a view, ascending. */
export function outlookMarks(view: OutlookView): Day[] {
  return [...new Set(view.lines.map((l) => l.from))].sort((a, b) => a - b);
}

export function worldInPlay(
  world: WorldSetting | undefined,
  limits: Limits
): WorldSetting | undefined {
  return limits.whole ? world : undefined;
}

export function outlookEditable(readonly: boolean, limits: Limits): boolean {
  return !readonly && limits.whole;
}
