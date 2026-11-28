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

/** A chart path's first year; each charted value stands on 1 July of its year. */
const CHART_FIRST_YEAR = 2025;
/** The years whose rate continues a chart path past its last point. */
const CHART_TAIL_YEARS = 5;
/** A chart outlook is kept only above this yearly growth from 2025 to 2030. */
const CHART_MIN_GROWTH_TO_2030 = 0.1;
/** K2's limit on a part's or the value's multiple. */
const MAX_MULTIPLE = 4;
const HELD_AT_LIMIT = `; path held at ${MAX_MULTIPLE}, K2's limit`;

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

const julyFirst = (year: number): Day => dayOf(year, 7, 1);

/**
 * A chart path's value on `day`: each year's value stands on its 1 July and the log is linear in
 * days between two of them; before 1 July 2025 the 2025 to 2026 rate continues back, and after 1
 * July of `lastYear` the last five years' yearly rate continues (days over 365.25).
 */
export function chartPathAt(years: Record<string, number>, lastYear: number, day: Day): number {
  const value = (y: number) => years[String(y)];
  const lastDay = julyFirst(lastYear);
  if (day > lastDay) {
    const yearlyLog = log(value(lastYear) / value(lastYear - CHART_TAIL_YEARS)) / CHART_TAIL_YEARS;
    return value(lastYear) * exp((yearlyLog * (day - lastDay)) / 365.25);
  }
  let year = CHART_FIRST_YEAR;
  while (year + 1 < lastYear && day >= julyFirst(year + 1)) year++;
  const start = julyFirst(year);
  const share = (day - start) / (julyFirst(year + 1) - start);
  return value(year) * exp(log(value(year + 1) / value(year)) * share);
}

/** The yearly rate of a chart path from 2025 to 2030. */
export function chartGrowthTo2030(years: Record<string, number>): number {
  return exp(log(years['2030'] / years[String(CHART_FIRST_YEAR)]) / 5) - 1;
}

function chartChanges(
  file: OutlooksFile,
  path: Extract<ValuePath, { kind: 'chart' }>,
  asOf: Day
): OutlookChange[] {
  const src = file.sources[path.cite.source];
  const sources = [{ label: src.label, url: src.url }];
  const lastDay = julyFirst(path.lastYear);
  const sizeMethod =
    `The chart's value (${path.cite.locator}, each year read to one decimal by height ` +
    `against its axis) on the change's read day, ${RATE_READ_AHEAD_MONTHS} model months after ` +
    `its own day, over its value on the dataset date: each year's value on its 1 July, the log ` +
    `linear in days between them; after 1 July ${path.lastYear} the rate of the chart's last ` +
    `${CHART_TAIL_YEARS} years continues.`;
  const at = chartPathAt(path.years, path.lastYear, asOf);
  const changes: OutlookChange[] = [];
  for (let m = RATE_FIRST_MONTH; m <= RATE_LAST_MONTH; m += RATE_STEP_MONTHS) {
    const from = monthFirstDay(asOf, m);
    const read = monthFirstDay(asOf, m + RATE_READ_AHEAD_MONTHS);
    const multiple = chartPathAt(path.years, path.lastYear, read) / at;
    const held = multiple > MAX_MULTIPLE;
    const label = read <= lastDay ? src.label : file.pastChartLabel;
    changes.push({
      what: 'value',
      from,
      to: held ? MAX_MULTIPLE : multiple,
      size: { tier: 3, label: held ? label + HELD_AT_LIMIT : label, sources, method: sizeMethod },
      date: { tier: 3, label: src.label, sources: [...sources], method: RATE_DATE_METHOD }
    });
  }
  return changes;
}

