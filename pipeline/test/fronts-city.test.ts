import { describe, expect, it } from 'vitest';
import type { Pt } from '../../src/lib/solids/rings';
import type { Ring } from '../geom';
import { citySides, type PlacedBuilding } from '../lib/fronts/city';
import { LotsByPlace, type Street } from '../lib/fronts/sides';

const box = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];
const street = (cnn: string, name: string, y: number): Street => ({
  cnn,
  name,
  line: [
    [-100, y],
    [100, y]
  ]
});
// Front St runs along y = -10; the lots' street line is y = 0.
const FRONT = street('100', 'FRONT ST', -10);
const LANE = street('900', 'PRIVATE LN', 45);

interface Case {
  buildings: PlacedBuilding[];
  lots: Record<string, Ring>;
  privateStreets?: Street[];
  groundAt?: (p: Pt) => number;
}
function run({ buildings, lots, privateStreets = [], groundAt = () => 0 }: Case) {
  const got = citySides({
    buildings,
    lotRings: new Map(Object.entries(lots).map(([lot, ring]) => [lot, [[ring]]])),
    land: new LotsByPlace(Object.entries(lots).map(([lot, ring]) => ({ lot, rings: [ring] }))),
    streets: [FRONT],
    privateStreets,
    addresses: new Map(),
    readings: new Map(),
    groundAt
  });
  return {
    ...got,
    faces: got.sides.map((s) => [s.bid, s.role, s.street])
  };
}
const building = (bid: string, footprint: Ring, ...lots: string[]): PlacedBuilding => ({
  bid,
  footprint: [footprint],
  lots,
  tower: false
});

