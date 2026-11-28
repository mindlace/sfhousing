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
  calendarChangeDay,
  chartGrowthTo2030,
  chartPathAt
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

  it('orders the outlooks today-holds, controller-low, controller-high, tariffs-end', () => {
    expect(set.outlooks.map((o) => o.id)).toEqual([
      'today-holds',
      'controller-low',
      'controller-high',
      'tariffs-end'
    ]);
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
      f.outlooks[3].parts[0].on = on;
      expect(() => live(f)).toThrow(CalibrationError);
      expect(() => live(f)).toThrow(/tariffs-end/);
    }
  });

  it('refuses a multiple outside 0.25 to 4', () => {
    const f = file();
    f.outlooks[3].parts[0].rise = 3.5;
    expect(() => live(f)).toThrow(CalibrationError);
    expect(() => live(f)).toThrow(/tariffs-end/);
  });

  it('refuses more than 12 distinct days', () => {
    const f = file();
    const p = f.outlooks[3].parts[0];
    f.outlooks[3].parts.push({ ...p, what: 'city-fees', on: '2029-03-01' });
    f.outlooks[3].parts.push({ ...p, what: 'soft-costs', on: '2030-03-01' });
    expect(() => live(f)).toThrow(CalibrationError);
    expect(() => live(f)).toThrow(/tariffs-end.*12/);
  });

  it('refuses more than 24 changes', () => {
    const f = file();
    const p = f.outlooks[3].parts[0];
    // 10 value changes plus 15 parts on one day: 25 changes on 11 days.
    f.outlooks[3].parts = Array.from({ length: 15 }, () => ({ ...p }));
    expect(() => live(f)).toThrow(CalibrationError);
    expect(() => live(f)).toThrow(/tariffs-end.*24/);
  });

  it('the Controller source equals market.json source', () => {
    const market = JSON.parse(
      readFileSync(new URL('../../enrichment/market.json', import.meta.url), 'utf8')
    );
    const src = file().sources.controller;
    expect({ label: src.label, url: src.url, retrieved: src.retrieved }).toEqual({
      label: market.source.label,
      url: market.source.url,
      retrieved: market.source.retrieved
    });
  });
});

const chartEntry = () => file().outlooks.find((o: Loose) => o.id === 'controller-high');
const years = (): Record<string, number> => chartEntry().value.years;

describe('chartPathAt', () => {
  const v = years();
  const july = (y: number) => dayOf(y, 7, 1);

  it("returns a charted year's value on its 1 July", () => {
    for (const y of [2025, 2030, 2037, 2043]) {
      expect(chartPathAt(v, 2043, july(y))).toBeCloseTo(v[y], 10);
    }
  });

  it('returns the geometric mean halfway in days between two 1 Julys', () => {
    const mid = (july(2031) + july(2032)) / 2;
    expect(Number.isInteger(mid)).toBe(true);
    expect(chartPathAt(v, 2043, mid)).toBeCloseTo(Math.sqrt(v[2031] * v[2032]), 10);
  });

  it("continues at the last five years' rate after 1 July of lastYear", () => {
    const rate = Math.pow(v[2043] / v[2038], 1 / 5);
    for (const days of [1, 400, 8000]) {
      expect(chartPathAt(v, 2043, july(2043) + days)).toBeCloseTo(
        v[2043] * Math.pow(rate, days / 365.25),
        9
      );
    }
  });

  it('uses the 2025 to 2026 rate before 1 July 2025', () => {
    const d = dayOf(2025, 1, 1);
    const share = (d - july(2025)) / (july(2026) - july(2025));
    expect(chartPathAt(v, 2043, d)).toBeCloseTo(v[2025] * Math.pow(v[2026] / v[2025], share), 10);
  });

  it('chartGrowthTo2030 is the yearly rate from 2025 to 2030', () => {
    expect(chartGrowthTo2030(v)).toBeCloseTo(Math.pow(v[2030] / v[2025], 1 / 5) - 1, 12);
    expect(chartGrowthTo2030(v)).toBeGreaterThan(0.1);
  });
});

