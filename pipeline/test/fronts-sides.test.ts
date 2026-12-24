import { describe, expect, it } from 'vitest';
import { StreetIndex } from '../lib/lidar/streets';
import { addressesByLot, StreetsByFace, streetSides, type Street } from '../lib/fronts/sides';
import type { Pt } from '../../src/lib/solids/rings';
import type { Ring } from '../geom';
import { miniDuck } from './helpers';

// A block in metres: Front St runs along y = -10 (the lots' street line is y = 0), Side St along
// x = 40, Back St along y = 45.
const FRONT: Street = {
  cnn: '100',
  name: 'FRONT ST',
  line: [
    [-100, -10],
    [100, -10]
  ]
};
const SIDE: Street = {
  cnn: '200',
  name: 'SIDE ST',
  line: [
    [40, -100],
    [40, 100]
  ]
};
const BACK: Street = {
  cnn: '300',
  name: 'BACK ST',
  line: [
    [-100, 45],
    [100, 45]
  ]
};
const box = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];

/** The sides of a footprint on lots, with everything else plain unless given. */
function sides(
  footprint: Ring,
  over: Partial<Parameters<typeof streetSides>[0]> & { on?: Street[] } = {}
) {
  const { on = [FRONT], ...rest } = over;
  return streetSides({
    bid: 'b',
    footprint: [footprint],
    lots: [[box(0, 0, 8, 30)]],
    streets: new StreetsByFace(on),
    addresses: new Map(),
    readCnn: null,
    groundAt: () => 0,
    ...rest
  });
}
const roles = (s: ReturnType<typeof sides>) => Object.fromEntries(s.map((x) => [x.street, x.role]));

// A corner house: 8 m on Front St, 20 m on Side St (its lot line is x = 30).
const CORNER = box(22, 0, 30, 20);
const CORNER_LOT = { lots: [[box(22, 0, 30, 30)]], on: [FRONT, SIDE] };
// A house 25 m deep on a lot from Front St to Back St.
const THROUGH = box(0, 0, 8, 25);

