import { describe, expect, it } from 'vitest';
import { miniFinance } from '$lib/sim/world/fixtures/money-mini';
import type { SimInput } from '$lib/sim/world/input/types';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { Day } from '$lib/timelapse/time';
import type { Inflow, Pool, PoolKind, Programme, RoundProgramme } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import type { FrameRound } from './frame';
import { AHSC, CITY_BOND, CITY_GR, FED, MHP, PROP1, STC } from '../money/test/rounds';
import { monthFirstDay, monthOfDay } from '../months';
import { inForceAt, moneyLeversOf } from './combine';
import { createMoneyTrack, recordedYearly } from './money';
import { AS_OF, baselinePolicy, fundPolicy, miniDoc, off, type Months } from './test/fixtures';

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
      closing: frame.closing!,
      payer: frame.payer!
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

const yearly = (from: Day, dollars: number): Inflow => ({
  kind: 'yearly',
  from,
  to: null,
  dollarsPerYear: dollars
});
const once = (day: Day, dollars: number): Inflow => ({ kind: 'once', day, dollars });

/** A fund policy adding pool `id` of `kind` with one affordable grant on it. */
function addPool(
  id: string,
  kind: PoolKind,
  inflows: Inflow[],
  months?: Months,
  programme: Partial<Programme> = {}
) {
  const pool: Pool = {
    id,
    kind,
    label: id,
    inflows,
    debt: kind === 'goBond' ? { rate: 0.04, termYears: 30 } : null,
    leverage: 1
  };
  const grant: Programme = {
    id: `${id}-grant`,
    label: id,
    pool: id,
    reach: 'affordable',
    instrument: { kind: 'grant', share: 0.2 },
    from: 0,
    to: null,
    minHomes: 0,
    tiers: { veryLow: 0.3, low: 0.4, moderate: 0.2, aboveModerate: 0.1 },
    ...programme
  };
  return fundPolicy(id, id, pool, [grant], months);
}
const addState = (id: string, inflows: Inflow[], months?: Months) =>
  addPool(id, 'state', inflows, months);
const addFederal = (
  id: string,
  inflows: Inflow[],
  months?: Months,
  programme?: Partial<Programme>
) => addPool(id, 'federal', inflows, months, programme);
const addBalance = (id: string) => addPool(id, 'goBond', [yearly(AS_OF + 1, 20_000_000)]);

