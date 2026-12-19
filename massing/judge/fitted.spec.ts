import { describe, expect, it } from 'vitest';
import { floorAreaM2, type Massing } from '../geom/massing';
import { rngFor } from '../lib/rng';
import { MEASURES, measureBuilding, measureVector } from '../measures';
import { bandOf, eraOf, type RealBuilding } from '../population/types';
import sample from '../test/sample.json';
import {
  DISTANCE_MEASURES,
  DISTANCE_CAP,
  distanceBetween,
  fitFloorPerHome,
  fitFloorPerHomeBands,
  fitNearCopy,
  fitScaler,
  floorPerHomeRange,
  homesWanted,
  measureReal,
  outsideFloorPerHomeRange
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

const pad = (k: number): string => String(k).padStart(3, '0');

/** `count` 1990-2022 buildings at `perHome` m² a home, `homes` each. */
const alike = (prefix: string, count: number, homes: number, perHome: number): RealBuilding[] =>
  Array.from({ length: count }, (_, k) =>
    building(`${prefix}${pad(k)}`, 2000, homes * perHome, homes)
  );

/**
 * 100 buildings, building k at 100 × 1.1^k m² and 100 + k m² a home (rolls need not be whole
 * here). Asked at building 50's area × 1.01, the 40 nearest in log floor area are 31 to 70: the
 * gap to k is |k − 50.104| steps, 19.9 for 70 against 20.1 for 30.
 */
const byArea = (): RealBuilding[] =>
  Array.from({ length: 100 }, (_, k) => {
    const area = 100 * 1.1 ** k;
    return building(`m${pad(k)}`, 2000, area, area / (100 + k));
  });

/**
 * 100 buildings with 1 to 100 homes, building h at 100 + h m² a home. The 40 nearest 50 homes in
 * log are 34 to 73: ln(50/34) = 0.386 and ln(73/50) = 0.378 are in, ln(74/50) = 0.392 and
 * ln(50/33) = 0.416 are not.
 */
const byHomes = (): RealBuilding[] =>
  Array.from({ length: 100 }, (_, k) =>
    building(`h${pad(k + 1)}`, 2000, (k + 1) * (101 + k), k + 1)
  );

const draws = (count: number, draw: (seed: number) => number): number[] =>
  Array.from({ length: count }, (_, seed) => draw(seed));
const medianOf = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, k) => from + k);

