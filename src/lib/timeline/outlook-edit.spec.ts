import { describe, expect, it } from 'vitest';
import { dayFromUtc } from '$lib/fzp/time';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import {
  addCustomRow,
  chooseOutlook,
  customWorld,
  editWhats,
  fromOfMonth,
  monthValueOf,
  multipleOf,
  percentOf
} from './outlook-view';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import { worldWhats, type CustomChange, type WorldSetting } from './world-setting';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const named = (outlook: string): WorldSetting => ({ kind: 'named', outlook });
const w1 = named('tariffs-end');
const earlier: CustomChange = { what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 };
const later: CustomChange = { what: 'labour', from: dayFromUtc(2029, 2, 28), to: 1.1 };

describe('outlook editing', () => {
  it('chooses an outlook', () => {
    expect(chooseOutlook(cal, ASOF_2026, w1, 'controller-low')).toBeUndefined();
    expect(chooseOutlook(cal, ASOF_2026, undefined, 'tariffs-end')).toEqual(named('tariffs-end'));
    expect(chooseOutlook(cal, ASOF_2026, w1, 'custom')).toEqual({
      kind: 'custom',
      changes: [{ what: 'materials', from: dayFromUtc(2028, 1, 28), to: 0.94 }]
    });
    const own: WorldSetting = { kind: 'custom', changes: [earlier] };
    expect(chooseOutlook(cal, ASOF_2026, own, 'custom')).toBe(own);
  });

  it('lists what can change', () => {
    expect(editWhats(cal).map((e) => e.label)).toEqual([
      'Materials',
      'Labour',
      'City fees',
      'Soft costs',
      'Home values',
      "Today's slowdown"
    ]);
    expect(editWhats(cal).map((e) => [e.min, e.max])).toEqual([
      [-75, 300],
      [-75, 300],
      [-75, 300],
      [-75, 300],
      [-75, 300],
      [0, 200]
    ]);
  });

  it('turns percents into multiples and back', () => {
    expect(['-75', '300', '-76', '6.5', ''].map((p) => multipleOf('materials', p))).toEqual([
      0.25,
      4,
      null,
      null,
      null
    ]);
    expect(['0', '200', '201'].map((p) => multipleOf('residual', p))).toEqual([0, 2, null]);
    expect([percentOf('materials', 0.94), percentOf('residual', 0.5)]).toEqual([-6, 50]);
  });

  it('maps months to model days', () => {
    expect(fromOfMonth(ASOF_2026, '2028-01')).toBe(dayFromUtc(2028, 1, 28));
    expect(fromOfMonth(ASOF_2026, '2026-10')).toBeNull();
    expect(fromOfMonth(ASOF_2026, '2090-01')).toBeNull();
    expect(monthValueOf(dayFromUtc(2028, 1, 28))).toBe('2028-01');
  });

  it('builds a custom world', () => {
    expect(customWorld([])).toEqual({ ok: true, world: undefined });
    expect(customWorld([later, earlier])).toEqual({
      ok: true,
      world: { kind: 'custom', changes: [earlier, later] }
    });
    expect(customWorld([earlier, earlier]).ok).toBe(false);
    const bad = customWorld([{ ...earlier, to: 9 }]);
    expect(bad.ok).toBe(false);
    expect(bad.ok === false && bad.message).not.toMatch(/world|changes\[/);
  });

  it('adds a row until the limits', () => {
    const whats = worldWhats(cal);
    expect(addCustomRow(cal, ASOF_2026, [earlier])).toEqual([
      earlier,
      { what: 'labour', from: earlier.from, to: 1 }
    ]);
    const full = whats.map((what) => ({ what, from: earlier.from, to: 1 }));
    const next = addCustomRow(cal, ASOF_2026, full);
    expect(next?.at(-1)?.what).toBe('materials');
    expect(next?.at(-1)?.from).toBeGreaterThan(earlier.from);
    const twentyFour = Array.from({ length: 24 }, (_, i) => ({
      what: whats[i % whats.length],
      from: dayFromUtc(2028, 1, 28),
      to: 1
    }));
    const twelveDays = Array.from({ length: 12 }, (_, i) =>
      i < 11 ? [{ what: whats[0], from: dayFromUtc(2027 + i, 1, 28), to: 1 }] : []
    )
      .flat()
      .concat(whats.map((what) => ({ what, from: dayFromUtc(2038, 1, 28), to: 1 })));
    expect(addCustomRow(cal, ASOF_2026, twentyFour)).toBeNull();
    expect(addCustomRow(cal, ASOF_2026, twelveDays)).toBeNull();
  });
});
