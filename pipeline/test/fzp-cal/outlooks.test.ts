import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import miniCalibration from '../../../src/lib/sim/world/fixtures/mini-calibration.json';
import {
  NEUTRAL_COST_PARTS,
  type Outlook,
  type OutlookSet
} from '../../../src/lib/sim/choice/types';
import { dayOf, isoOf } from '../../../src/lib/sim/world/dates';
import { monthFirstDay, monthOfDay } from '../../../src/lib/sim/world/months';
import { parseCalibration } from '../../../src/lib/timelapse/model';
import type { Calibration } from '../../../src/lib/timelapse/types';
import { fitCostParts } from '../../lib/fzp-cal/cost-parts';
import {
  RATE_FIRST_MONTH,
  RATE_READ_AHEAD_MONTHS,
  RATE_STEP_MONTHS,
  REPORT_LAST_YEAR,
  buildOutlooks,
  calendarChangeDay
} from '../../lib/fzp-cal/outlooks';
import { CalibrationError } from '../../lib/fzp-cal/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const file = () =>
  JSON.parse(
    readFileSync(new URL('../../enrichment/outlooks.json', import.meta.url), 'utf8')
  ) as Loose;
const parts = fitCostParts(
  JSON.parse(readFileSync(new URL('../../enrichment/cost-parts.json', import.meta.url), 'utf8'))
);

const asOf = dayOf(2026, 11, 27);
const live = (raw: unknown = file(), at = asOf) =>
  buildOutlooks(raw, { asOf: at, parts, fixture: false });
const set = live();
const byId = (s: OutlookSet, id: string): Outlook => {
  const o = s.outlooks.find((x) => x.id === id);
  if (!o) throw new Error(`no outlook ${id}`);
  return o;
};
const yearOf = (day: number) => Number(isoOf(day).slice(0, 4));