describe('fitFloorPerHome', () => {
  it('draws only among the 40 nearest modern library buildings, never an older one', () => {
    // Older buildings right at the asked size and number of homes, at 9,999 m² a home.
    const old = [
      building('o1', 1925, 100 * 1.1 ** 50 * 1.01, 1),
      building('o2', 1970, 50 * 9999, 50)
    ].map((b) => ({ ...b, homesRoll: b.floorAreaM2 / 9999 }));
    const area = fitFloorPerHome([...byArea(), ...old]);
    const allowedByArea = new Set(range(31, 70).map((k) => 100 + k));
    const seenByArea = draws(2000, (s) =>
      area.forFloorArea(100 * 1.1 ** 50 * 1.01, rngFor('by-area', s))
    ).map((v) => Math.round(v * 1e6) / 1e6);
    expect(seenByArea.filter((v) => !allowedByArea.has(v))).toEqual([]);
    expect(new Set(seenByArea).size).toBe(40);

    const homes = fitFloorPerHome([...byHomes(), ...old]);
    const allowedByHomes = new Set(range(34, 73).map((h) => 100 + h));
    const seenByHomes = draws(2000, (s) => homes.forHomes(50, rngFor('by-homes', s)));
    expect(seenByHomes.filter((v) => !allowedByHomes.has(v))).toEqual([]);
    expect(new Set(seenByHomes).size).toBe(40);
  });

  it('draws among all of them when the library holds fewer than 40, and none throws', () => {
    const few = fitFloorPerHome([...alike('a', 3, 10, 100), ...alike('b', 2, 10, 300)]);
    const seen = new Set(draws(500, (s) => few.forHomes(1000, rngFor('few', s))));
    expect([...seen].sort((x, y) => x - y)).toEqual([100, 300]);
    expect(() => fitFloorPerHome([building('old', 1925, 500, 5)])).toThrow(/1990/);
  });

  it("has medians near the library's own both by homes and by floor area", () => {
    // The 40 nearest by area are 31 to 70, median 100 + 50.5; by homes 34 to 73, 100 + 53.5.
    const area = fitFloorPerHome(byArea());
    const drawnByArea = draws(1000, (s) =>
      area.forFloorArea(100 * 1.1 ** 50 * 1.01, rngFor('median-area', s))
    );
    expect(Math.abs(medianOf(drawnByArea) / 150.5 - 1)).toBeLessThan(0.05);
    const homes = fitFloorPerHome(byHomes());
    const drawnByHomes = draws(1000, (s) => homes.forHomes(50, rngFor('median-homes', s)));
    expect(Math.abs(medianOf(drawnByHomes) / 153.5 - 1)).toBeLessThan(0.05);
  });

  it('answers differently by homes and by floor area where the library does', () => {
    // 40 of 30 homes at 106 m² (3,180 m²) and 40 of 8 homes at 412.5 m² (3,300 m²): asked by
    // homes, 30 homes are the first group's; asked by floor area, 3,300 m² is the second's.
    const curve = fitFloorPerHome([...alike('a', 40, 30, 106), ...alike('b', 40, 8, 412.5)]);
    const byHomesDrawn = new Set(draws(200, (s) => curve.forHomes(30, rngFor('two-ways', s))));
    const byAreaDrawn = new Set(draws(200, (s) => curve.forFloorArea(3300, rngFor('two-ways', s))));
    expect([...byHomesDrawn]).toEqual([106]);
    expect([...byAreaDrawn]).toEqual([412.5]);
  });

  it('gives the same draw for the same seed, and others for other seeds', () => {
    const curve = fitFloorPerHome(byArea());
    const at = 100 * 1.1 ** 50;
    expect(curve.forFloorArea(at, rngFor('seed', 7))).toBe(
      curve.forFloorArea(at, rngFor('seed', 7))
    );
    expect(curve.forHomes(20, rngFor('seed', 7))).toBe(curve.forHomes(20, rngFor('seed', 7)));
    expect(
      new Set(draws(50, (s) => curve.forFloorArea(at, rngFor('seed', s)))).size
    ).toBeGreaterThan(10);
  });

  it('draws among every building tied at the 40th place', () => {
    // 100 buildings of 2 homes, each its own floor per home, and 50 of 10 homes: asked for 2
    // homes, all 100 are equally near, so every one of them is drawn.
    const tied = Array.from({ length: 100 }, (_, k) =>
      building(`t${pad(k)}`, 2000, 2 * (100 + k), 2)
    );
    const curve = fitFloorPerHome([...tied, ...alike('w', 50, 10, 90)]);
    const seen = new Set(draws(5000, (s) => curve.forHomes(2, rngFor('tied', s))));
    expect([...seen].sort((x, y) => x - y)).toEqual(range(100, 199));
    const reordered = fitFloorPerHome([...alike('w', 50, 10, 90), ...[...tied].reverse()]);
    for (let s = 0; s < 200; s++)
      expect(reordered.forHomes(2, rngFor('tied', s))).toBe(curve.forHomes(2, rngFor('tied', s)));
  });

  it('does not depend on the order of the library', () => {
    const buildings = [...byArea(), ...byHomes()];
    const shuffled = [...buildings].sort(
      (a, b) => rngFor('order', a.id)() - rngFor('order', b.id)()
    );
    const one = fitFloorPerHome(buildings);
    const other = fitFloorPerHome([...shuffled].reverse());
    for (let s = 0; s < 200; s++) {
      expect(other.forFloorArea(3000, rngFor('o', s))).toBe(one.forFloorArea(3000, rngFor('o', s)));
      expect(other.forHomes(12, rngFor('o', s))).toBe(one.forHomes(12, rngFor('o', s)));
    }
  });

  it('says it was fitted on every building given', () => {
    const modern = byArea();
    const old = Array.from({ length: 5 }, (_, k) => building(`o${k}`, 1925, 1000 * (k + 1), 1));
    const curve = fitFloorPerHome([...modern, ...old]);
    expect([...curve.fittedOn].sort()).toEqual([...modern, ...old].map((b) => b.id).sort());
  });
});

/**
 * A 1990-2022 building of one column, `width` × 10 m, `topM` high, with its floor area measured
 * as the population measures it (area × top / 3.1) and `homes` on the roll.
 */
