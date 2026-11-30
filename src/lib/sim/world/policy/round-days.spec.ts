import { describe, expect, it } from 'vitest';
import type { RoundProgramme } from '$lib/timelapse/types';
import { dayOf } from '$lib/sim/world/dates';
import { monthOfDay } from '$lib/sim/world/months';
import { miniRoundsModel } from '../fixtures/money-mini';
import { capOn, oddsOf, roundDays } from './round-days';

const asOf = 20742; // 16 October 2026

function prog(over: Partial<RoundProgramme>): RoundProgramme {
  return { ...miniRoundsModel().programmes[0]!, ...over };
}

describe('the round calendar', () => {
  it('gives the recorded days in the month', () => {
    const p = prog({ recorded: [dayOf(2026, 11, 3), dayOf(2026, 12, 1)], yearly: [] });
    expect(roundDays(p, asOf, monthOfDay(asOf, dayOf(2026, 11, 3)))).toEqual([dayOf(2026, 11, 3)]);
    expect(roundDays(p, asOf, monthOfDay(asOf, dayOf(2026, 12, 1)))).toEqual([dayOf(2026, 12, 1)]);
  });
  it('holds yearly days only after the last recorded day', () => {
    const p = prog({ recorded: [dayOf(2027, 6, 1)], yearly: [{ month: 3, day: 15 }] });
    expect(roundDays(p, asOf, monthOfDay(asOf, dayOf(2027, 3, 15)))).toEqual([]);
    expect(roundDays(p, asOf, monthOfDay(asOf, dayOf(2028, 3, 15)))).toEqual([dayOf(2028, 3, 15)]);
  });
  it('gives no day on or before the dataset date', () => {
    const p = prog({ recorded: [asOf], yearly: [{ month: 10, day: 16 }] });
    expect(roundDays(p, asOf, 1)).toEqual([]);
    expect(roundDays(p, asOf, monthOfDay(asOf, dayOf(2027, 10, 16)))).toEqual([
      dayOf(2027, 10, 16)
    ]);
  });
  it('puts a yearly 29 February on 28 February in a year without it', () => {
    const p = prog({ recorded: [], yearly: [{ month: 2, day: 29 }] });
    expect(roundDays(p, asOf, monthOfDay(asOf, dayOf(2027, 2, 28)))).toEqual([dayOf(2027, 2, 28)]);
    expect(roundDays(p, asOf, monthOfDay(asOf, dayOf(2028, 2, 29)))).toEqual([dayOf(2028, 2, 29)]);
  });
  it('oddsOf at its edges', () => {
    expect(oddsOf(prog({ odds: { awarded: 3, decided: 4 } }), 1)).toBe(0.75);
    expect(oddsOf(prog({ odds: { awarded: 3, decided: 4 } }), 0.1)).toBeCloseTo(0.075, 12);
    expect(oddsOf(prog({ odds: { awarded: 3, decided: 4 } }), 2)).toBe(1);
    expect(oddsOf(prog({ odds: { awarded: 0, decided: 0 } }), 5)).toBe(0);
    expect(oddsOf(prog({ odds: { awarded: 3, decided: 4 } }), 0)).toBe(0);
  });
  it('capOn takes the last entry on or before the day', () => {
    const d1 = dayOf(2026, 12, 1);
    const d2 = dayOf(2028, 1, 1);
    const d3 = dayOf(2030, 1, 1);
    const p = prog({
      caps: [
        { from: d1, dollars: 30_000_000 },
        { from: d2, dollars: null },
        { from: d3, dollars: 40_000_000 }
      ]
    });
    expect([capOn(p, d1 - 1), capOn(p, d1), capOn(p, d2), capOn(p, d3 + 5)]).toEqual([
      null,
      30_000_000,
      null,
      40_000_000
    ]);
    expect(capOn(prog({ caps: [] }), d1)).toBeNull();
  });
});