describe('citySides, the second try', () => {
  // A house on lot h, 6 m behind a strip s that runs along the street.
  const strip = { s: box(-50, 0, 50, 6), h: box(0, 6, 8, 40) };
  const HOUSE = building('house', box(0, 8, 8, 20), 'h');

  it('gives a house behind a common-land lot its front', () => {
    const got = run({ buildings: [HOUSE], lots: strip });
    expect(got.faces).toEqual([['house', 'main', 'FRONT ST']]);
    expect(got.sides[0]).toMatchObject({ lengthM: 8, toLotLineM: 2 });
    expect([...got.second]).toEqual(['house']);
  });

  it('leaves a house behind a built neighbour without', () => {
    const shed = building('neighbour', box(-20, 1, -10, 5), 's');
    const got = run({ buildings: [HOUSE, shed], lots: strip });
    expect(got.faces).toEqual([['neighbour', 'main', 'FRONT ST']]);
    expect(got.second.size).toBe(0);
  });

  it('gives a house its front past a built lot that is mapped over the street', () => {
    const lots = { s: box(-50, -20, 50, 6), h: strip.h };
    const other = building('neighbour', box(-20, 1, -10, 5), 's');
    expect(run({ buildings: [HOUSE, other], lots }).second).toContain('house');
    // Not when only 5 m of the centreline run over a corner of it.
    const corner: Ring = [
      [-50, -20],
      [-45, -20],
      [-45, 0],
      [50, 0],
      [50, 6],
      [-50, 6]
    ];
    const cut = run({ buildings: [HOUSE, other], lots: { s: corner, h: strip.h } });
    expect(cut.second.size).toBe(0);
  });

  it('gives a house on a private street its front', () => {
    const house = building('house', box(0, 20, 8, 32), 'h');
    const lots = { h: box(0, 0, 8, 35) };
    // Front St is 30 m off: one more and only the private street is in reach.
    const far = building('house', box(0, 21, 8, 32), 'h');
    expect(run({ buildings: [far], lots }).faces).toEqual([]);
    const got = run({ buildings: [far], lots, privateStreets: [LANE] });
    expect(got.faces).toEqual([['house', 'main', 'PRIVATE LN']]);
    expect([...got.second]).toEqual(['house']);
    // One that has its public street never sees the private one.
    expect(run({ buildings: [house], lots, privateStreets: [LANE] }).faces).toEqual([
      ['house', 'main', 'FRONT ST']
    ]);
  });

  it('keeps the pavement on the near side of a private street that runs over its own lot', () => {
    const house = building('house', box(0, 21, 8, 32), 'h');
    const lots = { h: box(-100, 0, 100, 300) };
    const at: number[] = [];
    const got = run({
      buildings: [house],
      lots,
      privateStreets: [LANE],
      groundAt: (p) => at.push(p[1])
    });
    // The lane is at y = 45, 13 m from the front; the lot ends 268 m from it.
    expect(got.sides[0]).toMatchObject({ street: 'PRIVATE LN', toLotLineM: 9 });
    expect(at).toHaveLength(9);
    for (const y of at) expect(y).toBeCloseTo(42, 9);
  });

  it('leaves a rear cottage without when another building on the lot has a side, or is a tower', () => {
    const lots = { h: box(0, 0, 8, 40) };
    const cottage = building('cottage', box(0, 28, 8, 36), 'h');
    const front = building('front', box(0, 1, 8, 16), 'h');
    const alone = run({ buildings: [cottage], lots, privateStreets: [LANE] });
    expect(alone.faces).toEqual([['cottage', 'main', 'PRIVATE LN']]);
    const got = run({ buildings: [cottage, front], lots, privateStreets: [LANE] });
    expect(got.faces).toEqual([['front', 'main', 'FRONT ST']]);
    const tower = { ...front, tower: true };
    expect(run({ buildings: [cottage, tower], lots, privateStreets: [LANE] }).faces).toEqual([]);
  });

  it('leaves the houses of a private lane their fronts beside one whose lot runs over a street', () => {
    // The lot of a new block holds the lane and runs over Front St, onto the lot of the other side.
    // `back` looks at Front St over it, 24 m out: capped before the street its land would be free,
    // and a front of the first try would take the whole lot from the lane's houses.
    const lots = { h: box(-100, -20, 100, 300), across: box(-100, -60, 100, -20) };
    const lane = building('lane', box(0, 21, 8, 32), 'h');
    const back = building('back', box(20, 14, 28, 25), 'h');
    const got = run({ buildings: [lane, back], lots, privateStreets: [LANE] });
    expect(got.faces.filter(([, role]) => role === 'main')).toContainEqual([
      'lane',
      'main',
      'PRIVATE LN'
    ]);
    expect([...got.second]).toEqual(['lane', 'back']);
  });

  it('gives two buildings with no side on one lot a front each, in either order', () => {
    const lots = { s: strip.s, h: box(0, 6, 20, 40) };
    const second = building('second', box(10, 8, 18, 20), 'h');
    const got = run({ buildings: [HOUSE, second], lots });
    expect(got.faces).toEqual([
      ['house', 'main', 'FRONT ST'],
      ['second', 'main', 'FRONT ST']
    ]);
    const turned = run({ buildings: [second, HOUSE], lots });
    const byBid = [...turned.sides].sort((a, b) => (a.bid < b.bid ? -1 : 1));
    expect(byBid).toEqual(got.sides);
  });

  it('leaves a building under 40 square metres without', () => {
    const at = (m: number) =>
      run({ buildings: [building('b', box(0, 8, 8, 8 + m), 'h')], lots: strip }).second.size;
    expect(at(4.9)).toBe(0);
    expect(at(5)).toBe(1);
  });

  it('gives a building with a side, and one on no lot, what the first try gave', () => {
    const lots = { a: box(0, 0, 8, 40), b: box(8, 0, 16, 40) };
    const first = building('first', box(0, 1, 8, 38), 'a');
    const stray = building('stray', box(60, 70, 70, 80));
    const without = run({ buildings: [first, stray], lots });
    const got = run({ buildings: [first, stray], lots, privateStreets: [LANE] });
    expect(got.sides).toEqual(without.sides);
    expect(got.faces).toEqual([['first', 'main', 'FRONT ST']]);
    expect(got.second.size).toBe(0);
  });
});