describe('buildOutlooks', () => {
  it('exports the rate constants', () => {
    expect([RATE_FIRST_MONTH, RATE_STEP_MONTHS, RATE_READ_AHEAD_MONTHS, REPORT_LAST_YEAR]).toEqual([
      25, 48, 24, 2045
    ]);
  });

  it('orders the outlooks today-holds, controller-low, tariffs-end', () => {
    expect(set.outlooks.map((o) => o.id)).toEqual(['today-holds', 'controller-low', 'tariffs-end']);
  });

  it('controller-low: ten value changes from month 25 to 457', () => {
    const low = byId(set, 'controller-low');
    expect(low.changes.map((c) => c.what)).toEqual(Array(10).fill('value'));
    expect(low.changes.map((c) => monthOfDay(asOf, c.from))).toEqual([
      25, 73, 121, 169, 217, 265, 313, 361, 409, 457
    ]);
    expect(low.changes.every((c, i) => c.from === monthFirstDay(asOf, 25 + 48 * i))).toBe(true);
    expect(low.changes[0].to).toBeCloseTo(Math.pow(1.018, 4), 12);
    expect(low.changes[9].to).toBeCloseTo(Math.pow(1.018, 40), 12);
  });

  it('controller-low: tier 3 from the Controller, size and date', () => {
    const src = file().sources.controller;
    for (const c of byId(set, 'controller-low').changes) {
      expect(c.size.tier).toBe(3);
      expect(c.date.tier).toBe(3);
      expect(c.size.sources).toEqual([{ label: src.label, url: src.url }]);
      expect(c.date.sources).toEqual([{ label: src.label, url: src.url }]);
      expect(c.size.method).toContain('1.8%');
      expect(c.date.method).toBe(
        "one change every 48 model months from month 25, at the path's value 24 months on"
      );
    }
  });

  it('tariffs-end: the same ten and materials to 0.943396 on 2028-01-28', () => {
    const t = byId(set, 'tariffs-end');
    const m = t.changes.filter((c) => c.what === 'materials');
    expect(m).toHaveLength(1);
    expect(isoOf(m[0].from)).toBe('2028-01-28');
    expect(m[0].to).toBeCloseTo(0.943396, 6);
    expect(m[0].to).toBe(1 / 1.06);
    expect(m[0].size.tier).toBe(3);
    expect(m[0].size.sources[0].label).toBe(file().sources.cushman.label);
    expect(m[0].date.tier).toBe(4);
    expect(m[0].date.label).toContain("owner's assumption");
    expect(new Set(t.changes.map((c) => c.from)).size).toBe(11);
    expect(t.changes.filter((c) => c.what === 'value')).toEqual(
      byId(set, 'controller-low').changes
    );
  });

  it('sorts changes by day, then by what', () => {
    for (const o of set.outlooks) {
      const sorted = [...o.changes].sort((a, b) => a.from - b.from || a.what.localeCompare(b.what));
      expect(o.changes).toEqual(sorted);
    }
  });

  it('today-holds: one residual change to 1 on month 1, tier 4 both', () => {
    const h = byId(set, 'today-holds');
    const entry = file().outlooks.find((o: Loose) => o.id === 'today-holds');
    expect(h.label).toBe(entry.label);
    expect(h.line).toBe(entry.line);
    expect(h.changes).toHaveLength(1);
    const [c] = h.changes;
    expect(c).toMatchObject({ what: 'residual', from: monthFirstDay(asOf, 1), to: 1 });
    expect(monthFirstDay(asOf, 1)).toBe(asOf + 1);
    expect(c.size.tier).toBe(4);
    expect(c.date.tier).toBe(4);
    expect(c.size.label).toBe(entry.holdResidual.label);
    expect(c.date.label).toBe(entry.holdResidual.label);
  });

  it('dates every change on the first day of a model month after the dataset date', () => {
    for (const o of set.outlooks) {
      for (const c of o.changes) {
        const m = monthOfDay(asOf, c.from);
        expect(m).toBeGreaterThanOrEqual(1);
        expect(c.from).toBe(monthFirstDay(asOf, m));
      }
    }
  });

  it('sizes every part or value change at tier 3 or better; no labour; residual only today-holds', () => {
    for (const o of set.outlooks) {
      for (const c of o.changes) {
        expect(c.what).not.toBe('labour');
        if (c.what !== 'residual') expect(c.size.tier).toBeLessThanOrEqual(3);
        if (c.what === 'residual') expect(o.id).toBe('today-holds');
      }
    }
  });

  it('labels a value change by its read day: the source to 2045, pastReportLabel after', () => {
    const f = file();
    const changes = byId(set, 'controller-low').changes;
    for (const c of changes) {
      const m = monthOfDay(asOf, c.from);
      const read = monthFirstDay(asOf, m + 24);
      expect(c.size.label).toBe(
        yearOf(read) <= 2045 ? f.sources.controller.label : f.pastReportLabel
      );
    }
    const m217 = changes[4];
    // monthFirstDay(2026-11-27, 217) is 2044-11-27; its read day, month 241, is 2046-11-27.
    expect(isoOf(m217.from)).toBe('2044-11-27');
    expect(isoOf(monthFirstDay(asOf, 241))).toBe('2046-11-27');
    expect(m217.size.label).toBe(f.pastReportLabel);
    expect(changes[3].size.label).toBe(f.sources.controller.label);
  });

  it('defaults to controller-low live and today-holds in the fixture, same outlooks', () => {
    const fixture = buildOutlooks(file(), { asOf, parts, fixture: true });
    expect(set.default).toBe('controller-low');
    expect(fixture.default).toBe('today-holds');
    expect(fixture.outlooks).toEqual(set.outlooks);
  });

  it('absent input gives only today-holds, the default, equal to the file entry, on both profiles', () => {
    for (const fixture of [true, false]) {
      const s = buildOutlooks(undefined, { asOf, parts: NEUTRAL_COST_PARTS, fixture });
      expect(s.default).toBe('today-holds');
      expect(s.outlooks).toEqual([byId(set, 'today-holds')]);
    }
  });

  it('passes parseCalibration on the four parts', () => {
    const cal = miniCalibration as unknown as Calibration;
    const s = live(file(), cal.asOf);
    const choice = { ...cal.choice, parts } as Loose;
    expect(parseCalibration({ ...cal, choice, outlooks: s }).outlooks).toEqual(s);
  });

  it('keeps every line to 120 characters', () => {
    for (const o of set.outlooks) expect(o.line.length).toBeLessThanOrEqual(120);
  });

  it('dataset date 2026-01-31: model-month days, materials on the first model month from 2028-01-01', () => {
    const at = dayOf(2026, 1, 31);
    const s = live(file(), at);
    for (const o of s.outlooks) {
      for (const c of o.changes) expect(c.from).toBe(monthFirstDay(at, monthOfDay(at, c.from)));
    }
    const [mat] = byId(s, 'tariffs-end').changes.filter((c) => c.what === 'materials');
    const on = dayOf(2028, 1, 1);
    const m = monthOfDay(at, mat.from);
    expect(mat.from).toBeGreaterThanOrEqual(on);
    expect(monthFirstDay(at, m - 1)).toBeLessThan(on);
    expect(byId(s, 'controller-low').changes.map((c) => monthOfDay(at, c.from))).toEqual([
      25, 73, 121, 169, 217, 265, 313, 361, 409, 457
    ]);
  });

  it('calendarChangeDay: the first model month starting on or after the date', () => {
    expect(isoOf(calendarChangeDay(asOf, dayOf(2028, 1, 1)))).toBe('2028-01-28');
    const first = monthFirstDay(asOf, 3);
    expect(calendarChangeDay(asOf, first)).toBe(first);
    expect(calendarChangeDay(asOf, first + 1)).toBe(monthFirstDay(asOf, 4));
  });

  it('refuses a part not in the cost parts, naming the outlook and the part', () => {
    const run = () => buildOutlooks(file(), { asOf, parts: NEUTRAL_COST_PARTS, fixture: false });
    expect(run).toThrow(CalibrationError);
    expect(run).toThrow(/tariffs-end.*materials/);
  });

  it('refuses a calendar date at or before the dataset date', () => {
    for (const on of ['2026-11-01', '2026-11-27']) {
      const f = file();
      f.outlooks[2].parts[0].on = on;
      expect(() => live(f)).toThrow(CalibrationError);
      expect(() => live(f)).toThrow(/tariffs-end/);
    }
  });

  it('refuses a multiple outside 0.25 to 4', () => {
    const f = file();
    f.outlooks[2].parts[0].rise = 3.5;
    expect(() => live(f)).toThrow(CalibrationError);
    expect(() => live(f)).toThrow(/tariffs-end/);
  });

  it('refuses more than 12 distinct days', () => {
    const f = file();
    const p = f.outlooks[2].parts[0];
    f.outlooks[2].parts.push({ ...p, what: 'city-fees', on: '2029-03-01' });
    f.outlooks[2].parts.push({ ...p, what: 'soft-costs', on: '2030-03-01' });
    expect(() => live(f)).toThrow(CalibrationError);
    expect(() => live(f)).toThrow(/tariffs-end.*12/);
  });

  it('refuses more than 24 changes', () => {
    const f = file();
    const p = f.outlooks[2].parts[0];
    // 10 value changes plus 15 parts on one day: 25 changes on 11 days.
    f.outlooks[2].parts = Array.from({ length: 15 }, () => ({ ...p }));
    expect(() => live(f)).toThrow(CalibrationError);
    expect(() => live(f)).toThrow(/tariffs-end.*24/);
  });

  it('chart value paths are task 3', () => {
    const f = file();
    f.outlooks.push({
      id: 'controller-high',
      label: 'Controller, high growth',
      line: 'Values follow the chart.',
      value: {
        kind: 'chart',
        years: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [2025 + i, 100])),
        method: 'read from the chart',
        cite: { source: 'controller', locator: 'slide 16' }
      }
    });
    expect(() => live(f)).toThrow('not implemented: controller-high');
  });
});
