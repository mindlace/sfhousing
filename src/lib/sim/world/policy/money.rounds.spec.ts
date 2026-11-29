import { describe, expect, it } from 'vitest';
import { miniFinance } from '$lib/sim/world/fixtures/money-mini';
import type { SimInput } from '$lib/sim/world/input/types';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { Day } from '$lib/timelapse/time';
import type { RoundProgramme } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import { AHSC, CITY_BOND, CITY_GR, FED, PROP1 } from '../money/test/rounds';
import { monthFirstDay, monthOfDay } from '../months';
import { inForceAt, moneyLeversOf } from './combine';
import { createMoneyTrack } from './money';
import { AS_OF, baselinePolicy, miniDoc } from './test/fixtures';

// The month's money frame under rounds (money-frame E6): baseline round pools, scale, closing and
// the frame id. Round days on miniFinance: PROP1 1 November, AHSC 1 June, FED 15 March and 15
// September.

type Finance = NonNullable<SimInput['finance']>;
const fin: Finance = miniFinance(AS_OF);

/** The frame and key of the month holding `day`, months stepped from 1 in order. */
function frameOn(doc: SimPolicy4, day: Day, finance: Finance = fin) {
  const t = createMoneyTrack(doc, { asOf: AS_OF, finance: structuredClone(finance) });
  const m = monthOfDay(AS_OF, day);
  let r = null;
  for (let k = 1; k <= m; k++)
    r = t.month(k, moneyLeversOf(inForceAt(doc, monthFirstDay(AS_OF, k))));
  expect(r).not.toBeNull();
  const { frame, key } = r!;
  return {
    key,
    frame: {
      ...frame,
      round: frame.round!,
      rounds: frame.rounds!,
      scale: frame.scale!,
      programmePool: frame.programmePool!,
      closing: frame.closing!
    }
  };
}

/** `fin` with the programme of `pool` changed by `over`. */
function withProgramme(pool: string, over: Partial<RoundProgramme>): Finance {
  const f = structuredClone(fin);
  const p = f.rounds!.programmes.find((x) => x.pool === pool)!;
  Object.assign(p, over);
  return f;
}
const withOdds = (pool: string, awarded: number, decided: number) =>
  withProgramme(pool, { odds: { awarded, decided } });
const withLead = (pool: string, leadDays: number) => withProgramme(pool, { leadDays });

/** FED and AHSC both on 1 June, PROP1 on 10 June, by their yearly days. */
const sameMonth: Finance = (() => {
  const f = structuredClone(fin);
  const set = (pool: string, month: number, day: number) =>
    (f.rounds!.programmes.find((x) => x.pool === pool)!.yearly = [{ month, day }]);
  set('federal-tax-credits', 6, 1);
  set('state-ahsc', 6, 1);
  set('state-prop-1-2026', 6, 10);
  return f;
})();

/** `fin` with a further setting `id` whose multiples are `{ 'state-ahsc': 1 }`. */
function withSetting(id: string): Finance {
  const f = structuredClone(fin);
  const list = f.rounds!.settings.list;
  list.push({ ...structuredClone(list[0]), id, multiples: { 'state-ahsc': 1 } });
  return f;
}

