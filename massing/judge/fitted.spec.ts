import { describe, expect, it } from 'vitest';
import { rngFor } from '../lib/rng';
import { measureBuilding } from '../measures';
import { bandOf, eraOf, type RealBuilding } from '../population/types';
import sample from '../test/sample.json';
import {
  fitFloorPerHome,
  fitFloorPerHomeBands,
  fitNearCopy,
  fitScaler,
  homesWanted,
  measureReal
} from './fitted';

/** A building with only what the fits read: id, year, era, band, floor area and roll. */
const building = (id: string, year: number, floorAreaM2: number, homesRoll: number) =>
  ({
    id,
    year,
    era: eraOf(year),
    floorAreaM2,
    band: bandOf(floorAreaM2),
    homesRoll
  }) as RealBuilding;

/** 40 small at 100 m² a home (200 to 500 m²), then `large` at 200 m² a home (4,000 m² up). */
function twoGroups(large: number): RealBuilding[] {
  const out: RealBuilding[] = [];
  for (let k = 0; k < 40; k++) {
    const homes = 2 + (k % 4);
    out.push(building(`s${k}`, 2000, 100 * homes, homes));
  }
  for (let k = 0; k < large; k++) {
    const homes = 20 + k;
    out.push(building(`l${k}`, 2000, 200 * homes, homes));
  }
  return out;
}

describe('fitFloorPerHome', () => {
  it('needs 40 buildings a bin and is flat beyond the ends', () => {
    // Two bins of 40. Small: 10 each of 200, 300, 400, 500 m², centre between 300 and 400 in
    // log; large: 4,000 to 11,800 m², centre between 7,800 and 8,000.
    const curve = fitFloorPerHome(twoGroups(40));
    const smallCentre = Math.sqrt(300 * 400);
    const largeCentre = Math.sqrt(7800 * 8000);
    expect(curve.at(50)).toBeCloseTo(100, 9);
    expect(curve.at(smallCentre)).toBeCloseTo(100, 9);
    expect(curve.at(largeCentre)).toBeCloseTo(200, 9);
    expect(curve.at(1_000_000)).toBeCloseTo(200, 9);
    // Halfway between the centres in log floor area: halfway between the medians.
    expect(curve.at(Math.sqrt(smallCentre * largeCentre))).toBeCloseTo(150, 9);
    // 79 make one bin: 40 at 100 and 39 at 200, median 100, flat everywhere.
    const one = fitFloorPerHome(twoGroups(39));
    for (const area of [50, 346, 1654, 7900, 1_000_000]) expect(one.at(area)).toBe(100);
    expect(() => fitFloorPerHome(twoGroups(0).slice(0, 39))).toThrow(/40/);
  });

  it('fits on 1990-2022 buildings only, and says it was fitted on every building given', () => {
    const modern = twoGroups(40);
    const old = Array.from({ length: 50 }, (_, k) => building(`o${k}`, 1925, 1000 * (k + 1), 1));
    const curve = fitFloorPerHome([...modern, ...old]);
    expect(curve.at(Math.sqrt(300 * 400))).toBeCloseTo(100, 9);
    expect(curve.at(1_000_000)).toBeCloseTo(200, 9);
    expect([...curve.fittedOn].sort()).toEqual([...modern, ...old].map((b) => b.id).sort());
  });

  it("gives about 106 m2 a home at 30 homes and 167 at 3 to 9 on the trial's medians", () => {
    const small: RealBuilding[] = [];
    const large: RealBuilding[] = [];
    for (let k = 0; k < 140; k++) {
      const homes = 3 + (k % 7);
      const perHome = 167 * (0.85 + 0.3 * rngFor('fitted-small', k)());
      small.push(building(`a${k}`, 2005, homes * perHome, homes));
    }
    for (let k = 0; k < 140; k++) {
      const homes = 30 + (k % 31);
      const perHome = 106 * (0.85 + 0.3 * rngFor('fitted-large', k)());
      large.push(building(`b${k}`, 2005, homes * perHome, homes));
    }
    const curve = fitFloorPerHome([...small, ...large]);
    const medianArea = (group: RealBuilding[]): number => {
      const areas = group.map((b) => b.floorAreaM2).sort((x, y) => x - y);
      return (areas[69] + areas[70]) / 2;
    };
    expect(Math.abs(curve.at(medianArea(small)) / 167 - 1)).toBeLessThan(0.05);
    expect(Math.abs(curve.at(medianArea(large)) / 106 - 1)).toBeLessThan(0.05);
  });
});

describe('homesWanted', () => {
  const flat = fitFloorPerHome(twoGroups(39)); // 100 m² a home everywhere

  it('never asks for fewer than 2 homes', () => {
    expect(homesWanted(building('tiny', 1925, 60, 7), flat)).toBe(2); // 0.6 rounds to 1
    expect(homesWanted(building('none', 1925, 0, 7), flat)).toBe(2);
    expect(homesWanted(building('mid', 1960, 1240, 7), flat)).toBe(12); // 12.4
    expect(homesWanted(building('big', 1989, 1250, 7), flat)).toBe(13); // 12.5 rounds up
  });

  it('takes the roll from 1990 on, whatever the curve says', () => {
    expect(homesWanted(building('new', 1990, 5000, 3), flat)).toBe(3);
    expect(homesWanted(building('newer', 2022, 100, 40), flat)).toBe(40);
  });
});

