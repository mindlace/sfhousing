import type {
  CostParts,
  Outlook,
  OutlookChange,
  OutlookSet
} from '../../../src/lib/sim/choice/types';
import { dayOf, isoOf } from '../../../src/lib/sim/world/dates';
import { monthFirstDay, monthOfDay } from '../../../src/lib/sim/world/months';
import { exp, log } from '../../../src/lib/timelapse/math';
import type { Day, Provenance } from '../../../src/lib/timelapse/types';
import {
  parseOutlooksFile,
  type DatedPart,
  type OutlookDef,
  type OutlooksFile,
  type ValuePath
} from '../../enrichment/outlooks-schema';
import type { CalOutput } from './calibrate';
import { CalibrationError } from './types';

/** The model month of a rate path's first value change. */
export const RATE_FIRST_MONTH = 25;
/** Model months between a rate path's value changes. */
export const RATE_STEP_MONTHS = 48;
/** A value change holds the path's value this many model months after its own day. */
export const RATE_READ_AHEAD_MONTHS = 24;
/** The last year the Controller's report covers. */
export const REPORT_LAST_YEAR = 2045;

/** The last model month a rate path changes on (month 457 reads month 481's value). */
const RATE_LAST_MONTH = 457;
const MAX_CHANGES = 24;
const MAX_DAYS = 12;
const ORDER = ['today-holds', 'controller-low', 'controller-high', 'tariffs-end'];

/** `today-holds` as `pipeline/enrichment/outlooks.json` states it, for an absent file. */
const TODAY_HOLDS_ID = 'today-holds';
const TODAY_HOLDS_LABEL = "Today's costs hold";
const TODAY_HOLDS_LINE = 'Costs, values and the market stay where they are today.';
const HOLD_RESIDUAL_LABEL = '2026 costs, values and market held';
const HOLD_METHOD = "Today's residual held for the whole window (owner's assumption).";

const RATE_DATE_METHOD =
  "one change every 48 model months from month 25, at the path's value 24 months on";

/** The first day of the first model month starting on or after `on`. */
export function calendarChangeDay(asOf: Day, on: Day): Day {
  const m = Math.max(1, monthOfDay(asOf, on));
  const first = monthFirstDay(asOf, m);
  return first >= on ? first : monthFirstDay(asOf, m + 1);
}

function holdChange(asOf: Day, label: string): OutlookChange {
  const p: Provenance = { tier: 4, label, sources: [], method: HOLD_METHOD };
  return { what: 'residual', from: monthFirstDay(asOf, 1), to: 1, size: p, date: { ...p } };
}

function rateChanges(
  file: OutlooksFile,
  path: Extract<ValuePath, { kind: 'rate' }>,
  asOf: Day
): OutlookChange[] {
  const src = file.sources[path.cite.source];
  const sources = [{ label: src.label, url: src.url }];
  const pct = `${Number((path.yearly * 100).toFixed(4))}%`;
  const sizeMethod =
    `${pct} a year (${path.cite.locator}), compounded from the dataset date to the change's ` +
    `read day, ${RATE_READ_AHEAD_MONTHS} model months after its own day; a read day after ` +
    `${REPORT_LAST_YEAR} continues the rate past the report.`;
  const changes: OutlookChange[] = [];
  for (let m = RATE_FIRST_MONTH; m <= RATE_LAST_MONTH; m += RATE_STEP_MONTHS) {
    const from = monthFirstDay(asOf, m);
    const read = monthFirstDay(asOf, m + RATE_READ_AHEAD_MONTHS);
    const inReport = Number(isoOf(read).slice(0, 4)) <= REPORT_LAST_YEAR;
    changes.push({
      what: 'value',
      from,
      to: exp(log(1 + path.yearly) * ((m - 1 + RATE_READ_AHEAD_MONTHS) / 12)),
      size: {
        tier: 3,
        label: inReport ? src.label : file.pastReportLabel,
        sources,
        method: sizeMethod
      },
      date: { tier: 3, label: src.label, sources: [...sources], method: RATE_DATE_METHOD }
    });
  }
  return changes;
}

function valueChanges(
  file: OutlooksFile,
  def: OutlookDef,
  asOf: Day,
  seen: Set<string> = new Set()
): OutlookChange[] {
  const path = def.value;
  if (!path) return [];
  if (seen.has(def.id)) throw new CalibrationError(`outlooks: ${def.id}: value paths form a loop`);
  seen.add(def.id);
  if (path.kind === 'rate') return rateChanges(file, path, asOf);
  if (path.kind === 'chart') throw new CalibrationError(`not implemented: ${def.id}`);
  const named = file.outlooks.find((o) => o.id === path.outlook);
  if (!named) throw new CalibrationError(`outlooks: ${def.id}: no outlook ${path.outlook}`);
  return valueChanges(file, named, asOf, seen);
}