/** The chart path an outlook's value follows, through `as` links; undefined for none. */
function chartPathOf(
  file: OutlooksFile,
  def: OutlookDef,
  seen: Set<string> = new Set()
): Extract<ValuePath, { kind: 'chart' }> | undefined {
  const path = def.value;
  if (!path || path.kind === 'rate' || seen.has(def.id)) return undefined;
  if (path.kind === 'chart') return path;
  seen.add(def.id);
  const named = file.outlooks.find((o) => o.id === path.outlook);
  return named ? chartPathOf(file, named, seen) : undefined;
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
  if (path.kind === 'chart') return chartChanges(file, path, asOf);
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

/** What breaks K2's limits on one outlook's changes, one sentence tail each. */
function limitFailures(o: Outlook): string[] {
  const fails: string[] = [];
  if (o.changes.length > MAX_CHANGES) {
    fails.push(`${o.changes.length} changes, at most ${MAX_CHANGES}`);
  }
  const days = new Set(o.changes.map((c) => c.from));
  if (days.size > MAX_DAYS) fails.push(`${days.size} distinct days, at most ${MAX_DAYS}`);
  const keys = new Set<string>();
  for (const c of o.changes) {
    const [lo, hi] = c.what === 'residual' ? [0, 2] : [0.25, 4];
    if (!(c.to >= lo && c.to <= hi)) {
      fails.push(`${c.what} on ${isoOf(c.from)} to ${c.to}, outside ${lo} to ${hi}`);
    }
    const key = `${c.what}@${c.from}`;
    if (keys.has(key)) fails.push(`two ${c.what} changes on ${isoOf(c.from)}`);
    keys.add(key);
  }
  return fails;
}

/** K2's limits on one outlook's changes. */
function checkLimits(o: Outlook): void {
  const [first] = limitFailures(o);
  if (first) throw new CalibrationError(`outlooks: ${o.id}: ${first}`);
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
    .map(({ def }) => def)
    .filter((def) => {
      const chart = chartPathOf(file, def);
      return !chart || chartGrowthTo2030(chart.years) > CHART_MIN_GROWTH_TO_2030;
    });
  const outlooks = defs.map((def) => buildOne(file, def, ctx.asOf, partIds));
  const wanted = ctx.fixture ? TODAY_HOLDS_ID : 'controller-low';
  if (!outlooks.some((o) => o.id === wanted)) {
    throw new CalibrationError(`outlooks: no ${wanted} outlook for the default`);
  }
  return { default: wanted, outlooks };
}

const MAX_LINE = 120;
const LABOUR_ID = 'labour';
const NO_SOURCE =
  'No source for: a labour size, a tariff end date, a split by building type, ' +
  'financing as a line.';

/** The set a calibration holds; one without outlooks reads as the neutral set. */
function setOf(out: CalOutput): { set: OutlookSet; given: boolean } {
  const given = out.calibration.outlooks;
  if (given) return { set: given, given: true };
  const parts = out.costParts;
  return {
    set: buildOutlooks(undefined, { asOf: out.calibration.asOf, parts, fixture: true }),
    given: false
  };
}

const isNeutral = (set: OutlookSet) =>
  set.outlooks.length === 1 && set.outlooks[0].id === TODAY_HOLDS_ID;

export function outlooksReport(out: CalOutput): string[] {
  const { set } = setOf(out);
  if (isNeutral(set)) return [];
  const lines: string[] = [];
  const sources = new Map<string, string>();
  for (const o of set.outlooks) {
    lines.push(`${o.id}: ${o.label}${o.id === set.default ? ' (default)' : ''}. ${o.line}`);
    for (const c of o.changes) {
      for (const s of [...c.size.sources, ...c.date.sources]) sources.set(s.url, s.label);
      lines.push(
        `${o.id}: ${c.what} from ${isoOf(c.from)} to ${c.to.toFixed(4)}; ` +
          `size: ${c.size.label} (tier ${c.size.tier}); date: ${c.date.label} (tier ${c.date.tier})`
      );
    }
  }
  for (const [url, label] of sources) lines.push(`source: ${label}, ${url}`);
  lines.push(NO_SOURCE);
  if (!set.outlooks.some((o) => o.id === 'controller-high')) {
    lines.push(
      'controller-high left out: its chart did not show growth above 10% a year from 2025 to 2030.'
    );
  }
  return lines;
}

export function outlooksProblems(out: CalOutput): string[] {
  const { set, given } = setOf(out);
  const asOf = out.calibration.asOf;
  const live = out.profile === 'live';
  const problems: string[] = [];
  const bad = (id: string, why: string) => problems.push(`outlooks: ${id}: ${why}`);
  const partIds = new Set(out.costParts.parts.map((p) => p.id));
  if (live) {
    if (!given) bad('set', 'the calibration holds no outlooks');
    else if (isNeutral(set)) bad('set', 'the neutral set on a live build');
    if (set.default !== 'controller-low')
      bad('set', `default is ${set.default}, not controller-low`);
    for (const id of ['controller-low', 'tariffs-end']) {
      if (!set.outlooks.some((o) => o.id === id)) bad('set', `no ${id} outlook on a live build`);
    }
  }
  if (!set.outlooks.some((o) => o.id === set.default)) {
    bad(set.default, 'the default is not in the set');
  }
  const hold = set.outlooks.find((o) => o.id === TODAY_HOLDS_ID);
  const first = monthFirstDay(asOf, 1);
  if (
    !hold ||
    hold.changes.length !== 1 ||
    hold.changes[0].what !== 'residual' ||
    hold.changes[0].to !== 1 ||
    hold.changes[0].from !== first
  ) {
    bad(TODAY_HOLDS_ID, "absent or not one residual change to 1 on month 1's first day");
  }
  for (const o of set.outlooks) {
    if (o.id === 'custom') bad(o.id, 'the id custom is reserved');
    if (o.line.length > MAX_LINE)
      bad(o.id, `line is ${o.line.length} characters, at most ${MAX_LINE}`);
    for (const why of limitFailures(o)) bad(o.id, why);
    let last = -Infinity;
    for (const c of o.changes) {
      const day = isoOf(c.from);
      if (c.what === LABOUR_ID) bad(o.id, `a labour change on ${day}`);
      else if (c.what !== 'value' && c.what !== 'residual' && !partIds.has(c.what)) {
        bad(o.id, `${c.what} on ${day} is not a cost part, value or residual`);
      }
      if (c.what === 'residual' && o.id !== TODAY_HOLDS_ID) {
        bad(o.id, `a residual change on ${day}`);
      }
      if (c.what !== 'residual' && c.size.tier > 3) {
        bad(o.id, `${c.what} on ${day} has a size of tier ${c.size.tier}, tier 3 or better needed`);
      }
      const m = Math.max(1, monthOfDay(asOf, c.from));
      if (monthFirstDay(asOf, m) !== c.from) bad(o.id, `${day} is not a model month's first day`);
      if (c.from <= asOf) bad(o.id, `${day} is not after the dataset date ${isoOf(asOf)}`);
      if (c.from < last) bad(o.id, `${day} is out of order`);
      last = c.from;
    }
  }
  return problems;
}