describe('fitFloorPerHomeBands', () => {
  it('takes the 5th and 95th percentile of 1990-2022 buildings in each band', () => {
    // Each band: 101 buildings at 100 to 200 m² a home, so p5 = 105 and p95 = 195.
    const homesByBand = [2, 10, 40, 100]; // floor 200-400, 1,000-2,000, 4,000-8,000, 10,000+
    const buildings: RealBuilding[] = [];
    homesByBand.forEach((homes, band) => {
      for (let j = 0; j <= 100; j++)
        buildings.push(building(`m${band}-${j}`, 2010, homes * (100 + j), homes));
      buildings.push(building(`o${band}`, 1930, homes * 300, homes)); // old: left out
    });
    const bands = fitFloorPerHomeBands(buildings);
    for (let band = 0; band < 4; band++) {
      expect(bands.p5[band]).toBeCloseTo(105, 9);
      expect(bands.p95[band]).toBeCloseTo(195, 9);
    }
    expect(bands.fittedOn.size).toBe(buildings.length);
  });

  it('refuses a band with no 1990-2022 building', () => {
    const buildings = Array.from({ length: 10 }, (_, j) => building(`x${j}`, 2010, 300, 2));
    expect(() => fitFloorPerHomeBands(buildings)).toThrow(/band/);
  });
});

describe('fitScaler', () => {
  it('centres on the median and spreads by the interquartile range', () => {
    const rows = [1, 2, 3, 4, 5].map((v) => Float64Array.of(v, 10 * v, v === 5 ? 1 : 0));
    const scaler = fitScaler(rows, ['a', 'b', 'c', 'd', 'e']);
    expect(Array.from(scaler.centre)).toEqual([3, 30, 0]);
    // Quartiles at 2 and 4, 20 and 40; the third column has none (0 to 0), so its spread is
    // the standard deviation: mean 0.2, variance (4 × 0.04 + 0.64) / 5 = 0.16.
    expect(scaler.spread[0]).toBeCloseTo(2, 12);
    expect(scaler.spread[1]).toBeCloseTo(20, 12);
    expect(scaler.spread[2]).toBeCloseTo(0.4, 12);
    expect([...scaler.fittedOn].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('spreads a constant column by 1', () => {
    const scaler = fitScaler([Float64Array.of(7), Float64Array.of(7)], ['a', 'b']);
    expect(scaler.spread[0]).toBe(1);
  });
});

describe('fitNearCopy', () => {
  it('takes the 1st percentile of each building’s distance to its nearest other, scaled', () => {
    // On a line at 0, 10, 30, 60 and 100 (spread 10): nearest 1, 1, 2, 3 and 4.
    // The closest pair are each other's nearest, so the two lowest agree: 1st percentile 1.
    const xs = [0, 10, 30, 60, 100];
    const buildings = xs.map((_, k) => building(`n${k}`, 2000, 300, 2));
    const rows = xs.map((x) => Float64Array.of(x));
    const scaler = {
      centre: Float64Array.of(0),
      spread: Float64Array.of(10),
      fittedOn: new Set<string>()
    };
    const near = fitNearCopy(buildings, scaler, rows);
    expect(near.distance).toBeCloseTo(1, 12);
    expect([...near.fittedOn].sort()).toEqual(buildings.map((b) => b.id).sort());
  });

  it('interpolates between order statistics', () => {
    // 100 pairs 1,000 apart, pair k's two buildings k + 1 apart: nearest 1, 1, 2, 2, 3, 3...
    // Of 200, the 1st percentile sits at 0.01 × 199 = 1.99: 1 + 0.99 × (2 − 1) = 1.99.
    const xs = Array.from({ length: 100 }, (_, k) => [1000 * k, 1000 * k + k + 1]).flat();
    const buildings = xs.map((_, k) => building(`q${k}`, 2000, 300, 2));
    const rows = xs.map((x) => Float64Array.of(x));
    const scaler = {
      centre: Float64Array.of(0),
      spread: Float64Array.of(1),
      fittedOn: new Set<string>()
    };
    expect(fitNearCopy(buildings, scaler, rows).distance).toBeCloseTo(1.99, 12);
  });
});

describe('measureReal', () => {
  const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings.filter(
    (b) => !b.id.startsWith('4715')
  );

  it('measures a real building as measureBuilding does, with the homes its curve asks for', () => {
    const curve = fitFloorPerHome(twoGroups(40));
    for (const b of buildings) {
      const homes = homesWanted(b, curve);
      expect(measureReal(b, curve)).toEqual(measureBuilding(b.massing, b.lot, homes));
    }
  });

  it("moves an old building's homes with the curve, and a new one's not at all", () => {
    const flat100 = fitFloorPerHome(twoGroups(39));
    const steep = fitFloorPerHome(twoGroups(40));
    const old = buildings.find((b) => b.year < 1990 && b.floorAreaM2 > 3000)!;
    const recent = buildings.find((b) => b.year >= 1990)!;
    expect(measureReal(old, flat100).logHomes).toBeCloseTo(
      Math.log(Math.max(2, Math.round(old.floorAreaM2 / 100))),
      12
    );
    expect(measureReal(old, steep).logHomes).not.toBeCloseTo(measureReal(old, flat100).logHomes, 6);
    expect(measureReal(recent, steep).logHomes).toBeCloseTo(Math.log(recent.homesRoll), 12);
    expect(measureReal(recent, flat100).logHomes).toBeCloseTo(Math.log(recent.homesRoll), 12);
  });
});