const massed = (id: string, width: number, topM: number, homes: number): RealBuilding => {
  const massing: Massing = {
    columns: [
      {
        rings: [
          [
            [0, 0],
            [width, 0],
            [width, 10],
            [0, 10]
          ]
        ],
        topM
      }
    ]
  };
  return { ...building(id, 2000, floorAreaM2(massing), homes), massing };
};

describe('forHomesInWholeStories', () => {
  it('counts the drawn building in whole stories: a 10.2 m top is 3 stories, not 3.3', () => {
    // 20 x 10 m at 10.2 m is 200 x 10.2 / 3.1 = 658.1 m² measured, 329.0 a home for 2 homes;
    // in whole stories (round((10.2 - 1.2) / 3.1) = 3) it is 600 m², exactly 300 a home
    const curve = fitFloorPerHome(
      Array.from({ length: 5 }, (_, k) => massed(`w${k}`, 20, 10.2, 2))
    );
    for (let s = 0; s < 20; s++) {
      expect(curve.forHomesInWholeStories(2, rngFor('whole', s))).toBe(300);
      expect(curve.forHomes(2, rngFor('whole', s))).toBeCloseTo((200 * 10.2) / 3.1 / 2, 9);
    }
  });

  it('draws the same building forHomes draws for the same rng', () => {
    // building k: 10 + k m wide, 10.2 m (3 stories) or 13.3 m (4) high, 2 + k % 7 homes; each has
    // its own floor a home both ways, so a value names its building
    const buildings = Array.from({ length: 60 }, (_, k) =>
      massed(`d${pad(k)}`, 10 + k, k % 2 ? 13.3 : 10.2, 2 + (k % 7))
    );
    const curve = fitFloorPerHome(buildings);
    const measured = new Map(buildings.map((b) => [b.floorAreaM2 / b.homesRoll, b]));
    for (let s = 0; s < 300; s++) {
      const homes = 2 + (s % 9);
      const drawn = measured.get(curve.forHomes(homes, rngFor('same', s)))!;
      const width = Number(drawn.id.slice(1)) + 10;
      const stories = drawn.massing.columns[0].topM > 11 ? 4 : 3;
      expect(curve.forHomesInWholeStories(homes, rngFor('same', s))).toBeCloseTo(
        (width * 10 * stories) / drawn.homesRoll,
        9
      );
    }
  });
});

