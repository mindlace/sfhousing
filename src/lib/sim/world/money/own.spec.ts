import { describe, expect, it } from 'vitest';
import type { Day } from '$lib/timelapse/time';
import type { AffordableModel } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import { ownArrivals } from './own';
import { asOf } from './test/hand';

const provenance: AffordableModel['own']['provenance'] = {
  tier: 4,
  label: 'test',
  sources: [],
  method: 'test'
};
const own: AffordableModel['own'] = { perYear: 1.5, homes: [40, 90, 150], provenance };
const early: Day = dayOf(2000, 1, 1);

function yearOf(day: Day): number {
  return new Date(day * 86_400_000).getUTCFullYear();
}

describe('ownArrivals', () => {
  it('is the same for the same seed and year, and differs across years', () => {
    expect(ownArrivals(7, 2030, own, early)).toEqual(ownArrivals(7, 2030, own, early));
    const base = ownArrivals(7, 2030, own, early);
    let differs = false;
    for (let year = 2031; year <= 2039; year++) {
      if (JSON.stringify(ownArrivals(7, year, own, early)) !== JSON.stringify(base)) differs = true;
    }
    expect(differs).toBe(true);
  });

  it('counts the whole part plus one on the fraction', () => {
    let sum = 0;
    for (let seed = 1; seed <= 4000; seed++) {
      const n = ownArrivals(seed, 2030, own, early).length;
      expect([1, 2]).toContain(n);
      sum += n;
    }
    expect(Math.abs(sum / 4000 - 1.5)).toBeLessThan(0.03);
    const two = { ...own, perYear: 2 };
    for (let seed = 1; seed <= 4000; seed++) {
      expect(ownArrivals(seed, 2030, two, early)).toHaveLength(2);
    }
  });

  it('falls on days of its year and draws each size about equally', () => {
    const lo = dayOf(2030, 1, 1);
    const hi = dayOf(2030, 12, 31);
    const counts = new Map<number, number>();
    let total = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const list = ownArrivals(seed, 2030, own, early);
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        expect(a.day).toBeGreaterThanOrEqual(lo);
        expect(a.day).toBeLessThanOrEqual(hi);
        expect(own.homes).toContain(a.homes);
        counts.set(a.homes, (counts.get(a.homes) ?? 0) + 1);
        total++;
        if (i > 0) {
          const p = list[i - 1];
          expect(p.day < a.day || (p.day === a.day && p.j < a.j)).toBe(true);
        }
      }
    }
    for (const h of own.homes) {
      expect(Math.abs((counts.get(h) ?? 0) / (total / 3) - 1)).toBeLessThan(0.1);
    }
  });

  it('leaves out the dataset year’s arrivals on or before the dataset date', () => {
    const year = yearOf(asOf);
    const before = dayOf(year - 1, 12, 31);
    for (let seed = 1; seed <= 500; seed++) {
      const got = ownArrivals(seed, year, own, asOf);
      for (const a of got) expect(a.day).toBeGreaterThan(asOf);
      const all = ownArrivals(seed, year, own, before).filter((a) => a.day > asOf);
      expect(got).toEqual(all);
    }
  });

  it('throws naming own.homes when a count is drawn from none', () => {
    expect(() => ownArrivals(1, 2030, { ...own, homes: [], perYear: 1 }, early)).toThrow(
      /own\.homes/
    );
    expect(ownArrivals(1, 2030, { ...own, homes: [], perYear: 0 }, early)).toEqual([]);
  });
});