describe('controller-high', () => {
  const v = years();
  const high = byId(set, 'controller-high');

  it('the committed chart: 2025 to 2043, lastYear 2043, cited on slides 12, 15 and 16', () => {
    const e = chartEntry();
    expect(Object.keys(e.value.years)).toEqual(
      Array.from({ length: 19 }, (_, i) => String(2025 + i))
    );
    expect(e.value.lastYear).toBe(2043);
    expect(e.value.cite).toMatchObject({ source: 'controller', locator: 'slides 12, 15 and 16' });
    expect(e.label).toBe('Controller, high growth');
  });

  it('ten value changes on months 25 to 457, each the path at its read day over the dataset date', () => {
    expect(high.changes.map((c) => c.what)).toEqual(Array(10).fill('value'));
    expect(high.changes.map((c) => monthOfDay(asOf, c.from))).toEqual([
      25, 73, 121, 169, 217, 265, 313, 361, 409, 457
    ]);
    high.changes.forEach((c, i) => {
      const m = 25 + 48 * i;
      expect(c.from).toBe(monthFirstDay(asOf, m));
      const read = monthFirstDay(asOf, m + 24);
      expect(c.to).toBeCloseTo(
        Math.min(4, chartPathAt(v, 2043, read) / chartPathAt(v, 2043, asOf)),
        12
      );
    });
  });

  it("labels by read day: the Controller's to 1 July 2043, pastChartLabel after, tier 3", () => {
    const f = file();
    const labels = high.changes.map((c) => {
      const read = monthFirstDay(asOf, monthOfDay(asOf, c.from) + 24);
      expect(c.size.tier).toBe(3);
      const base = read <= dayOf(2043, 7, 1) ? f.sources.controller.label : f.pastChartLabel;
      expect(c.size.label).toBe(c.to === 4 ? `${base}; path held at 4, K2's limit` : base);
      return base;
    });
    expect(labels).toContain(f.sources.controller.label);
    expect(labels).toContain(f.pastChartLabel);
  });

  it("shares controller-low's date provenance", () => {
    const low = byId(set, 'controller-low');
    high.changes.forEach((c, i) => expect(c.date).toEqual(low.changes[i].date));
  });

  it('writes a change past 4 at 4, its size label ending "; path held at 4, K2\'s limit"', () => {
    const f = file();
    const e = f.outlooks.find((o: Loose) => o.id === 'controller-high');
    e.value.years = Object.fromEntries(
      Array.from({ length: 19 }, (_, i) => [
        2025 + i,
        Math.round(77.2 * Math.pow(1.12, i) * 10) / 10
      ])
    );
    const o = byId(live(f), 'controller-high');
    const held = o.changes.filter((c) => c.to === 4);
    expect(held.length).toBeGreaterThan(0);
    for (const c of held) expect(c.size.label.endsWith("; path held at 4, K2's limit")).toBe(true);
    for (const c of o.changes.filter((x) => x.to < 4)) {
      expect(c.size.label).not.toContain('held at 4');
    }
  });

  it('is left out, without a throw, when 2025 to 2030 growth is 10% a year or less', () => {
    const f = file();
    const e = f.outlooks.find((o: Loose) => o.id === 'controller-high');
    e.value.years = Object.fromEntries(
      Array.from({ length: 19 }, (_, i) => [
        2025 + i,
        Math.round(77.2 * Math.pow(1.09, i) * 10) / 10
      ])
    );
    expect(chartGrowthTo2030(e.value.years)).toBeLessThanOrEqual(0.1);
    const s = live(f);
    expect(s.outlooks.map((o) => o.id)).toEqual(['today-holds', 'controller-low', 'tariffs-end']);
  });

  it('has no part and no residual change', () => {
    expect(high.changes.every((c) => c.what === 'value')).toBe(true);
  });
});