describe('homesWanted', () => {
  const flat = fitFloorPerHome(alike('f', 50, 10, 100)); // 100 m² a home everywhere

  it('never asks for fewer than 2 homes', () => {
    expect(homesWanted(building('tiny', 1925, 60, 7), flat)).toBe(2); // 0.6 rounds to 1
    expect(homesWanted(building('none', 1925, 0, 7), flat)).toBe(2);
    expect(homesWanted(building('mid', 1960, 1240, 7), flat)).toBe(12); // 12.4
    expect(homesWanted(building('big', 1989, 1250, 7), flat)).toBe(13); // 12.5 rounds up
    const roomy = fitFloorPerHome(alike('r', 50, 2, 5000));
    expect(homesWanted(building('house', 1925, 3000, 1), roomy)).toBe(2);
  });

  it('draws by the building id, so it is the same on every run', () => {
    const mixed = fitFloorPerHome([...alike('a', 30, 10, 80), ...alike('b', 30, 10, 200)]);
    const old = building('0123001', 1930, 2000, 3);
    const perHome = mixed.forFloorArea(2000, rngFor('homes-wanted', old.id));
    expect(homesWanted(old, mixed)).toBe(Math.max(2, Math.round(2000 / perHome)));
    expect(homesWanted({ ...old }, mixed)).toBe(homesWanted(old, mixed));
    const wanted = new Set(range(0, 40).map((k) => homesWanted({ ...old, id: `x${k}` }, mixed)));
    expect([...wanted].sort((x, y) => x - y)).toEqual([10, 25]);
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

  it('gives the range the guard reads, its bounds inside', () => {
    const bands = { fittedOn: new Set<string>(), p5: [50, 60, 70, 80], p95: [150, 160, 170, 180] };
    expect(floorPerHomeRange(bands, 2)).toEqual({ lowM2: 70, highM2: 170 });
    expect(outsideFloorPerHomeRange(70, 2, bands)).toBe(false);
    expect(outsideFloorPerHomeRange(170, 2, bands)).toBe(false);
    expect(outsideFloorPerHomeRange(69.9, 2, bands)).toBe(true);
    expect(outsideFloorPerHomeRange(170.1, 2, bands)).toBe(true);
  });

  it('refuses a band with no 1990-2022 building', () => {
    const buildings = Array.from({ length: 10 }, (_, j) => building(`x${j}`, 2010, 300, 2));
    expect(() => fitFloorPerHomeBands(buildings)).toThrow(/band/);
  });
});

/** A distance row: these values first, every other distance measure 0. */
const wide = (...values: number[]): Float64Array => {
  const row = new Float64Array(DISTANCE_MEASURES.length);
  row.set(values);
  return row;
};
const scalerOf = (spread: number) => {
  const spreads = new Float64Array(DISTANCE_MEASURES.length).fill(1);
  spreads[0] = spread;
  return {
    centre: new Float64Array(DISTANCE_MEASURES.length),
    spread: spreads,
    fittedOn: new Set<string>()
  };
};

describe('the distance measures', () => {
  it('are every measure but logHomes, logLotArea kept', () => {
    expect([...DISTANCE_MEASURES]).toEqual(
      MEASURES.map((m) => m.id).filter((id) => id !== 'logHomes')
    );
    expect(DISTANCE_MEASURES).toContain('logLotArea');
  });

  it('are what the scaler and the near-copy distance read, and nothing else', () => {
    const narrow = [Float64Array.of(1, 2), Float64Array.of(3, 4)];
    expect(() => fitScaler(narrow, ['a', 'b'])).toThrow(/distance measures/);
    const buildings = [building('a', 2000, 300, 2), building('b', 2000, 300, 2)];
    expect(() => fitNearCopy(buildings, scalerOf(1), narrow)).toThrow(/distance measures/);
  });

  it('put two buildings of the same shape and lot with different homes wanted at distance 0', () => {
    const real = (sample as unknown as { buildings: RealBuilding[] }).buildings.filter(
      (b) => !b.id.startsWith('4715')
    );
    const base = real.find((b) => b.id === '1265041')!; // 1908, 452 m²
    const recent = {
      ...base,
      id: 'same-new',
      year: 2005,
      era: '1990-2022' as const,
      homesRoll: 40
    };
    const other = real.find((b) => b.id === '1843035')!; // 1991, 386 m², 2 homes: 193 m² a home
    // The near-copy fit draws the old copy's homes from these two 1990-2022 buildings: an id
    // whose draw lands on 1843035 is asked for round(452 / 193) = 2 homes, not 40.
    const ownCurve = fitFloorPerHome([recent, other]);
    const old = Array.from({ length: 50 }, (_, k) => ({ ...base, id: `same-old-${k}` })).find(
      (b) => homesWanted(b, ownCurve) === 2
    )!;
    expect(old).toBeDefined();
    const curve = fitFloorPerHome(alike('f', 50, 10, 100));
    const rows = real.map((b) => measureVector(measureReal(b, curve), DISTANCE_MEASURES));
    const scaler = fitScaler(
      rows,
      real.map((b) => b.id)
    );
    // Old and recent are each other's nearest; 1843035 is farther: distances 0, 0 and more.
    expect(fitNearCopy([old, recent, other], scaler).distance).toBe(0);
  });
});

describe('distanceBetween', () => {
  it('is Euclidean over scaled differences, each counted at most 3', () => {
    const scaler = scalerOf(10);
    expect(DISTANCE_CAP).toBe(3);
    // 10 apart on a spread of 10 is 1; 2 apart on a spread of 1 is 2: sqrt(1 + 4).
    expect(distanceBetween(wide(10, 2), wide(0, 0), scaler)).toBeCloseTo(Math.sqrt(5), 12);
    // A rare flag 50 spreads apart counts 3, no more.
    expect(distanceBetween(wide(0, 50), wide(0, 0), scaler)).toBe(3);
    // Either sign: −50 counts 3, and 2 on a spread of 1 counts 2: sqrt(9 + 4).
    expect(distanceBetween(wide(0, -50, 2), wide(0, 0, 0), scaler)).toBeCloseTo(Math.sqrt(13), 12);
    expect(distanceBetween(wide(1, 2, 3), wide(1, 2, 3), scaler)).toBe(0);
  });

  it('is what the near-copy distance reads', () => {
    // Two pairs: one 1 apart on the first measure, one 40 apart on a flag (capped at 3) and 2
    // apart on the first; nearest 1, 1, then sqrt(4 + 9) for the second pair. Of 4, the 1st
    // percentile sits at 0.03 of the way from the first to the second: 1.
    const rows = [wide(0, 0), wide(1, 0), wide(100, 0), wide(102, 40)];
    const buildings = rows.map((_, k) => building(`d${k}`, 2000, 300, 2));
    expect(fitNearCopy(buildings, scalerOf(1), rows).distance).toBeCloseTo(1, 12);
    const apart = [wide(100, 0), wide(102, 40)];
    const two = apart.map((_, k) => building(`e${k}`, 2000, 300, 2));
    expect(fitNearCopy(two, scalerOf(1), apart).distance).toBeCloseTo(Math.sqrt(13), 12);
  });
});

describe('fitScaler', () => {
  it('centres on the median and spreads by the interquartile range', () => {
    const rows = [1, 2, 3, 4, 5].map((v) => wide(v, 10 * v, v === 5 ? 1 : 0));
    const scaler = fitScaler(rows, ['a', 'b', 'c', 'd', 'e']);
    expect(Array.from(scaler.centre.slice(0, 3))).toEqual([3, 30, 0]);
    // Quartiles at 2 and 4, 20 and 40; the third column has none (0 to 0), so its spread is
    // the standard deviation: mean 0.2, variance (4 × 0.04 + 0.64) / 5 = 0.16.
    expect(scaler.spread[0]).toBeCloseTo(2, 12);
    expect(scaler.spread[1]).toBeCloseTo(20, 12);
    expect(scaler.spread[2]).toBeCloseTo(0.4, 12);
    expect([...scaler.fittedOn].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('spreads a constant column by 1', () => {
    const scaler = fitScaler([wide(7), wide(7)], ['a', 'b']);
    expect(scaler.spread[0]).toBe(1);
  });
});

describe('fitNearCopy', () => {
  it('takes the 1st percentile of each building’s distance to its nearest other, scaled', () => {
    // On a line at 0, 10, 30, 60 and 100 (spread 10): nearest 1, 1, 2, 3 and 4.
    // The closest pair are each other's nearest, so the two lowest agree: 1st percentile 1.
    const xs = [0, 10, 30, 60, 100];
    const buildings = xs.map((_, k) => building(`n${k}`, 2000, 300, 2));
    const rows = xs.map((x) => wide(x));
    const scaler = scalerOf(10);
    const near = fitNearCopy(buildings, scaler, rows);
    expect(near.distance).toBeCloseTo(1, 12);
    expect([...near.fittedOn].sort()).toEqual(buildings.map((b) => b.id).sort());
  });

  it('interpolates between order statistics', () => {
    // 100 pairs 1,000 apart, pair k's two buildings k + 1 apart: nearest 1, 1, 2, 2, 3, 3...
    // Of 200, the 1st percentile sits at 0.01 × 199 = 1.99: 1 + 0.99 × (2 − 1) = 1.99.
    const xs = Array.from({ length: 100 }, (_, k) => [1000 * k, 1000 * k + k + 1]).flat();
    const buildings = xs.map((_, k) => building(`q${k}`, 2000, 300, 2));
    const rows = xs.map((x) => wide(x));
    const scaler = scalerOf(1);
    expect(fitNearCopy(buildings, scaler, rows).distance).toBeCloseTo(1.99, 12);
  });
});

describe('measureReal', () => {
  const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings.filter(
    (b) => !b.id.startsWith('4715')
  );

  it('measures a real building as measureBuilding does, with the homes its curve asks for', () => {
    const curve = fitFloorPerHome([...alike('a', 30, 10, 80), ...alike('b', 30, 10, 200)]);
    for (const b of buildings) {
      const homes = homesWanted(b, curve);
      expect(measureReal(b, curve)).toEqual(measureBuilding(b.massing, b.lot, homes));
    }
  });

  it("moves an old building's homes with the curve, and a new one's not at all", () => {
    const flat100 = fitFloorPerHome(alike('f', 50, 10, 100));
    const steep = fitFloorPerHome(alike('s', 50, 10, 200));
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
