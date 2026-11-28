// U1: the Outlook row's view model on the timeline, and the outlook editor's helpers. Pure TS.
import { formatShortMonthYear } from '$lib/fzp/format';
import type { Limits } from '$lib/game/limits';
import { NEUTRAL_COST_PARTS, type OutlookChange } from '$lib/sim/choice/types';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import { monthFirstDay } from '$lib/sim/world/months';
import { PolicyFormatError } from '$lib/sim-page/policy';
import { log } from '$lib/timelapse/math';
import type { Day } from '$lib/timelapse/time';
import type { Calibration, Provenance } from '$lib/timelapse/types';
import {
  PART_MULTIPLE,
  RESIDUAL_MULTIPLE,
  RESIDUAL_WHAT,
  WORLD_MAX_CHANGES,
  WORLD_MAX_DAYS,
  parseWorldSetting,
  worldWhats,
  type CustomChange,
  type WorldSetting
} from './world-setting';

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

const OWNER = /owner's assumption/i;

/** How a provenance is named: a tier 4 owner's assumption reads "Owner's assumption". */
export function provenanceName(p: Provenance): string {
  return p.tier === 4 && OWNER.test(p.label) ? "Owner's assumption" : p.label;
}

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

const byFrom = (a: CustomChange, b: CustomChange): number => a.from - b.from;

/** The set's outlook shown for a world setting: the named one, else the default. */
function shownOutlook(cal: Calibration, world: WorldSetting | undefined) {
  const set = cal.outlooks;
  if (!set) return undefined;
  const wanted = world?.kind === 'named' ? world.outlook : set.default;
  return (
    set.outlooks.find((o) => o.id === wanted) ?? set.outlooks.find((o) => o.id === set.default)
  );
}

/**
 * Default: absent; another named id: it; CUSTOM_ID: the shown outlook's changes copied (a custom
 * setting stays as it is).
 */
export function chooseOutlook(
  cal: Calibration,
  asOf: Day,
  world: WorldSetting | undefined,
  id: string
): WorldSetting | undefined {
  void asOf;
  if (id === CUSTOM_ID) {
    if (world?.kind === 'custom') return world;
    const changes = (shownOutlook(cal, world)?.changes ?? [])
      .map((c) => ({ what: c.what, from: c.from, to: c.to }))
      .sort(byFrom);
    return { kind: 'custom', changes };
  }
  return id === cal.outlooks?.default ? undefined : { kind: 'named', outlook: id };
}

export interface EditWhat {
  what: string;
  label: string;
  min: number;
  max: number;
}

/** What a custom change can set, in `worldWhats` order, with its percent bounds. */
export function editWhats(cal: Calibration): EditWhat[] {
  return worldWhats(cal).map((what) => ({
    what,
    label: whatLabel(cal, what),
    min: what === RESIDUAL_WHAT ? 0 : Math.round((PART_MULTIPLE.min - 1) * 100),
    max: what === RESIDUAL_WHAT ? 200 : Math.round((PART_MULTIPLE.max - 1) * 100)
  }));
}

/** The percent shown: the change for a part or value, the share held for the residual. */
export function percentOf(what: string, to: number): number {
  return what === RESIDUAL_WHAT ? Math.round(to * 100) : Math.round((to - 1) * 100);
}

/** The multiple a typed percent means; null unless a whole number in bounds. */
export function multipleOf(what: string, percent: string): number | null {
  const text = percent.trim();
  if (!/^-?\d+$/.test(text)) return null;
  const p = Number(text);
  const resid = what === RESIDUAL_WHAT;
  const to = Math.round((resid ? p / 100 : 1 + p / 100) * 1e6) / 1e6;
  const range = resid ? RESIDUAL_MULTIPLE : PART_MULTIPLE;
  return to < range.min || to > range.max ? null : to;
}

/** 'YYYY-MM' of a day. */
export function monthValueOf(day: Day): string {
  const { y, m } = utcParts(day);
  return `${y}-${String(m).padStart(2, '0')}`;
}

/**
 * The first model month in 1..WINDOW_MONTHS starting in that calendar month, else the next one;
 * null outside.
 */
export function fromOfMonth(asOf: Day, value: string): Day | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value);
  if (!match) return null;
  const start = dayFromUtc(Number(match[1]), Number(match[2]), 1);
  const end = dayFromUtc(Number(match[1]), Number(match[2]) + 1, 1);
  if (end <= monthFirstDay(asOf, 1)) return null;
  for (let m = 1; m <= WINDOW_MONTHS; m++) {
    const day = monthFirstDay(asOf, m);
    if (day >= start) return day;
  }
  return null;
}

export const ERR_MONTH = 'Pick a month in the window';
export const ERR_TWICE = 'Already changed that month';

/** Stable-sorted by `from`, absent when empty, checked by parseWorldSetting. */
export function customWorld(
  changes: readonly CustomChange[]
): { ok: true; world: WorldSetting | undefined } | { ok: false; message: string } {
  if (changes.length === 0) return { ok: true, world: undefined };
  const sorted = changes.map((c) => ({ ...c })).sort(byFrom);
  const days = new Set(sorted.map((c) => c.from));
  const keys = new Set(sorted.map((c) => `${c.what}|${c.from}`));
  if (keys.size < sorted.length) return { ok: false, message: ERR_TWICE };
  if (sorted.length > WORLD_MAX_CHANGES)
    return { ok: false, message: `At most ${WORLD_MAX_CHANGES} changes` };
  if (days.size > WORLD_MAX_DAYS) return { ok: false, message: `At most ${WORLD_MAX_DAYS} months` };
  try {
    return { ok: true, world: parseWorldSetting({ kind: 'custom', changes: sorted }, 'world') };
  } catch (e) {
    if (e instanceof PolicyFormatError) {
      const field = /\.(what|from|to)$/.exec(e.path)?.[1];
      return { ok: false, message: field === 'from' ? ERR_MONTH : 'Check this change' };
    }
    throw e;
  }
}

/**
 * The first what free on the last row's day, else materials a month later, at 1; null at the
 * limits.
 */
export function addCustomRow(
  cal: Calibration,
  asOf: Day,
  changes: readonly CustomChange[]
): CustomChange[] | null {
  if (changes.length >= WORLD_MAX_CHANGES) return null;
  const whats = worldWhats(cal);
  const days = new Set(changes.map((c) => c.from));
  const last = changes.reduce<CustomChange | null>(
    (best, c) => (best === null || c.from >= best.from ? c : best),
    null
  );
  if (last) {
    const free = whats.find((w) => !changes.some((c) => c.from === last.from && c.what === w));
    if (free) return [...changes, { what: free, from: last.from, to: 1 }];
  }
  if (days.size >= WORLD_MAX_DAYS) return null;
  let from: Day | null;
  if (last) {
    const { y, m } = utcParts(last.from);
    from = fromOfMonth(asOf, monthValueOf(dayFromUtc(y, m + 1, 1)));
    if (from === null || from <= last.from) return null;
  } else {
    from = monthFirstDay(asOf, 1);
  }
  return [...changes, { what: whats[0], from, to: 1 }];
}