function partChange(
  file: OutlooksFile,
  def: OutlookDef,
  part: DatedPart,
  asOf: Day,
  partIds: readonly string[]
): OutlookChange {
  if (!partIds.includes(part.what)) {
    throw new CalibrationError(`outlooks: ${def.id}: part ${part.what} is not a cost part`);
  }
  const [y, mo, d] = part.on.split('-').map(Number);
  const on = dayOf(y, mo, d);
  if (on <= asOf) {
    throw new CalibrationError(
      `outlooks: ${def.id}: part ${part.what} on ${part.on} is not after the dataset date ` +
        isoOf(asOf)
    );
  }
  const src = file.sources[part.sizeCite.source];
  return {
    what: part.what,
    from: calendarChangeDay(asOf, on),
    to: 1 / (1 + part.rise),
    size: {
      tier: 3,
      label: src.label,
      sources: [{ label: src.label, url: src.url }],
      method:
        `A ${Number((part.rise * 100).toFixed(4))}% rise (${part.sizeCite.locator}) undone: ` +
        `the part goes to 1 / (1 + rise).`
    },
    date: {
      tier: 4,
      label: part.dateNote,
      sources: [],
      method: `${part.on}, moved to the first model month starting on or after it.`
    }
  };
}

/** K2's limits on one outlook's changes. */
function checkLimits(o: Outlook): void {
  const fail = (why: string) => {
    throw new CalibrationError(`outlooks: ${o.id}: ${why}`);
  };
  if (o.changes.length > MAX_CHANGES) {
    fail(`${o.changes.length} changes, at most ${MAX_CHANGES}`);
  }
  const days = new Set(o.changes.map((c) => c.from));
  if (days.size > MAX_DAYS) fail(`${days.size} distinct days, at most ${MAX_DAYS}`);
  const keys = new Set<string>();
  for (const c of o.changes) {
    const [lo, hi] = c.what === 'residual' ? [0, 2] : [0.25, 4];
    if (!(c.to >= lo && c.to <= hi)) {
      fail(`${c.what} on ${isoOf(c.from)} to ${c.to}, outside ${lo} to ${hi}`);
    }
    const key = `${c.what}@${c.from}`;
    if (keys.has(key)) fail(`two ${c.what} changes on ${isoOf(c.from)}`);
    keys.add(key);
  }
}

function buildOne(
  file: OutlooksFile,
  def: OutlookDef,
  asOf: Day,
  partIds: readonly string[]
): Outlook {
  const changes = [
    ...(def.holdResidual ? [holdChange(asOf, def.holdResidual.label)] : []),
    ...valueChanges(file, def, asOf),
    ...(def.parts ?? []).map((p) => partChange(file, def, p, asOf, partIds))
  ].sort((a, b) => a.from - b.from || (a.what < b.what ? -1 : a.what > b.what ? 1 : 0));
  const o: Outlook = { id: def.id, label: def.label, line: def.line, changes };
  checkLimits(o);
  return o;
}

function rank(id: string): number {
  const i = ORDER.indexOf(id);
  return i < 0 ? ORDER.length : i;
}

/**
 * K2: the outlook set for the dataset date. Absent input gives only `today-holds`, which is the
 * default; otherwise the default is `today-holds` in the fixture and `controller-low` live.
 */
export function buildOutlooks(
  raw: unknown,
  ctx: { asOf: Day; parts: CostParts; fixture: boolean }
): OutlookSet {
  if (raw === undefined) {
    return {
      default: TODAY_HOLDS_ID,
      outlooks: [
        {
          id: TODAY_HOLDS_ID,
          label: TODAY_HOLDS_LABEL,
          line: TODAY_HOLDS_LINE,
          changes: [holdChange(ctx.asOf, HOLD_RESIDUAL_LABEL)]
        }
      ]
    };
  }
  const file = parseOutlooksFile(raw);
  const partIds = ctx.parts.parts.map((p) => p.id);
  const defs = file.outlooks
    .map((def, i) => ({ def, i }))
    .sort((a, b) => rank(a.def.id) - rank(b.def.id) || a.i - b.i)
    .map(({ def }) => def);
  const outlooks = defs.map((def) => buildOne(file, def, ctx.asOf, partIds));
  const wanted = ctx.fixture ? TODAY_HOLDS_ID : 'controller-low';
  if (!outlooks.some((o) => o.id === wanted)) {
    throw new CalibrationError(`outlooks: no ${wanted} outlook for the default`);
  }
  return { default: wanted, outlooks };
}

export function outlooksReport(_out: CalOutput): string[] {
  return [];
}

export function outlooksProblems(_out: CalOutput): string[] {
  return [];
}
