import { describe, expect, it } from 'vitest';
import {
  FIXTURE_PROVENANCE,
  miniAffordable,
  miniAffordableModel,
  miniFinance,
  miniRoundsModel
} from './money-mini';

describe('money-mini', () => {
  it('the mini models hold the values the spec gives', () => {
    const a = miniAffordableModel();
    expect(Object.keys(a.transitions).sort()).toEqual(['entitled', 'permitFiled']);
    expect(Object.keys(a.transitions)).not.toContain('permitIssued');
    expect(a.closingDays.days).toHaveLength(3);
    expect(a.siteDraw).toBeNull();
    expect(a.own.perYear).toBe(1.5);
    expect(a.own.homes).toHaveLength(3);
    expect([a.call.minHomes, a.call.maxHomes]).toEqual([20, 120]);
    expect(a.yearsToConstruction.years).toBe(6);
    const r = miniRoundsModel();
    const by = new Map(r.programmes.map((p) => [p.pool, p]));
    expect([...by.keys()].sort()).toEqual([
      'federal-tax-credits',
      'state-ahsc',
      'state-mhp-general-fund-2026',
      'state-prop-1-2026',
      'state-tax-credits'
    ]);
    expect(by.get('federal-tax-credits')).toMatchObject({
      closes: true,
      rides: null,
      odds: { awarded: 3, decided: 4 }
    });
    expect(by.get('federal-tax-credits')!.yearly).toHaveLength(2);
    for (const id of ['state-ahsc', 'state-prop-1-2026']) {
      expect(by.get(id)).toMatchObject({
        closes: false,
        rides: null,
        odds: { awarded: 1, decided: 2 }
      });
      expect(by.get(id)!.yearly).toHaveLength(1);
    }
    expect(by.get('state-tax-credits')).toMatchObject({
      closes: false,
      rides: { on: 'federal-tax-credits', how: 'with' },
      odds: { awarded: 1, decided: 4 }
    });
    expect(by.get('state-mhp-general-fund-2026')).toMatchObject({
      closes: false,
      rides: { on: 'state-prop-1-2026', how: 'behind' },
      odds: { awarded: 0, decided: 0 }
    });
    for (const id of ['state-tax-credits', 'state-mhp-general-fund-2026']) {
      expect(by.get(id)).toMatchObject({
        closes: false,
        recorded: [],
        yearly: [],
        caps: [],
        leadDays: 0,
        startWithin: null
      });
    }
    expect(r.addedState).toBe('state-prop-1-2026');
    expect(r.settings.default).toBe('today-holds');
    expect(r.settings.list.map((s) => [s.id, s.multiples])).toEqual([
      ['today-holds', {}],
      ['crunch-2021', { 'federal-tax-credits': 0.1 }]
    ]);
  });

  it('miniAffordable holds one of each case D1 lists for the fixture', () => {
    const v = miniAffordable();
    expect(v).toHaveLength(4);
    expect(
      v.filter((x) => x.cityBacked && x.awarded.length === 0 && x.bondAward === null)
    ).toHaveLength(1);
    expect(
      v.filter((x) => x.awarded.includes('federal-tax-credits') && x.bondAward !== null)
    ).toHaveLength(1);
    expect(v.filter((x) => x.origin === 'own' && !x.cityBacked)).toHaveLength(1);
    expect(v.filter((x) => x.site !== null)).toHaveLength(1);
  });

  it('every fixture provenance is tier 4 and labelled Fixture', () => {
    const found: unknown[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          if (k === 'provenance') found.push(x);
          else walk(x);
        }
      }
    };
    walk(miniAffordableModel());
    walk(miniRoundsModel());
    walk(miniAffordable());
    expect(found.length).toBeGreaterThan(10);
    for (const p of found) expect(p).toMatchObject({ tier: 4, label: 'Fixture' });
    expect(FIXTURE_PROVENANCE).toMatchObject({ tier: 4, label: 'Fixture' });
  });

  it('miniFinance pays the five round pools and two City sources', () => {
    const f = miniFinance();
    const ids = f.pools.map((p) => p.id).sort();
    expect(ids).toEqual([
      'city-bond',
      'city-general',
      'federal-tax-credits',
      'state-ahsc',
      'state-mhp-general-fund-2026',
      'state-prop-1-2026',
      'state-tax-credits'
    ]);
    const city = f.pools.filter((p) => !p.kind.startsWith('state') && p.kind !== 'federal');
    expect(city.map((p) => p.kind).sort()).toEqual(['generalRevenue', 'goBond']);
    for (const pool of f.pools) {
      expect(
        f.programmes.some((g) => g.pool === pool.id && g.reach === 'affordable' && g.tiers !== null)
      ).toBe(true);
    }
    expect(f.rounds).toEqual(miniRoundsModel());
    expect(f.roundSetting).toBe('today-holds');
    expect(f.off).toEqual([]);
  });
});
