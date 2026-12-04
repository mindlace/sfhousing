import { describe, expect, it } from 'vitest';
import { dayFromUtc } from '$lib/fzp/time';
import { baselineFixture, withStateBond } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { dayOf } from '$lib/sim/world/dates';
import { monthFirstDay } from '$lib/sim/world/months';
import { WINDOW_MONTHS } from '$lib/sim/timeline-client';
import { dateMeasure, fundingPresets, presetStartMonth } from '$lib/sim-page/funding-presets';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration } from '$lib/timelapse/types';
import { parsePolicy4 } from '$lib/timeline/parse4';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';
import { reconcilePolicy4 } from '$lib/timeline/reconcile4';
import { CATALOGUE, keyOf, roundEntries, type RoundEntry } from './catalogue/rounds';
import { limitsOf, runnable } from './limits';
import { addEntry, catalogueDoc, offerThrough, onKeys } from './offer';
import { fitState } from './rounds';
import { parseGameState } from './save-shape';
import { NEW_GAME } from './state';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);

const cal: Calibration = {
  ...miniCal,
  market: miniMarket(),
  baselineFunding: withStateBond(baselineFixture().baselineFunding)
};
const calNoFunding: Calibration = { ...miniCal, market: undefined, baselineFunding: undefined };

describe('offerThrough', () => {
  it('round 1 adds the three policies off', () => {
    const doc = offerThrough(DEFAULT_POLICY4, 1, cal);
    expect(doc.kinds.zoning).toEqual([
      {
        id: 'transit-rail',
        label: 'Taller near BART and Caltrain',
        preset: null,
        on: false,
        where: { tag: 'transit', stopTypes: ['regionalRail'] },
        spans: [
          {
            from: monthFirstDay(cal.asOf, 1),
            to: null,
            what: {
              tag: 'bands',
              bands: [
                { maxM: 402, stories: 7 },
                { maxM: 805, stories: 6 }
              ]
            }
          }
        ]
      }
    ]);
    expect(doc.kinds.permitting).toHaveLength(1);
    expect(doc.kinds.permitting[0]).toMatchObject({
      preset: 'sb423Clock',
      on: false,
      label: 'SB 423 clock'
    });
    expect(doc.kinds.money.length).toBeGreaterThanOrEqual(1);
    for (const p of doc.kinds.money)
      expect(p).toMatchObject({ preset: 'housing-bond', on: false, label: 'Housing bond' });
    expect(parsePolicy4(structuredClone(doc), { asOf: cal.asOf })).toBeTruthy();
  });

  it('a second call returns the same object', () => {
    const doc = offerThrough(DEFAULT_POLICY4, 1, cal);
    expect(offerThrough(doc, 1, cal)).toBe(doc);
  });

  it('`also` adds only the named keys past the round', () => {
    const doc = offerThrough(DEFAULT_POLICY4, 0, cal, ['no-discretionary']);
    expect(doc.kinds.zoning).toEqual([]);
    expect(doc.kinds.money).toEqual([]);
    expect(doc.kinds.permitting.map((p) => p.preset)).toEqual(['noDiscretionary']);
  });

  it('without funding data round 1 adds no money policy and does not throw', () => {
    const doc = offerThrough(DEFAULT_POLICY4, 1, calNoFunding);
    expect(doc.kinds.money).toEqual([]);
    expect(doc.kinds.zoning).toHaveLength(1);
  });
});