describe('the money frame under rounds', () => {
  it('a round pool has rounds and no arrivals; a balance pool the reverse', () => {
    const { frame } = frameOn(miniDoc(), dayOf(2026, 11, 1));
    expect(frame.rounds).toEqual([
      {
        pool: PROP1,
        pays: PROP1,
        day: dayOf(2026, 11, 1),
        leadDays: 90,
        closes: false,
        odds: 0.5,
        cap: 30_000_000,
        riders: []
      }
    ]);
    expect(frame.arrivals.every((a) => a.pool === CITY_GR || a.pool === CITY_BOND)).toBe(true);
    expect(
      frameOn(miniDoc(), AS_OF + 1)
        .frame.arrivals.map((a) => a.pool)
        .sort()
    ).toEqual([CITY_GR, CITY_BOND]);
    expect([...frame.round]).toEqual([1, 1, 1, 1, 1, 0, 0]);
    expect([...frame.programmePool]).toEqual([0, 1, 2, 3, 2, -1, -1]);
    expect('lapses' in frame || 'rosterHomes' in frame).toBe(false);
  });

  it('a pool switched off, or scaled to 0, holds no round', () => {
    const scaled = miniDoc(
      baselinePolicy('b', [{ pool: 'state-ahsc', from: AS_OF + 1, scale: 0 }])
    );
    expect(frameOn(scaled, dayOf(2026, 6, 1)).frame.rounds.map((r) => r.pool)).not.toContain(AHSC);
    const offIn = { ...fin, off: [{ pool: 'state-ahsc', from: AS_OF, to: null }] };
    expect(frameOn(miniDoc(), dayOf(2026, 6, 1), offIn).frame.rounds).toEqual([]);
  });

  it('a scale of 2 on odds of 0.6 gives 1', () => {
    // AHSC's odds 3 of 5
    const doc = miniDoc(baselinePolicy('b', [{ pool: 'state-ahsc', from: AS_OF + 1, scale: 2 }]));
    expect(frameOn(doc, dayOf(2026, 6, 1), withOdds('state-ahsc', 3, 5)).frame.rounds[0].odds).toBe(
      1
    );
  });

  it('the state scale entry reaches every State round pool', () => {
    const doc = miniDoc(baselinePolicy('b', [{ pool: 'state', from: AS_OF + 1, scale: 0.5 }]));
    const { frame } = frameOn(doc, dayOf(2026, 11, 1));
    expect([...frame.scale]).toEqual([1, 0.5, 0.5, 0.5, 0.5, 1, 1]);
    expect(frame.rounds[0].odds).toBe(0.25);
  });

  it("the setting's multiple: crunch-2021 gives the bond round a tenth", () => {
    const r = frameOn(miniDoc(), dayOf(2027, 3, 15), { ...fin, roundSetting: 'crunch-2021' }).frame
      .rounds;
    expect(r.find((x) => x.pool === FED)!.odds).toBeCloseTo(0.075, 12);
  });

  it("a round entry's leadDays equals its programme's", () => {
    expect(
      frameOn(miniDoc(), dayOf(2026, 6, 1), withLead('state-ahsc', 120)).frame.rounds[0].leadDays
    ).toBe(120);
  });

  it('rounds are ascending by day then pool', () => {
    // FED and AHSC both on 1 June, and PROP1 on 10 June (model month 3 runs 15 May to 14 June
    // 2026), by overridden yearly days
    expect(
      frameOn(miniDoc(), dayOf(2026, 6, 1), sameMonth).frame.rounds.map((r) => [r.day, r.pool])
    ).toEqual([
      [dayOf(2026, 6, 1), FED],
      [dayOf(2026, 6, 1), AHSC],
      [dayOf(2026, 6, 10), PROP1]
    ]);
  });

  it('closing: the bond pool with no round; empty when it pays nothing; the pays of a closing round', () => {
    expect(frameOn(miniDoc(), dayOf(2026, 11, 1)).frame.closing).toEqual([FED]);
    const zero = miniDoc(
      baselinePolicy('b', [{ pool: 'federal-tax-credits', from: AS_OF + 1, scale: 0 }])
    );
    expect(frameOn(zero, dayOf(2026, 11, 1)).frame.closing).toEqual([]);
    const { frame } = frameOn(miniDoc(), dayOf(2026, 9, 15));
    expect(frame.closing).toEqual([frame.rounds.find((r) => r.closes)!.pays]);
  });

  it("the id: same across arrivals, round days and a balance pool's scale; not across a round pool's multiple or scale", () => {
    // month 12 holds the city pools' arrivals of 15 March 2027 and FED's round of that day; month
    // 11 neither
    const city = miniDoc(
      baselinePolicy('b', [{ pool: 'city-general', from: monthFirstDay(AS_OF, 12), scale: 2 }])
    );
    const k = (doc: SimPolicy4, m: number) => frameOn(doc, monthFirstDay(AS_OF, m)).key;
    expect(frameOn(city, monthFirstDay(AS_OF, 12)).frame.arrivals.length).toBeGreaterThan(0);
    expect(frameOn(city, monthFirstDay(AS_OF, 11)).frame.arrivals).toEqual([]);
    expect(k(city, 12)).toBe(k(city, 11));
    const ahsc = miniDoc(
      baselinePolicy('b', [{ pool: 'state-ahsc', from: monthFirstDay(AS_OF, 12), scale: 2 }])
    );
    expect(k(ahsc, 12)).not.toBe(k(ahsc, 11));
  });

  it("a changed setting in the input changes the id of every frame in which it changes a round pool's multiple", () => {
    // a third setting 'ahsc-one' with multiples { 'state-ahsc': 1 } changes no multiple
    const keys = (setting: string) =>
      Array.from(
        { length: 24 },
        (_, k) =>
          frameOn(miniDoc(), monthFirstDay(AS_OF, k + 1), {
            ...withSetting('ahsc-one'),
            roundSetting: setting
          }).key
      );
    const today = keys('today-holds');
    keys('crunch-2021').forEach((k, i) => expect(k).not.toBe(today[i]));
    expect(keys('ahsc-one')).toEqual(today);
  });
});