describe('streetSides', () => {
  it('gives a mid-block house one main side, left to right from the street', () => {
    const [side, ...others] = sides(box(0, 1, 8, 16));
    expect(others).toEqual([]);
    expect(side).toMatchObject({
      bid: 'b',
      ordinal: 0,
      cnn: '100',
      street: 'FRONT ST',
      role: 'main',
      lengthM: 8,
      strayM: 0,
      toLotLineM: 1
    });
    expect([side.a, side.b]).toEqual([
      [0, 1],
      [8, 1]
    ]);
  });

  it('reads a footprint wound the other way, and one that closes, the same', () => {
    const open = box(0, 1, 8, 16);
    const closed: Ring = [...open, open[0]];
    expect(sides([...open].reverse())).toEqual(sides(open));
    expect(sides(closed)).toEqual(sides(open));
  });

  it('joins faces up to 2 m apart in depth into one side', () => {
    const notched: Ring = [
      [0, 1.2],
      [2.5, 1.2],
      [2.5, 0],
      [8, 0],
      [8, 15],
      [0, 15]
    ];
    const [side, ...others] = sides(notched);
    expect(others).toEqual([]);
    expect(side.lengthM).toBeCloseTo(8, 9);
    expect(side.strayM).toBeCloseTo(1.2, 9);
    // The line is the foremost face's.
    expect([side.a[1], side.b[1]]).toEqual([0, 0]);
  });

  it('runs along the front, not along the slant of a bay longer than its flat parts', () => {
    const bay: Ring = [
      [0, 1],
      [1.5, 1],
      [2.8, -0.3],
      [4.1, -0.3],
      [5.4, 1],
      [7, 1],
      [7, 15],
      [0, 15]
    ];
    const [side, ...others] = sides(bay);
    expect(others).toEqual([]);
    expect(side.a[1]).toBeCloseTo(-0.3, 9);
    expect(side.b[1]).toBeCloseTo(-0.3, 9);
    expect(side.lengthM).toBeCloseTo(7, 9);
    expect(side.strayM).toBeCloseTo(1.3, 9);
  });

  it('keeps the wings either side of a deep court apart', () => {
    const court: Ring = [
      [0, 0],
      [6, 0],
      [6, 10],
      [12, 10],
      [12, 0],
      [20, 0],
      [20, 20],
      [0, 20]
    ];
    const got = sides(court, { lots: [[box(0, 0, 20, 30)]] });
    expect(got.map((s) => [s.role, s.a[0], s.b[0]])).toContainEqual(['main', 12, 20]);
    expect(got.filter((s) => s.role === 'main')).toHaveLength(1);
    expect(got.map((s) => s.ordinal)).toEqual(got.map((_, k) => k));
  });

  it('gives no side to the walls of a court, which look at the building itself', () => {
    const court: Ring = [
      [10, 0],
      [16, 0],
      [16, 10],
      [22, 10],
      [22, 0],
      [30, 0],
      [30, 20],
      [10, 20]
    ];
    const got = sides(court, { lots: [[box(10, 0, 30, 30)]], on: [FRONT, SIDE] });
    // Side St is 24 m from the court's west wall, past the east wing.
    expect(got.filter((s) => s.street === 'SIDE ST').map((s) => s.a[0])).toEqual([30]);
  });

  it('takes the read side as main over more addresses', () => {
    const addresses = new Map([
      ['100', 1],
      ['200', 5]
    ]);
    const got = sides(CORNER, { ...CORNER_LOT, addresses, readCnn: '100' });
    expect(roles(got)).toEqual({ 'FRONT ST': 'main', 'SIDE ST': 'corner' });
    expect(got.map((s) => s.addresses)).toEqual([1, 5]);
  });

  it('takes the read side when the reading names the next segment of the same street', () => {
    const next: Street = {
      cnn: '201',
      name: 'SIDE ST',
      line: [
        [40, 100],
        [40, 200]
      ]
    };
    const got = sides(CORNER, { ...CORNER_LOT, on: [FRONT, SIDE, next], readCnn: '201' });
    expect(roles(got)).toEqual({ 'FRONT ST': 'corner', 'SIDE ST': 'main' });
  });

  it('takes the side with most addresses when nothing was read', () => {
    const got = sides(CORNER, { ...CORNER_LOT, addresses: new Map([['200', 1]]) });
    expect(roles(got)).toEqual({ 'FRONT ST': 'corner', 'SIDE ST': 'main' });
  });

  it('takes the shortest street side when no side has more', () => {
    expect(roles(sides(CORNER, CORNER_LOT))['FRONT ST']).toBe('main');
    const tie = new Map([
      ['100', 2],
      ['200', 2]
    ]);
    expect(roles(sides(CORNER, { ...CORNER_LOT, addresses: tie }))['FRONT ST']).toBe('main');
  });

  it('calls the second side of a corner house corner', () => {
    const got = sides(CORNER, CORNER_LOT);
    expect(got.map((s) => [s.ordinal, s.street, s.role])).toEqual([
      [0, 'FRONT ST', 'main'],
      [1, 'SIDE ST', 'corner']
    ]);
    // Side St lies east: left to right from there runs north.
    expect([got[1].a, got[1].b]).toEqual([
      [30, 0],
      [30, 20]
    ]);
  });

  it('leaves the back of a through lot as other', () => {
    const got = sides(THROUGH, { on: [FRONT, BACK], addresses: new Map([['100', 1]]) });
    expect(roles(got)).toEqual({ 'FRONT ST': 'main', 'BACK ST': 'other' });
  });

  it('gives a rear cottage no side', () => {
    expect(sides(box(0, 21, 8, 29))).toEqual([]);
  });

  it('gives a building over three lots one main side', () => {
    const got = sides(box(0, 2, 24, 20), {
      lots: [[box(0, 0, 8, 30)], [box(8, 0, 16, 30)], [box(16, 0, 24, 30)]]
    });
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ role: 'main', lengthM: 24, toLotLineM: 2 });
  });

  it('samples the pavement 1 m outside the lot line', () => {
    const at: Pt[] = [];
    const [side] = sides(box(0, 2, 7.5, 16), {
      groundAt: (p) => {
        at.push(p);
        return p[0] / 10;
      }
    });
    // Every metre and the far end.
    expect(at).toHaveLength(9);
    for (const p of at) expect(p[1]).toBeCloseTo(-1, 9);
    [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75].forEach((h, k) =>
      expect(side.pavementM[k]).toBeCloseTo(h, 9)
    );
  });

  it('never puts the lot line behind the front, nor needs a lot', () => {
    // The footprint stands 0.4 m over the lot line.
    expect(sides(box(0, -0.4, 8, 15))[0].toLotLineM).toBe(0);
    expect(sides(box(0, 1, 8, 15), { lots: [] })[0].toLotLineM).toBe(0);
  });

  it('takes the nearest part of a slanted lot line', () => {
    const slanted: Ring = [
      [0, 0],
      [8, 1],
      [8, 30],
      [0, 30]
    ];
    const got = sides(box(0, 3, 8, 15), { lots: [[slanted]] })[0].toLotLineM;
    expect(got).toBeGreaterThan(1.95);
    expect(got).toBeLessThan(2.05);
  });
});

describe('StreetsByFace', () => {
  it('finds a street where StreetIndex does, and the nearest one', () => {
    const streets = [FRONT, SIDE, BACK];
    const byFace = new StreetsByFace(streets);
    const index = new StreetIndex(streets.map((s) => s.line));
    let found = 0;
    for (let x = -30; x <= 60; x += 7.5)
      for (let y = -30; y <= 60; y += 7.5)
        for (let k = 0; k < 8; k++) {
          const n: Pt = [Math.cos((k * Math.PI) / 4 + 0.1), Math.sin((k * Math.PI) / 4 + 0.1)];
          const street = byFace.facing([x, y], n, 30, 0.7);
          if ((street !== null) !== index.facing([x, y], n, 30, 0.7)) {
            throw new Error(`differs at ${x}, ${y}, ${k}`);
          }
          if (street) found++;
        }
    expect(found).toBeGreaterThan(100);
    // Halfway round the corner both are in the cone; Side St is nearer.
    expect(byFace.facing([35, 0], [0.75, -0.75], 30, 0.7)?.name).toBe('SIDE ST');
    expect(byFace.facing([25, 0], [0.75, -0.75], 30, 0.7)?.name).toBe('FRONT ST');
  });
});

describe('addressesByLot', () => {
  it("counts by map lot: a condominium lot's under its map lot, one with no lot by its point", async () => {
    const got = await addressesByLot(await miniDuck());
    expect(got.get('3512002')).toEqual(new Map([['1000', 1]]));
    expect(got.has('3512101')).toBe(false);
    expect(got.get('0026T001A')).toEqual(new Map([['1000', 1]]));
    expect(got.get('3512014')).toEqual(new Map([['1001', 1]]));
    expect(got.size).toBe(9);
  });
});