describe('round 4 and the retired state-double', () => {
  it('round 4 adds the second state housing bond off, and never state-double', () => {
    const doc = offerThrough(DEFAULT_POLICY4, 4, cal);
    const keys = doc.kinds.money.map(keyOf);
    expect(keys).toContain('state-bond-next');
    expect(keys).not.toContain('state-double');
    for (const p of doc.kinds.money.filter((x) => keyOf(x) === 'state-bond-next'))
      expect(p).toMatchObject({
        preset: 'state-bond-next',
        on: false,
        label: 'Second state housing bond'
      });
  });

  it('`also` adds a retired key the game holds as editable', () => {
    const doc = offerThrough(DEFAULT_POLICY4, 0, cal, ['state-double']);
    expect(doc.kinds.money.map(keyOf)).toEqual(['state-double']);
  });

  it('a saved game that opened round 4 with state-double loads and runs it', () => {
    // The game's state as stored, and its document: round 4's policies with state-double on.
    const stored = JSON.parse(
      JSON.stringify({
        ...NEW_GAME,
        phase: 'runs',
        firstWinAt: '2026-11-26T00:00:00.000Z',
        round: 4
      })
    );
    const state = fitState(parseGameState(stored)!);
    const held = catalogueDoc(cal, ['state-double']);
    const saved = {
      ...held,
      kinds: {
        ...held.kinds,
        money: [...offerThrough(DEFAULT_POLICY4, 3, cal).kinds.money, ...held.kinds.money]
      }
    };
    const shown = offerThrough(saved, state.round, cal, state.editable);
    const double = shown.kinds.money.filter((p) => keyOf(p) === 'state-double');
    expect(double).toEqual(held.kinds.money);
    expect(double.every((p) => p.on)).toBe(true);
    // The round's new policy is offered beside it, off.
    expect(shown.kinds.money.some((p) => keyOf(p) === 'state-bond-next' && !p.on)).toBe(true);
    // It runs: the limits keep it, and the runnable document reconciles to itself.
    const ran = runnable(shown, limitsOf(state));
    expect(ran.kinds.money.filter((p) => keyOf(p) === 'state-double')).toEqual(double);
    expect(reconcilePolicy4(ran, cal, cal.asOf).doc).toEqual(ran);
    // Before round 4 it is not offered, so it does not run.
    const r3 = runnable(shown, limitsOf({ ...state, round: 3 }));
    expect(r3.kinds.money.some((p) => keyOf(p) === 'state-double')).toBe(false);
  });

  it('every round offers three policies that run', () => {
    for (const r of [1, 2, 3, 4]) {
      const doc = offerThrough(DEFAULT_POLICY4, r, cal);
      const keys = [...doc.kinds.zoning, ...doc.kinds.permitting, ...doc.kinds.money].map(keyOf);
      for (const e of roundEntries(r)) expect(keys).toContain(e.key);
      expect(roundEntries(r)).toHaveLength(3);
    }
  });

  it('a saved game that won revolving-fund loads, keeps its win and runs without it', () => {
    const win = {
      round: 3,
      goalMonth: dayFromUtc(2050, 1, 1),
      beat: dayFromUtc(2055, 12, 1),
      at: '2026-11-26T00:00:00.000Z',
      datasetVersion: 'fixture-0'
    };
    const stored = JSON.parse(
      JSON.stringify({
        ...NEW_GAME,
        phase: 'runs',
        firstWinAt: '2026-11-26T00:00:00.000Z',
        round: 4,
        editable: ['revolving-fund'],
        wins: [win]
      })
    );
    const parsed = parseGameState(stored)!;
    const state = fitState(parsed);
    expect(state.wins).toEqual(parsed.wins);
    expect(state.editable).toEqual(['revolving-fund']);
    const held = catalogueDoc(cal, ['revolving-fund']);
    const saved = {
      ...held,
      kinds: {
        ...held.kinds,
        money: [...offerThrough(DEFAULT_POLICY4, 3, cal).kinds.money, ...held.kinds.money]
      }
    };
    const shown = offerThrough(saved, state.round, cal, state.editable);
    const ran = runnable(shown, limitsOf(state));
    expect(ran.kinds.money.some((p) => keyOf(p) === 'revolving-fund')).toBe(true);
    const doc = reconcilePolicy4(ran, cal, cal.asOf).doc;
    expect(doc.kinds.money.some((p) => keyOf(p) === 'revolving-fund')).toBe(false);
  });

  it('a version 2 game that bought state-double keeps it editable', () => {
    const state = fitState({ ...NEW_GAME, phase: 'runs', round: 2, editable: ['state-double'] });
    expect(state.editable).toEqual(['state-double']);
    expect(limitsOf(state).editable.has('state-double')).toBe(true);
  });
});

describe('catalogueDoc and onKeys', () => {
  it('adds the keys on, in catalogue order', () => {
    const doc = catalogueDoc(cal, ['housing-bond', 'transit-rail']);
    expect(doc.kinds.zoning.every((p) => p.on)).toBe(true);
    expect(doc.kinds.money.every((p) => p.on)).toBe(true);
    expect(onKeys(doc)).toEqual(new Set(['transit-rail', 'housing-bond']));
  });

  it('onKeys skips policies that are off', () => {
    expect(onKeys(offerThrough(DEFAULT_POLICY4, 1, cal))).toEqual(new Set());
  });
});

