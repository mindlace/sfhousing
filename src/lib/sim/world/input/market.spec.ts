import { describe, expect, it } from 'vitest';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration, MarketModel } from '$lib/timelapse/types';
import miniCalibrationJson from '../fixtures/mini-calibration.json';
import { miniFunding, miniMarket } from '../fixtures/mini-market';
import { monthFirstDay, monthOfDay } from '../months';
import { marketLevel, marketSteps, residualPath } from './market';

const cal = (): Calibration => parseCalibration(structuredClone(miniCalibrationJson) as unknown);

describe('marketSteps', () => {
  it('is empty without a model', () => {
    expect(marketSteps(undefined, 100, 'all')).toEqual([]);
  });

  it('is one step at asOf with the level asked for', () => {
    const m = miniMarket();
    expect(marketSteps(m, 100, 'all')).toEqual([{ from: 100, logOdds: m.today.all }]);
    expect(marketSteps(m, 100, 'private')).toEqual([{ from: 100, logOdds: m.today.private }]);
  });

  it('returns a fresh array each call', () => {
    const m = miniMarket();
    const a = marketSteps(m, 100, 'all');
    const b = marketSteps(m, 100, 'all');
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });
});

describe('marketLevel', () => {
  it("is 'private' with a market and a baselineFunding, else 'all'", () => {
    expect(marketLevel(cal())).toBe('all');
    expect(marketLevel({ ...cal(), market: miniMarket() })).toBe('all');
    expect(marketLevel({ ...cal(), baselineFunding: miniFunding() })).toBe('all');
    const both = { ...cal(), market: miniMarket(), baselineFunding: miniFunding() };
    expect(marketLevel(both)).toBe('private');
  });
});

describe('residualPath', () => {
  const r = 0.8;
  const model = (p: number, today = r): MarketModel => {
    const base = miniMarket();
    return {
      ...base,
      today: { ...base.today, all: today, private: today },
      persistence: { ...base.persistence, yearly: p }
    };
  };
  const power = (p: number, k: number): number => {
    let out = 1;
    for (let i = 0; i < k; i++) out *= p;
    return out;
  };

  it("0.5 gives today's step and yearly steps reaching 0 in year 4, on month 49", () => {
    const steps = residualPath(model(0.5), 100, 'all');
    expect(steps).toHaveLength(5);
    [r, r / 2, r / 4, r / 8, 0].forEach((level, k) => {
      expect(steps[k].logOdds).toBeCloseTo(level, 10);
    });
    expect(steps[0].from).toBe(100);
    for (let k = 1; k <= 4; k++) expect(steps[k].from).toBe(monthFirstDay(100, 12 * k + 1));
    expect(monthOfDay(100, steps[4].from)).toBe(49);
  });

  it("0.9 gives today's step and ten steps over 22 years, the last 0 on month 265", () => {
    const steps = residualPath(model(0.9), 100, 'all');
    expect(steps).toHaveLength(11);
    for (let j = 1; j <= 10; j++) {
      const month = 1 + Math.round((12 * 22 * j) / 10);
      expect(steps[j].from).toBe(monthFirstDay(100, month));
      const level = j === 10 ? 0 : r * power(0.9, Math.floor((month - 1) / 12));
      expect(steps[j].logOdds).toBeCloseTo(level, 10);
    }
    expect(monthOfDay(100, steps[10].from)).toBe(265);
    expect(steps[10].logOdds).toBe(0);
  });

  it('1 gives one step', () => {
    expect(residualPath(model(1), 100, 'all')).toEqual([{ from: 100, logOdds: r }]);
  });

  it('0 gives today for the first year and 0 from month 13', () => {
    expect(residualPath(model(0), 100, 'all')).toEqual([
      { from: 100, logOdds: r },
      { from: monthFirstDay(100, 13), logOdds: 0 }
    ]);
  });

  it('a level of 0 gives one step on the dataset date at 0', () => {
    expect(residualPath(model(0.5, 0), 100, 'all')).toEqual([{ from: 100, logOdds: 0 }]);
  });

  it('a negative level fades by the same months as a positive one', () => {
    for (const p of [0.5, 0.9]) {
      const pos = residualPath(model(p, 0.8), 100, 'all');
      const neg = residualPath(model(p, -0.6), 100, 'all');
      expect(neg.map((s) => s.from)).toEqual(pos.map((s) => s.from));
      pos.forEach((s, i) => expect(neg[i].logOdds).toBeCloseTo((s.logOdds * -0.6) / 0.8, 10));
      expect(neg[neg.length - 1].logOdds).toBe(0);
    }
  });

  it('the first step is on the dataset date, every later step is a model month, ascending', () => {
    for (const p of [0, 0.05, 0.3, 0.5, 0.9, 0.95, 0.99, 1]) {
      const steps = residualPath(model(p), 100, 'all');
      expect(steps[0].from).toBe(100);
      expect(steps.length).toBeLessThanOrEqual(11);
      for (let i = 1; i < steps.length; i++) {
        expect(steps[i].from).toBe(monthFirstDay(100, monthOfDay(100, steps[i].from)));
        expect(steps[i].from).toBeGreaterThan(steps[i - 1].from);
      }
    }
  });

  it("'private' reads today.private", () => {
    const m = model(1);
    m.today.private = 0.3;
    expect(residualPath(m, 100, 'private')).toEqual([{ from: 100, logOdds: 0.3 }]);
    expect(residualPath(m, 100, 'all')).toEqual([{ from: 100, logOdds: r }]);
  });

  it('caps the fade at 40 years, clamps persistence, and returns fresh arrays', () => {
    const slow = residualPath(model(0.99), 100, 'all');
    expect(slow).toHaveLength(11);
    expect(monthOfDay(100, slow[10].from)).toBe(481);
    expect(slow[10].logOdds).toBe(0);
    expect(residualPath(model(1.7), 100, 'all')).toEqual([{ from: 100, logOdds: r }]);
    expect(residualPath(model(NaN), 100, 'all')).toEqual([{ from: 100, logOdds: r }]);
    expect(residualPath(model(-0.2), 100, 'all')).toEqual(residualPath(model(0), 100, 'all'));
    const a = residualPath(model(0.5), 100, 'all');
    const b = residualPath(model(0.5), 100, 'all');
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
  });
});
