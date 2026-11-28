// K2: the document's world setting: a named outlook of the dataset's set, or the reader's own
// changes. Pure TS.
import { dayFromUtc } from '$lib/fzp/time';
import { formatShortMonthYear } from '$lib/fzp/format';
import { PolicyFormatError } from '$lib/sim-page/policy';
import { NEUTRAL_COST_PARTS } from '$lib/sim/choice/types';
import { monthFirstDay, monthOfDay } from '$lib/sim/world/months';
import type { Day } from '$lib/timelapse/time';
import type { Calibration } from '$lib/timelapse/types';

/** One change of a custom setting: `what` is a part id, `value` or `residual`. */
export type CustomChange = { what: string; from: Day; to: number };

export type WorldSetting =
  { kind: 'named'; outlook: string } | { kind: 'custom'; changes: CustomChange[] };

export const WORLD_MAX_CHANGES = 24;
export const WORLD_MAX_DAYS = 12;
export const PART_MULTIPLE = { min: 0.25, max: 4 } as const;
export const RESIDUAL_MULTIPLE = { min: 0, max: 2 } as const;
export const VALUE_WHAT = 'value';
export const RESIDUAL_WHAT = 'residual';

const OUTLOOK_RE = /^[a-z0-9-]{1,40}$/;
const WHAT_RE = /^[a-z-]{1,24}$/;
const FROM_MIN = dayFromUtc(2000, 1, 1);
const FROM_MAX = dayFromUtc(2100, 1, 1);

function fail(path: string, message: string): never {
  throw new PolicyFormatError(path, message);
}
const j = (base: string, k: string) => `${base}.${k}`;

function rec(v: unknown, path: string, keys: readonly string[]): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'expected an object');
  const r = v as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!keys.includes(k)) fail(j(path, k), 'unknown key');
  for (const k of keys) if (!(k in r)) fail(j(path, k), 'missing');
  return r;
}

/** The parts (one `soft-costs` when none), `value`, and `residual` when there is a market model. */
export function worldWhats(cal: Calibration): string[] {
  const parts = (cal.choice?.parts ?? NEUTRAL_COST_PARTS).parts.map((p) => p.id);
  return [...parts, VALUE_WHAT, ...(cal.market ? [RESIDUAL_WHAT] : [])];
}

/** Parses a document's or message's `world`; throws a PolicyFormatError at a dotted path. */
export function parseWorldSetting(v: unknown, path: string): WorldSetting {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'expected an object');
  const kind = (v as Record<string, unknown>).kind;
  if (kind === 'named') {
    const r = rec(v, path, ['kind', 'outlook']);
    if (typeof r.outlook !== 'string' || !OUTLOOK_RE.test(r.outlook))
      fail(j(path, 'outlook'), 'expected an outlook id');
    return { kind: 'named', outlook: r.outlook };
  }
  if (kind !== 'custom') fail(j(path, 'kind'), 'expected named or custom');
  const r = rec(v, path, ['kind', 'changes']);
  const cp = j(path, 'changes');
  if (!Array.isArray(r.changes)) fail(cp, 'expected an array');
  if (r.changes.length > WORLD_MAX_CHANGES) fail(cp, `at most ${WORLD_MAX_CHANGES} changes`);
  const changes: CustomChange[] = [];
  const days = new Set<number>();
  const seen = new Set<string>();
  r.changes.forEach((raw, i) => {
    const p = `${cp}[${i}]`;
    const c = rec(raw, p, ['what', 'from', 'to']);
    if (typeof c.what !== 'string' || !WHAT_RE.test(c.what)) fail(j(p, 'what'), 'expected a part');
    if (
      typeof c.from !== 'number' ||
      !Number.isInteger(c.from) ||
      c.from < FROM_MIN ||
      c.from > FROM_MAX
    )
      fail(j(p, 'from'), 'expected a day');
    const range = c.what === RESIDUAL_WHAT ? RESIDUAL_MULTIPLE : PART_MULTIPLE;
    if (typeof c.to !== 'number' || !Number.isFinite(c.to) || c.to < range.min || c.to > range.max)
      fail(j(p, 'to'), `expected ${range.min} to ${range.max}`);
    if (i > 0 && c.from < changes[i - 1].from) fail(j(p, 'from'), 'before the previous change');
    if (!days.has(c.from) && days.size >= WORLD_MAX_DAYS)
      fail(j(p, 'from'), `at most ${WORLD_MAX_DAYS} days`);
    days.add(c.from);
    const key = `${c.what}|${c.from}`;
    if (seen.has(key)) fail(j(p, 'what'), 'changed twice on one day');
    seen.add(key);
    changes.push({ what: c.what, from: c.from, to: c.to });
  });
  return { kind: 'custom', changes };
}

/**
 * Fits a setting to a dataset: a named id the dataset lacks becomes absent, a custom change whose
 * `what` it lacks is dropped; `dropped` names what was removed.
 */
export function reconcileWorldSetting(
  w: WorldSetting | undefined,
  cal: Calibration,
  asOf: Day
): { world: WorldSetting | undefined; dropped: string[] } {
  if (!w) return { world: undefined, dropped: [] };
  if (w.kind === 'named') {
    const has = cal.outlooks?.outlooks.some((o) => o.id === w.outlook) ?? false;
    return has ? { world: w, dropped: [] } : { world: undefined, dropped: [w.outlook] };
  }
  const whats = new Set(worldWhats(cal));
  const dropped: string[] = [];
  const kept: CustomChange[] = [];
  let changed = false;
  for (const c of w.changes) {
    const month = monthOfDay(asOf, c.from);
    const name = (day: Day) => `${c.what} ${formatShortMonthYear(day)}`;
    if (!whats.has(c.what) || month === 0) {
      dropped.push(name(c.from));
      changed = true;
      continue;
    }
    const from = monthFirstDay(asOf, month);
    if (from !== c.from) changed = true;
    const at = kept.findIndex((k) => k.what === c.what && k.from === from);
    if (at >= 0) {
      dropped.push(name(from));
      kept.splice(at, 1);
      changed = true;
    }
    kept.push({ what: c.what, from, to: c.to });
  }
  if (!changed) return { world: w, dropped };
  return { world: kept.length ? { kind: 'custom', changes: kept } : undefined, dropped };
}
