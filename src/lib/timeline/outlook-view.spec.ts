import { describe, expect, it } from 'vitest';
import { OPEN_LIMITS } from '$lib/game/limits';
import { dayFromUtc } from '$lib/fzp/time';
import { todayHolds } from '$lib/sim/choice/types';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { monthFirstDay } from '$lib/sim/world/months';
import { parseCalibration } from '$lib/timelapse/model';
import {
  fadeText,
  outlookChangeText,
  outlookEditable,
  outlookMarks,
  outlookViewOf,
  whatLabel,
  worldInPlay
} from './outlook-view';
import { ASOF_2026, outlookCalibration } from './test/outlooks';
import type { WorldSetting } from './world-setting';

const mini = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal = outlookCalibration({ ...mini, asOf: ASOF_2026 });
const named = (outlook: string): WorldSetting => ({ kind: 'named', outlook });
const jan = dayFromUtc(2028, 1, 28);
const rounds = { ...OPEN_LIMITS, open: false, whole: false };

describe('outlookViewOf', () => {
  it('shows the default with its lines, fade and choices', () => {
    const v = outlookViewOf(cal, ASOF_2026, undefined, true);
    expect(v.id).toBe('controller-low');
    expect(v.lines.map((l) => l.text)).toEqual([
      'Home values 7% higher from Nov 2028',
      'Home values 15% higher from Nov 2032'
    ]);
    expect(v.fade).toBe("Today's slowdown halves about every 2 years");
    expect(v.choices.map((c) => c.label)).toEqual([
      todayHolds(ASOF_2026).label,
      'Controller, low growth (default)',
      'Tariffs end',
      'Controller, high growth',
      'Custom'
    ]);
    const ro = outlookViewOf(cal, ASOF_2026, undefined, false);
    expect(ro.choices.map((c) => c.id)).not.toContain('custom');
    expect(ro.editable).toBe(false);
  });

  it('shows a named outlook, and the default for an unknown id', () => {
    const t = outlookViewOf(cal, ASOF_2026, named('tariffs-end'), false);
    expect(t.lines[0]).toMatchObject({
      text: 'Materials 6% lower from Jan 2028',
      from: jan,
      size: { tier: 3, label: 'Industry tariff study' },
      date: { tier: 4 }
    });
    expect(outlookViewOf(cal, ASOF_2026, named('nope'), false).id).toBe('controller-low');
    const h = outlookViewOf(cal, ASOF_2026, named('controller-high'), false);
    expect(h.lines.map((l) => l.text)).toContain("Today's slowdown ended from Nov 2031");
    expect(h.fade).toBeNull();
    expect(outlookViewOf(cal, ASOF_2026, named('today-holds'), false).lines[0].text).toBe(
      "Today's slowdown held"
    );
  });

  it('shows a custom world with unsourced lines in ascending order', () => {
    const c = outlookViewOf(
      cal,
      ASOF_2026,
      {
        kind: 'custom',
        changes: [
          { what: 'value', from: jan + 400, to: 0.9 },
          { what: 'labour', from: jan, to: 1.1 }
        ]
      },
      true
    );
    expect([c.id, c.label]).toEqual(['custom', 'Custom']);
    expect(c.lines[0]).toMatchObject({
      text: 'Labour 10% higher from Jan 2028',
      size: null,
      date: null
    });
    expect(c.lines.map((l) => l.what)).toEqual(['labour', 'value']);
  });

  it('shows no change without outlooks', () => {
    const none = outlookViewOf(
      outlookCalibration(mini, { outlooks: null }),
      mini.asOf,
      undefined,
      false
    );
    expect([none.id, none.lines, none.choices]).toEqual(['none', [], []]);
  });

  it('has no fade without a market', () => {
    const noMarket = { ...cal, market: undefined };
    expect(outlookViewOf(noMarket, ASOF_2026, undefined, true).fade).toBeNull();
  });
});

describe('the outlook words', () => {
  it('fadeText reads the yearly persistence', () => {
    expect([fadeText(0.7), fadeText(0.5), fadeText(1), fadeText(0)]).toEqual([
      "Today's slowdown halves about every 2 years",
      "Today's slowdown halves about every year",
      "Today's slowdown is held",
      "Today's slowdown ends after a year"
    ]);
  });

  it('outlookChangeText reads a part, the value and the residual', () => {
    expect(outlookChangeText(cal, 'residual', jan, 0.5)).toBe(
      "Today's slowdown at 50% from Jan 2028"
    );
    expect(outlookChangeText(cal, 'materials', jan, 1.004)).toBe(
      'Materials unchanged from Jan 2028'
    );
    expect(outlookChangeText(cal, 'value', jan, 0.9)).toBe('Home values 10% lower from Jan 2028');
  });

  it('whatLabel uses the dataset label, then the id', () => {
    expect([whatLabel(cal, 'value'), whatLabel(cal, 'residual')]).toEqual([
      'Home values',
      "Today's slowdown"
    ]);
    expect(whatLabel(cal, 'city-fees')).toBe('City fees');
    expect(whatLabel(cal, 'mystery')).toBe('mystery');
  });

  it('outlookMarks lists the distinct line days', () => {
    const h = outlookViewOf(cal, ASOF_2026, named('controller-high'), false);
    expect(outlookMarks(h)).toEqual([monthFirstDay(ASOF_2026, 25), monthFirstDay(ASOF_2026, 61)]);
  });
});

describe('the play rules', () => {
  it('worldInPlay and outlookEditable follow the limits', () => {
    expect([
      worldInPlay(named('tariffs-end'), OPEN_LIMITS),
      worldInPlay(named('tariffs-end'), rounds)
    ]).toEqual([named('tariffs-end'), undefined]);
    expect([
      outlookEditable(false, OPEN_LIMITS),
      outlookEditable(true, OPEN_LIMITS),
      outlookEditable(false, rounds)
    ]).toEqual([true, false, false]);
  });
});