/** `fin` with the inflows of `pool` emptied. */
function noRecord(pool: string): Finance {
  const f = structuredClone(fin);
  f.pools.find((p) => p.id === pool)!.inflows = [];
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

  it('an added State pool has no round entry and moves its programme by its dollars', () => {
    const full = frameOn(
      miniDoc(addState('u-s', [yearly(AS_OF + 1, 20_000_000)])),
      dayOf(2026, 11, 1)
    ).frame;
    expect(full.rounds.map((r) => r.pool)).toEqual([PROP1]);
    expect(full.rounds[0].odds).toBe(1);
    expect([...full.round].slice(7)).toEqual([1]);
    expect(full.programmePool[7]).toBe(PROP1);
    const tenth = frameOn(
      miniDoc(addState('u-s', [yearly(AS_OF + 1, 2_000_000)])),
      dayOf(2026, 11, 1)
    ).frame;
    expect(tenth.rounds[0].odds).toBeCloseTo(0.55, 12);
    const twice = frameOn(
      miniDoc(addState('u-s', [yearly(AS_OF + 1, 40_000_000)])),
      dayOf(2026, 11, 1)
    ).frame;
    expect(twice.rounds[0].odds).toBe(1);
  });

  it('a round before the first inflow, or over twelve months after the last, is not moved', () => {
    const doc = miniDoc(addState('u-s', [once(dayOf(2027, 1, 10), 20_000_000)]));
    expect(frameOn(doc, dayOf(2026, 11, 1)).frame.rounds[0].odds).toBe(0.5);
    expect(frameOn(doc, dayOf(2027, 11, 1)).frame.rounds[0].odds).toBe(1);
    expect(frameOn(doc, dayOf(2028, 11, 1)).frame.rounds[0].odds).toBe(0.5);
  });

  it('an added pool whose policy has ended no longer funds a round', () => {
    const ends = monthOfDay(AS_OF, dayOf(2027, 6, 1));
    const doc = miniDoc(addState('u-s', [once(dayOf(2027, 1, 10), 20_000_000)], [[1, ends]]));
    expect(frameOn(doc, dayOf(2027, 11, 1)).frame.rounds[0].odds).toBe(0.5);
    expect(
      frameOn(miniDoc(off(addState('u-s', [yearly(AS_OF + 1, 20_000_000)]))), dayOf(2026, 11, 1))
        .frame.rounds[0].odds
    ).toBe(0.5);
  });

  it('with every baseline pool of the programme off, the added pool pays alone', () => {
    const doc = miniDoc(
      baselinePolicy('b', [
        { pool: 'state-mhp-general-fund-2026', from: AS_OF + 1, scale: 0 },
        { pool: 'state-prop-1-2026', from: AS_OF + 1, scale: 0 }
      ]),
      addState('u-s', [yearly(AS_OF + 1, 10_000_000)])
    );
    expect(frameOn(doc, dayOf(2026, 11, 1)).frame.rounds).toEqual([
      expect.objectContaining({ pool: PROP1, pays: 7, odds: 0.25 })
    ]);
  });

  it("u-renew-state-ahsc-1 moves state-ahsc's rounds and no other's", () => {
    const doc = miniDoc(
      addState('u-renew-state-ahsc-1', [yearly(AS_OF + 1, 20_000_000)]),
      addFederal('u-f', []),
      addBalance('u-c')
    );
    expect(frameOn(doc, dayOf(2027, 6, 1)).frame.rounds[0]).toMatchObject({ pool: AHSC, odds: 1 });
    expect(frameOn(doc, dayOf(2026, 11, 1)).frame.rounds[0]).toMatchObject({
      pool: PROP1,
      odds: 0.5
    });
    expect([...frameOn(doc, dayOf(2026, 11, 1)).frame.programmePool]).toEqual([
      0, 1, 2, 3, 2, -1, -1, 1, -1, -1
    ]);
  });

  it("an added State pool u-renew-state-ahsc-12 moves state-ahsc's rounds and no other's", () => {
    const doc = miniDoc(addState('u-renew-state-ahsc-12', [yearly(AS_OF + 1, 20_000_000)]));
    const june = dayOf(2027, 6, 1);
    expect(frameOn(doc, june).frame.rounds[0]).toMatchObject({ pool: AHSC, odds: 1 });
    expect(frameOn(miniDoc(), june).frame.rounds[0].odds).toBeLessThan(1);
    expect(frameOn(doc, dayOf(2026, 11, 1)).frame.rounds[0]).toMatchObject({
      pool: PROP1,
      odds: 0.5
    });
    expect([...frameOn(doc, dayOf(2026, 11, 1)).frame.programmePool].slice(7)).toEqual([1]);
  });

  it("u-renew-state-ahsc with no trailing -<n> funds addedState's programme", () => {
    const doc = miniDoc(addState('u-renew-state-ahsc', [yearly(AS_OF + 1, 20_000_000)]));
    expect(frameOn(doc, dayOf(2026, 11, 1)).frame.rounds[0]).toMatchObject({
      pool: PROP1,
      odds: 1
    });
    expect(frameOn(doc, dayOf(2027, 6, 1)).frame.rounds[0].odds).toBe(
      frameOn(miniDoc(), dayOf(2027, 6, 1)).frame.rounds[0].odds
    );
    expect([...frameOn(doc, dayOf(2026, 11, 1)).frame.programmePool].slice(7)).toEqual([PROP1]);
  });

  it("u-renew-no-such-pool-1 funds addedState's programme", () => {
    const doc = miniDoc(addState('u-renew-no-such-pool-1', [yearly(AS_OF + 1, 20_000_000)]));
    expect(frameOn(doc, dayOf(2026, 11, 1)).frame.rounds[0]).toMatchObject({
      pool: PROP1,
      odds: 1
    });
    expect(frameOn(doc, dayOf(2027, 6, 1)).frame.rounds[0].odds).toBe(
      frameOn(miniDoc(), dayOf(2027, 6, 1)).frame.rounds[0].odds
    );
    expect([...frameOn(doc, dayOf(2026, 11, 1)).frame.programmePool].slice(7)).toEqual([PROP1]);
  });

  it("a pool id ending in digits: u-renew-state-prop-1-2026-1 moves state-prop-1-2026's rounds and no other's", () => {
    // addedState names another round pool, so the fallback and the matched id differ
    const other = structuredClone(fin);
    other.rounds!.addedState = 'state-ahsc';
    const doc = miniDoc(addState('u-renew-state-prop-1-2026-1', [yearly(AS_OF + 1, 20_000_000)]));
    expect(frameOn(doc, dayOf(2026, 11, 1), other).frame.rounds[0]).toMatchObject({
      pool: PROP1,
      odds: 1
    });
    expect(frameOn(doc, dayOf(2027, 6, 1), other).frame.rounds[0].odds).toBe(
      frameOn(miniDoc(), dayOf(2027, 6, 1), other).frame.rounds[0].odds
    );
    expect([...frameOn(doc, dayOf(2026, 11, 1), other).frame.programmePool].slice(7)).toEqual([
      PROP1
    ]);
  });

  it('riders', () => {
    const fed = (doc: SimPolicy4) =>
      frameOn(doc, dayOf(2027, 3, 15)).frame.rounds.find((r) => r.pool === FED)!;
    expect(fed(miniDoc()).riders).toEqual([{ pool: STC, odds: 0.25 }]);
    expect(
      fed(miniDoc(baselinePolicy('b', [{ pool: 'state-tax-credits', from: AS_OF + 1, scale: 0 }])))
        .riders
    ).toEqual([]);
    const leadOff = baselinePolicy('b', [{ pool: 'state-prop-1-2026', from: AS_OF + 1, scale: 0 }]);
    expect(frameOn(miniDoc(leadOff), dayOf(2026, 11, 1)).frame.rounds[0]).toMatchObject({
      pool: PROP1,
      pays: MHP,
      odds: 0.5
    });
    const behind = (on: boolean) =>
      miniDoc(
        baselinePolicy('b', [
          { pool: 'state-mhp-general-fund-2026', from: AS_OF + 1, scale: 0.5 },
          ...(on ? [] : [{ pool: 'state-prop-1-2026', from: AS_OF + 1, scale: 0 }])
        ])
      );
    expect(frameOn(behind(true), dayOf(2026, 11, 1)).frame.rounds[0].odds).toBe(0.5);
    expect(frameOn(behind(false), dayOf(2026, 11, 1)).frame.rounds[0].odds).toBe(0.25);
    const all = Array.from(
      { length: 24 },
      (_, k) => frameOn(miniDoc(), monthFirstDay(AS_OF, k + 1)).frame.rounds
    ).flat();
    expect(all.some((r) => r.pool === STC || r.pool === MHP)).toBe(false);
    const renewRider = miniDoc(
      addState('u-renew-state-tax-credits-1', [yearly(AS_OF + 1, 20_000_000)])
    );
    expect(fed(renewRider).riders).toEqual([{ pool: STC, odds: 0.5 }]);
  });

  it('a round is held while its own pool pays nothing and a pool behind it pays', () => {
    // PROP1 switched off by the input's off spans; MHP, riding behind it, pays
    const offIn = { ...fin, off: [{ pool: 'state-prop-1-2026', from: AS_OF, to: null }] };
    const r = frameOn(miniDoc(), dayOf(2026, 11, 1), offIn).frame.rounds;
    expect(r).toEqual([expect.objectContaining({ pool: PROP1, pays: MHP, odds: 0.5 })]);
    // and with MHP off too, no round
    const bothOff = {
      ...fin,
      off: [
        { pool: 'state-prop-1-2026', from: AS_OF, to: null },
        { pool: 'state-mhp-general-fund-2026', from: AS_OF, to: null }
      ]
    };
    expect(frameOn(miniDoc(), dayOf(2026, 11, 1), bothOff).frame.rounds).toEqual([]);
  });

  it('an added federal pool raises the bond round, holds none and gets no arrival', () => {
    const small = miniDoc(addFederal('u-f', [once(dayOf(2027, 1, 10), 2_000_000)]));
    const f = frameOn(small, dayOf(2027, 3, 15)).frame;
    expect(f.rounds.map((r) => r.pool)).toEqual([FED]);
    expect(f.rounds[0].odds).toBeCloseTo(0.825, 12);
    expect(f.arrivals.some((a) => a.pool === 7)).toBe(false);
    expect(
      frameOn(
        miniDoc(addFederal('u-f', [once(dayOf(2027, 1, 10), 20_000_000)])),
        dayOf(2027, 3, 15)
      ).frame.rounds[0].odds
    ).toBe(1);
    expect(frameOn(small, dayOf(2028, 3, 15)).frame.rounds[0].odds).toBe(0.75);
  });

  it('two added federal pools of a size give the bond round the odds of one pool of twice the size', () => {
    const at = dayOf(2027, 3, 15);
    const one = frameOn(
      miniDoc(addFederal('u-f', [once(dayOf(2027, 1, 10), 2_000_000)])),
      at
    ).frame;
    const two = frameOn(
      miniDoc(
        addFederal('u-f1', [once(dayOf(2027, 1, 10), 1_000_000)]),
        addFederal('u-f2', [once(dayOf(2027, 1, 10), 1_000_000)])
      ),
      at
    ).frame;
    expect(one.rounds[0].odds).toBeCloseTo(0.825, 12);
    expect(two.rounds[0].odds).toBeCloseTo(one.rounds[0].odds, 12);
  });

  it('the recorded yearly inflow', () => {
    const at = (inflows: Inflow[]) => recordedYearly({ ...fin.pools[PROP1], inflows });
    // a source without end has its yearly dollars
    expect(at([yearly(AS_OF + 1, 20_000_000)])).toBe(20_000_000);
    // five yearly runs their mean; a closing run of 0 is left out
    const runs = [10, 20, 30, 40, 50].map((x, k) => ({
      kind: 'yearly' as const,
      from: dayOf(2028 + k, 7, 1),
      to: dayOf(2028 + k, 7, 1),
      dollarsPerYear: x * 1_000_000
    }));
    expect(
      at([...runs, { kind: 'yearly', from: dayOf(2033, 7, 1), to: null, dollarsPerYear: 0 }])
    ).toBe(30_000_000);
    // a single dated inflow counts once with its dollars
    expect(at([once(dayOf(2027, 1, 10), 7_000_000), yearly(AS_OF + 1, 20_000_000)])).toBe(
      13_500_000
    );
    // a pool with no inflow above 0 has 0
    expect(at([once(dayOf(2027, 1, 10), 0)])).toBe(0);
    expect(at([])).toBe(0);
  });

  it("an added federal pool switched off, or with no programme on offer in the round's month, leaves its odds alone", () => {
    const inflow = [once(dayOf(2027, 1, 10), 2_000_000)];
    expect(
      frameOn(miniDoc(off(addFederal('u-f', inflow))), dayOf(2027, 3, 15)).frame.rounds[0].odds
    ).toBe(0.75);
    // in force only to the month before the round: the inflow is in the window, the policy is not
    const ends = monthOfDay(AS_OF, dayOf(2027, 3, 15)) - 1;
    expect(
      frameOn(miniDoc(addFederal('u-f', inflow, [[1, ends]])), dayOf(2027, 3, 15)).frame.rounds[0]
        .odds
    ).toBe(0.75);
    // its one programme outside its dates in the round's month
    expect(
      frameOn(
        miniDoc(addFederal('u-f', inflow, undefined, { to: dayOf(2027, 2, 1) })),
        dayOf(2027, 3, 15)
      ).frame.rounds[0].odds
    ).toBe(0.75);
  });

  it('a pool with no recorded yearly inflow takes no added money and no NaN', () => {
    // miniFinance with state-prop-1-2026's inflows emptied
    const r = frameOn(
      miniDoc(addState('u-s', [yearly(AS_OF + 1, 20_000_000)])),
      dayOf(2026, 11, 1),
      noRecord('state-prop-1-2026')
    ).frame.rounds[0];
    expect(r.odds).toBe(0.5);
  });

  it('an added State pool whose programme cannot be found throws', () => {
    const f = structuredClone(fin);
    f.rounds!.addedState = 'no-such-pool';
    expect(() =>
      frameOn(miniDoc(addState('u-s', [yearly(AS_OF + 1, 20_000_000)])), dayOf(2026, 11, 1), f)
    ).toThrow(/u-s/);
  });

  it('closing: every programme whose rounds close, by the pays rule, riders included', () => {
    // MHP rides behind PROP1 and closes: its programme is PROP1's, paid by MHP while PROP1 is off
    const g = withProgramme('state-mhp-general-fund-2026', { closes: true });
    expect(frameOn(miniDoc(), dayOf(2026, 10, 1), g).frame.closing).toEqual([FED, PROP1]);
    const leadOff = miniDoc(
      baselinePolicy('b', [{ pool: 'state-prop-1-2026', from: AS_OF + 1, scale: 0 }])
    );
    expect(frameOn(leadOff, dayOf(2026, 10, 1), g).frame.closing).toEqual([FED, MHP]);
  });

  it("closing: in a month holding a closing round, that round's pays on its own day", () => {
    // PROP1 closes, it and MHP are scaled to 0, so an added State pool is its programme's only
    // payer; its one inflow arrives on the round day, after the month's first day
    const g = withProgramme('state-prop-1-2026', { closes: true });
    const roundDay = dayOf(2026, 11, 1);
    expect(monthFirstDay(AS_OF, monthOfDay(AS_OF, roundDay))).toBeLessThan(roundDay);
    const doc = miniDoc(
      baselinePolicy('b', [
        { pool: 'state-prop-1-2026', from: AS_OF + 1, scale: 0 },
        { pool: 'state-mhp-general-fund-2026', from: AS_OF + 1, scale: 0 }
      ]),
      addState('u-s', [once(roundDay, 20_000_000)])
    );
    const { frame } = frameOn(doc, roundDay, g);
    const round = frame.rounds.find((r) => r.pool === PROP1)!;
    expect(round.pays).toBeGreaterThan(MHP);
    expect(frame.closing).toEqual([FED, round.pays]);
  });

  it('a City source scaled by 2 has its inflows doubled, its arrivals doubled once, and scale 2', () => {
    // month 12 holds the City pools' arrivals of 15 March 2027
    const doc = miniDoc(baselinePolicy('b', [{ pool: 'city-general', from: AS_OF + 1, scale: 2 }]));
    const { frame } = frameOn(doc, monthFirstDay(AS_OF, 12));
    // the data date's arrival is before the entry, so it stays at 20 million
    expect(frame.pools[CITY_GR].inflows).toEqual([
      { kind: 'once', day: AS_OF, dollars: 20_000_000 },
      { kind: 'yearly', from: dayOf(2027, 3, 15), to: null, dollarsPerYear: 40_000_000 }
    ]);
    expect(frame.arrivals.filter((a) => a.pool === CITY_GR)).toEqual([
      { pool: CITY_GR, day: dayOf(2027, 3, 15), dollars: 40_000_000 }
    ]);
    expect(frame.arrivals.filter((a) => a.pool === CITY_BOND).map((a) => a.dollars)).toEqual([
      20_000_000
    ]);
    expect(frame.scale[CITY_GR]).toBe(2);
  });

  it('a rider is listed only while it pays; added State money then raises its odds', () => {
    const fed = (doc: SimPolicy4, f: Finance = fin) =>
      frameOn(doc, dayOf(2027, 3, 15), f).frame.rounds.find((r) => r.pool === FED)!;
    const renew = addState('u-renew-state-tax-credits-1', [yearly(AS_OF + 1, 10_000_000)]);
    // scaled to 0: not listed though an added State pool of its programme has money
    const zero = baselinePolicy('b', [{ pool: 'state-tax-credits', from: AS_OF + 1, scale: 0 }]);
    expect(fed(miniDoc(zero, renew)).riders).toEqual([]);
    // switched off by the input: not listed either
    const offIn = { ...fin, off: [{ pool: 'state-tax-credits', from: AS_OF, to: null }] };
    expect(fed(miniDoc(renew), offIn).riders).toEqual([]);
    // paying: its own odds 1 of 4 times 1 plus half its recorded yearly inflow
    expect(fed(miniDoc(renew)).riders).toEqual([{ pool: STC, odds: 0.375 }]);
  });

  it("the policy's scale on a baseline pool leaves its recorded yearly inflow unchanged", () => {
    // PROP1 at scale 0.5: the added pool's 20 million is still over the recorded 20 million
    const doc = miniDoc(
      baselinePolicy('b', [{ pool: 'state-prop-1-2026', from: AS_OF + 1, scale: 0.5 }]),
      addState('u-s', [yearly(AS_OF + 1, 20_000_000)])
    );
    expect(frameOn(doc, dayOf(2026, 11, 1)).frame.rounds[0].odds).toBe(0.75);
  });

  describe('a baseline round pool pays only with money in the twelve months to the round', () => {
    /** Every round of the months 1 to `months`, from one track. */
    function roundsOver(doc: SimPolicy4, finance: Finance, months: number) {
      const t = createMoneyTrack(doc, { asOf: AS_OF, finance: structuredClone(finance) });
      const out = [];
      for (let k = 1; k <= months; k++) {
        const r = t.month(k, moneyLeversOf(inForceAt(doc, monthFirstDay(AS_OF, k))));
        expect(r).not.toBeNull();
        out.push(...r!.frame.rounds!);
      }
      return out;
    }
    /** `fin` with the inflows of each pool in `inflows` replaced. */
    function withInflows(inflows: Record<string, Inflow[]>): Finance {
      const f = structuredClone(fin);
      for (const [id, fl] of Object.entries(inflows))
        f.pools.find((p) => p.id === id)!.inflows = fl;
      return f;
    }
    // state-prop-1-2026's shape: five yearly runs on 1 July 2028 to 2032, then a closing run of 0
    const RUN = 30_000_000;
    const fiveRuns: Inflow[] = [
      ...[2028, 2029, 2030, 2031, 2032].map((y): Inflow => ({
        kind: 'yearly',
        from: dayOf(y, 7, 1),
        to: dayOf(y, 7, 1),
        dollarsPerYear: RUN
      })),
      { kind: 'yearly', from: dayOf(2033, 7, 1), to: null, dollarsPerYear: 0 }
    ];
    const MONTHS = monthOfDay(AS_OF, dayOf(2036, 12, 1));
    const prop1 = (rounds: FrameRound[]) => rounds.filter((r) => r.pool === PROP1);
    const novembers = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, k) => dayOf(from + k, 11, 1));

    it('a source that ends: no round before its first run, each to twelve months after its last, none after', () => {
      // MHP, riding behind, has no money
      const f = withInflows({ 'state-prop-1-2026': fiveRuns, 'state-mhp-general-fund-2026': [] });
      const r = prop1(roundsOver(miniDoc(), f, MONTHS));
      expect(r.map((x) => x.day)).toEqual(novembers(2028, 2032));
      expect(r.every((x) => x.pays === PROP1 && x.odds === 0.5)).toBe(true);
    });

    it('a source that ends: with a pool behind that still has money, the round is held and pays is that pool', () => {
      const f = withInflows({ 'state-prop-1-2026': fiveRuns });
      const r = prop1(roundsOver(miniDoc(), f, MONTHS));
      expect(r.map((x) => x.day)).toEqual(novembers(2026, 2036));
      for (const x of r) {
        const own = x.day >= dayOf(2028, 11, 1) && x.day <= dayOf(2032, 11, 1);
        expect(x.pays).toBe(own ? PROP1 : MHP);
        expect(x.odds).toBe(0.5);
      }
    });

    it('a renewal dated a year after the last run holds the next round at the same odds', () => {
      const f = withInflows({ 'state-prop-1-2026': fiveRuns, 'state-mhp-general-fund-2026': [] });
      const doc = miniDoc(
        addState('u-renew-state-prop-1-2026-1', [yearly(dayOf(2033, 7, 1), RUN)])
      );
      const r = prop1(roundsOver(doc, f, MONTHS));
      // no round lost and none at doubled odds
      expect(r.map((x) => x.day)).toEqual(novembers(2028, 2036));
      expect(r.map((x) => x.odds)).toEqual(r.map(() => 0.5));
      expect(r.find((x) => x.day === dayOf(2032, 11, 1))!.pays).toBe(PROP1);
      expect(r.find((x) => x.day === dayOf(2033, 11, 1))!.pays).toBe(7);
    });

    it('a source with no end whose first inflow is within twelve months of the dataset date holds its rounds from it', () => {
      // AHSC's round of 1 June 2026, before its first inflow of 1 January 2027; MHP has no money
      const early = withInflows({ 'state-ahsc': [yearly(dayOf(2027, 1, 1), 20_000_000)] });
      expect(frameOn(miniDoc(), dayOf(2026, 6, 1), early).frame.rounds).toEqual([
        expect.objectContaining({ pool: AHSC, pays: AHSC, odds: 0.5 })
      ]);
      // a first inflow over twelve months from the dataset date: no round before it
      const late = withInflows({ 'state-ahsc': [yearly(dayOf(2027, 7, 1), 20_000_000)] });
      const r = roundsOver(miniDoc(), late, MONTHS).filter((x) => x.pool === AHSC);
      expect(r.map((x) => x.day)).toEqual(
        Array.from({ length: 2036 - 2028 + 1 }, (_, k) => dayOf(2028 + k, 6, 1))
      );
    });

    it('a rider is listed only while its own pool has money at the round', () => {
      // state-tax-credits' one inflow on 10 June 2027, after the dataset's first twelve months:
      // listed at the bond rounds of the twelve months from it, and at none other
      const f = withInflows({ 'state-tax-credits': [once(dayOf(2027, 6, 10), 20_000_000)] });
      const fedRounds = roundsOver(miniDoc(), f, MONTHS).filter((x) => x.pool === FED);
      const listed = fedRounds.filter((x) => x.riders.length > 0).map((x) => x.day);
      expect(listed).toEqual([dayOf(2027, 9, 15), dayOf(2028, 3, 15)]);
    });

    it("payer: for state-prop-1-2026's shape, by the pays rule on closing's day", () => {
      const alone = withInflows({
        'state-prop-1-2026': fiveRuns,
        'state-mhp-general-fund-2026': []
      });
      const payerIn = (doc: SimPolicy4, day: Day, f: Finance) => frameOn(doc, day, f).frame.payer;
      // a programme in force with no money: -1 in a July before its first run and in one over a
      // year after its last; its own pool between
      expect(payerIn(miniDoc(), dayOf(2027, 7, 1), alone)[PROP1]).toBe(-1);
      expect(payerIn(miniDoc(), dayOf(2030, 7, 1), alone)[PROP1]).toBe(PROP1);
      expect(payerIn(miniDoc(), dayOf(2034, 7, 1), alone)[PROP1]).toBe(-1);
      // the pool behind while only that one has money
      const behind = withInflows({ 'state-prop-1-2026': fiveRuns });
      expect(payerIn(miniDoc(), dayOf(2027, 7, 1), behind)[PROP1]).toBe(MHP);
      expect(payerIn(miniDoc(), dayOf(2034, 7, 1), behind)[PROP1]).toBe(MHP);
      // an added State pool once no baseline pool pays
      const renewed = miniDoc(
        addState('u-renew-state-prop-1-2026-1', [yearly(dayOf(2033, 7, 1), RUN)])
      );
      expect(payerIn(renewed, dayOf(2030, 7, 1), alone)[PROP1]).toBe(PROP1);
      expect(payerIn(renewed, dayOf(2034, 7, 1), alone)[PROP1]).toBe(7);
      // -1 for a pool that rides, a balance pool and an added pool
      const p = payerIn(renewed, dayOf(2034, 7, 1), alone);
      expect(p).toHaveLength(8);
      for (const q of [STC, MHP, CITY_GR, CITY_BOND, 7]) expect(p[q]).toBe(-1);
    });

    it("payer: equal to pays in a month holding the programme's round; closing its closing payers", () => {
      const g = withProgramme('state-mhp-general-fund-2026', { closes: true });
      g.pools.find((x) => x.id === 'state-prop-1-2026')!.inflows = fiveRuns;
      const doc = miniDoc(
        addState('u-renew-state-prop-1-2026-1', [yearly(dayOf(2033, 7, 1), RUN)])
      );
      const t = createMoneyTrack(doc, { asOf: AS_OF, finance: structuredClone(g) });
      let held = 0;
      for (let k = 1; k <= MONTHS; k++) {
        const { frame } = t.month(k, moneyLeversOf(inForceAt(doc, monthFirstDay(AS_OF, k))))!;
        const payer = frame.payer!;
        for (const r of frame.rounds!) {
          // a holder's first round of the month that is held
          if (frame.rounds!.find((x) => x.pool === r.pool) !== r) continue;
          expect(payer[r.pool]).toBe(r.pays);
          held++;
        }
        for (const q of [STC, MHP, CITY_GR, CITY_BOND, 7]) expect(payer[q]).toBe(-1);
        // the closing programmes are FED's and PROP1's (MHP rides behind it), in data order
        expect(frame.closing).toEqual([FED, PROP1].map((q) => payer[q]).filter((q) => q >= 0));
      }
      expect(held).toBeGreaterThan(MONTHS / 4);
    });

    it('closing reads the pays rule on the day of the closing round', () => {
      // the bond pool's money ends with one inflow on 10 January 2027: closing names it through
      // the round of 15 September 2027 and is empty from the month after the next round
      const f = withInflows({ 'federal-tax-credits': [once(dayOf(2027, 1, 10), 20_000_000)] });
      expect(frameOn(miniDoc(), dayOf(2027, 9, 15), f).frame.closing).toEqual([FED]);
      expect(frameOn(miniDoc(), dayOf(2028, 3, 15), f).frame.rounds).toEqual([]);
      expect(frameOn(miniDoc(), dayOf(2028, 3, 15), f).frame.closing).toEqual([]);
    });

    it('closing leaves out a programme whose round days this month hold no round', () => {
      // the bond round moved to 1 April, after the month's first day (15 March 2028); its only
      // money arrives on 20 March 2027, after the dataset's first twelve months: in the twelve
      // months ending on the month's first day, not in those ending on the round's day
      const f = withProgramme('federal-tax-credits', { yearly: [{ month: 4, day: 1 }] });
      f.pools.find((p) => p.id === 'federal-tax-credits')!.inflows = [
        once(dayOf(2027, 3, 20), 20_000_000)
      ];
      const roundDay = dayOf(2028, 4, 1);
      expect(monthFirstDay(AS_OF, monthOfDay(AS_OF, roundDay))).toBe(dayOf(2028, 3, 15));
      const { frame } = frameOn(miniDoc(), roundDay, f);
      expect(frame.rounds.filter((r) => r.pool === FED)).toEqual([]);
      expect(frame.closing).toEqual([]);
    });
  });
});