describe('earliest starts', () => {
  const cal26: Calibration = { ...cal, asOf: dayOf(2026, 11, 27) };
  const MONEY = CATALOGUE.filter((e) => e.kind === 'money');
  const startDay = (presetId: string) => {
    const p = fundingPresets(cal26).find((x) => x.id === presetId)!;
    return monthFirstDay(cal26.asOf, presetStartMonth(p, cal26.asOf, WINDOW_MONTHS));
  };
  const monthOne = (doc: ReturnType<typeof offerThrough>) => ({
    ...doc,
    kinds: {
      ...doc.kinds,
      money: doc.kinds.money.map((p) => ({
        ...p,
        spans: p.spans.map((s) => ({ ...s, from: monthFirstDay(cal26.asOf, 1) }))
      }))
    }
  });

  it("a round's money policy spans from its earliest month, its money dated from it", () => {
    const doc = offerThrough(DEFAULT_POLICY4, 4, cal26);
    for (const e of MONEY) {
      const ps = doc.kinds.money.filter((p) => keyOf(p) === e.key);
      expect(ps.length, e.key).toBeGreaterThan(0);
      for (const p of ps) {
        expect(p.spans[0].from, e.key).toBe(startDay(e.preset));
        expect(p.spans.every((s) => s.to === null)).toBe(true);
        expect(dateMeasure({ ...p, preset: e.preset }, cal26).spans).toEqual(p.spans);
      }
    }
    const bond = doc.kinds.money.find((p) => keyOf(p) === 'housing-bond')!;
    const what = bond.spans[0].what;
    expect(what.tag === 'fund' && what.pool!.inflows[0]).toMatchObject({
      kind: 'once',
      day: startDay('housing-bond')
    });
    expect(startDay('general-revenue')).toBe(monthFirstDay(cal26.asOf, 8));
    expect(startDay('federal-support')).toBe(monthFirstDay(cal26.asOf, 11));
  });

  it('zoning and permitting still start in month 1', () => {
    const doc = offerThrough(DEFAULT_POLICY4, 4, cal26);
    for (const p of [...doc.kinds.zoning, ...doc.kinds.permitting])
      expect(p.spans[0].from).toBe(monthFirstDay(cal26.asOf, 1));
  });

  it('a saved policy keeps its span', () => {
    const fresh = offerThrough(DEFAULT_POLICY4, 4, cal26);
    const saved = {
      ...fresh,
      kinds: {
        ...fresh.kinds,
        money: fresh.kinds.money.map((p) =>
          dateMeasure(
            { ...p, spans: p.spans.map((s) => ({ ...s, from: monthFirstDay(cal26.asOf, 1) })) },
            cal26
          )
        )
      }
    };
    expect(offerThrough(saved, 4, cal26)).toBe(saved);
  });

  it('a saved game gaining a round keeps old spans and dates the new', () => {
    const r1 = offerThrough(DEFAULT_POLICY4, 1, cal26);
    const bondIds = r1.kinds.money.map((p) => p.id);
    const r2 = offerThrough(monthOne(r1), 2, cal26);
    for (const id of bondIds)
      expect(r2.kinds.money.find((p) => p.id === id)!.spans[0].from).toBe(
        monthFirstDay(cal26.asOf, 1)
      );
    for (const e of MONEY.filter((x) => x.round === 2))
      for (const p of r2.kinds.money.filter((x) => keyOf(x) === e.key))
        expect(p.spans[0].from).toBe(startDay(e.preset));
    expect(r2.kinds.money.filter((p) => keyOf(p) === 'housing-bond')).toHaveLength(bondIds.length);
  });

  it('the reach check documents start at the same month', () => {
    const doc = catalogueDoc(
      cal26,
      MONEY.map((e) => e.key)
    );
    for (const e of MONEY)
      for (const p of doc.kinds.money.filter((x) => keyOf(x) === e.key))
        expect(p.spans[0].from).toBe(startDay(e.preset));
  });
});

describe("a renewal resolves by its preset id: the game's offer (money-page)", () => {
  it('an entry naming a renewal adds it, dated from its earliest month', () => {
    // cal's Proposition 1 money ends inside the window: renewalPresets lists its renewal.
    const entry: RoundEntry = {
      key: 'state-bond-next',
      round: 4,
      label: 'Renew Proposition 1',
      line: 'Proposition 1, continued.',
      icon: 'state-money',
      figure: null,
      cardLine: 'Proposition 1, continued.',
      source: null,
      kind: 'money',
      preset: 'renew-state-prop-1-2026'
    };
    const doc = addEntry(DEFAULT_POLICY4, entry, cal, true);
    expect(doc).not.toBe(DEFAULT_POLICY4);
    const added = doc.kinds.money.at(-1)!;
    expect(added).toMatchObject({
      preset: 'renew-state-prop-1-2026',
      label: entry.label,
      on: true
    });
    expect(added.where).toEqual({ tag: 'fund', pool: 'u-renew-state-prop-1-2026-1' });
    expect(added.spans[0].from).toBe(monthFirstDay(cal.asOf, 1));
  });
});
