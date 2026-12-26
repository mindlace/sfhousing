import { describe, expect, it } from 'vitest';
import { StreetIndex } from '../lib/lidar/streets';
import {
  addressesByLot,
  LotsByPlace,
  lotsByPlace,
  StreetsByFace,
  streetSides,
  type Street
} from '../lib/fronts/sides';
import { sideFrame } from '../lib/front-kit/pavement';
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
    inOtherLot: () => false,
    inOtherBuilding: () => false,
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

  // The lot line runs along y = 0, and 2 m further out from the wall's fourth metre on.
  const JUMPING: Ring = [
    [0, 2],
    [4, 2],
    [4, 0],
    [8, 0],
    [8, 30],
    [0, 30]
  ];

  it('reads every level at one distance where the lot line jumps, the place the door is given', () => {
    const groundAt = ([x, y]: Pt) => 20 + x / 20 + 0.3 * y;
    const [side] = sides(box(0, 3, 7.5, 16), { lots: [[JUMPING]], groundAt });
    expect(side.toLotLineM).toBe(1);
    const frame = sideFrame(side);
    expect(side.pavementM).toHaveLength(9);
    side.pavementM.forEach((levelM, k) => {
      const at = frame.toCity(Math.min(k, side.lengthM), side.toLotLineM + 1);
      expect(levelM, `step ${k}`).toBeCloseTo(groundAt(at), 9);
    });
  });

  it('still looks past the lot line of each step for another lot in the way', () => {
    // 1 m past the nearest lot line every point is on its own lot or free; past its own, five of
    // the nine are on the lot in front
    const inOtherLot = ([, y]: Pt) => y < -0.5;
    expect(sides(box(0, 3, 8, 16), { lots: [[JUMPING]], inOtherLot })).toEqual([]);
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

describe('streetSides on a lot that runs on over its street', () => {
  it('reads the pavement before the street, not at the far end of the lot', () => {
    const read: Pt[] = [];
    const groundAt = (p: Pt) => (read.push(p), 0);
    // one lot for a whole district: Front St is 10 m before the house
    const got = sides(box(0, 0, 8, 20), { lots: [[box(-500, -300, 500, 300)]], groundAt });
    expect(got[0].toLotLineM).toBeCloseTo(6);
    expect(read.every(([, y]) => Math.abs(y + 7) < 1e-6)).toBe(true);
  });

  it('leaves a lot that ends short of the centreline as it is', () => {
    const got = sides(box(0, 0, 8, 20), { lots: [[box(0, -9, 8, 30)]] });
    expect(got[0].toLotLineM).toBeCloseTo(9);
  });
});

describe('streetSides on a lot that covers the streets of two rows', () => {
  // One loop of a street before the house and behind it: Front St at y = -10 and, 25 m from its
  // back wall, the far leg at y = 45. The back wall, 6 m, is the shorter.
  const LOOP: Street[] = [
    { ...FRONT, cnn: '400', name: 'LOOP ST' },
    { ...BACK, cnn: '401', name: 'LOOP ST' }
  ];
  const HOUSE: Ring = [
    [0, 0],
    [8, 0],
    [8, 14],
    [7, 14],
    [7, 20],
    [1, 20],
    [1, 14],
    [0, 14]
  ];
  // Its lot ends 2 m before the front, and runs on past the far leg to another row's lot.
  const row = {
    on: LOOP,
    lots: [[box(-50, -2, 50, 60)]],
    inOtherLot: ([, y]: Pt) => y > 60
  };

  it('finds the sides and the front the lots give, whatever the street before them', () => {
    const got = sides(HOUSE, row);
    expect(got.map((s) => [s.role, s.cnn, s.toLotLineM])).toEqual([['main', '400', 2]]);
  });

  it('chooses again before the streets where the lot line is out of reach', () => {
    // The lots of the district end 90 m before the front, where another lot is; 60 m behind the
    // back is none. The addresses are on the street of the front.
    const district = {
      on: [FRONT, BACK],
      lots: [[box(-500, -90, 500, 80)]],
      addresses: new Map([['100', 2]]),
      inOtherLot: ([, y]: Pt) => y < -90
    };
    const got = sides(HOUSE, district);
    expect(got.map((s) => [s.role, s.street])).toEqual([
      ['main', 'FRONT ST'],
      ['other', 'BACK ST']
    ]);
    expect(got.map((s) => s.toLotLineM)).toEqual([6, 21]);
  });

  it('takes no side there with another building before it, unless it is the only one', () => {
    const district = { on: [FRONT, BACK], lots: [[box(-500, -90, 500, 80)]] };
    // the row behind stands 8 to 18 m from the back wall
    const inOtherBuilding = ([, y]: Pt) => y > 28 && y < 38;
    const over = { ...district, addresses: new Map([['300', 2]]), inOtherBuilding };
    expect(sides(HOUSE, over).map((s) => [s.role, s.street])).toEqual([['main', 'FRONT ST']]);
    const only = sides(HOUSE, { ...over, on: [BACK] });
    expect(only.map((s) => [s.role, s.street])).toEqual([['main', 'BACK ST']]);
    // within reach of the lot line it says nothing: only the lots do
    const near = { ...over, lots: [[box(-500, -5, 500, 25)]] };
    expect(sides(HOUSE, near).map((s) => s.street)).toEqual(['BACK ST', 'FRONT ST']);
  });

  it('holds a lot to a slanted street by the way straight out', () => {
    // 45 degrees: 10 m straight out from the middle of the wall, 7.07 m to its nearest point
    const slanted: Street = {
      cnn: '100',
      name: 'FRONT ST',
      line: [
        [-96, 90],
        [104, -110]
      ]
    };
    const wall = box(3.5, 0, 6.5, 20);
    // at x = 6.5 the street is 12.5 m out, at 3.5 it is 9.5 m, and 6.7 m to the nearest point
    const got = (endsM: number) =>
      sides(wall, { on: [slanted], lots: [[box(0, -endsM, 8, 30)]] }).find((s) => s.a[1] === 0)!;
    expect(got(9).toLotLineM).toBeCloseTo(9);
    expect(got(20).toLotLineM).toBeLessThan(4);
  });
});

describe('streetSides on a house with a cut corner', () => {
  // The corner house with its street corner cut at 45 degrees: the cut joins the long side on Side
  // St, and faces Front St.
  const cut = (m: number): Ring => [
    [22, 0],
    [30 - m, 0],
    [30, m],
    [30, 20],
    [22, 20]
  ];
  // Side St's next segment, past the crossing.
  const next: Street = {
    cnn: '201',
    name: 'SIDE ST',
    line: [
      [40, 100],
      [40, 200]
    ]
  };
  const on = [FRONT, SIDE, next];
  const counts = (got: ReturnType<typeof sides>) =>
    Object.fromEntries(got.map((s) => [s.street, s.addresses]));

  for (const m of [1, 2]) {
    it(`takes the short side with more addresses, cut ${m} m`, () => {
      const addresses = new Map([
        ['100', 3],
        ['200', 1]
      ]);
      const got = sides(cut(m), { ...CORNER_LOT, on, addresses });
      expect(roles(got)).toEqual({ 'FRONT ST': 'main', 'SIDE ST': 'corner' });
      expect(counts(got)).toEqual({ 'FRONT ST': 3, 'SIDE ST': 1 });
    });

    it(`takes the short side that was read over an address on the other street, cut ${m} m`, () => {
      const got = sides(cut(m), {
        ...CORNER_LOT,
        on,
        addresses: new Map([['200', 1]]),
        readCnn: '100'
      });
      expect(roles(got)).toEqual({ 'FRONT ST': 'main', 'SIDE ST': 'corner' });
      expect(counts(got)).toEqual({ 'FRONT ST': 0, 'SIDE ST': 1 });
    });

    it(`counts the next segment of a street as that street, cut ${m} m`, () => {
      const addresses = new Map([
        ['100', 1],
        ['201', 2]
      ]);
      const got = sides(cut(m), { ...CORNER_LOT, on, addresses });
      expect(roles(got)).toEqual({ 'FRONT ST': 'corner', 'SIDE ST': 'main' });
      expect(counts(got)).toEqual({ 'FRONT ST': 1, 'SIDE ST': 2 });
      const read = sides(cut(m), {
        ...CORNER_LOT,
        on,
        addresses: new Map([['100', 5]]),
        readCnn: '201'
      });
      expect(roles(read)['SIDE ST']).toBe('main');
    });
  }
});

describe('streetSides where a street changes name', () => {
  // A St becomes B St in front of the building: an 8 m front, and a 4 m wing set back 4 m.
  const along = (cnn: string, name: string, x0: number, x1: number): Street => ({
    cnn,
    name,
    line: [
      [x0, -10],
      [x1, -10]
    ]
  });
  const on = [along('501', 'A ST', -100, 5), along('502', 'B ST', 5, 100)];
  const winged: Ring = [
    [0, 0],
    [8, 0],
    [8, 4],
    [12, 4],
    [12, 20],
    [0, 20]
  ];
  const place = { on, lots: [[box(0, 0, 12, 30)]] };
  const mainOf = (got: ReturnType<typeof sides>) => [got[0].role, got[0].street, got[0].lengthM];

  it.each([
    ['nothing known', {}],
    ['an address on the second name', { addresses: new Map([['502', 1]]) }],
    ['a reading on the second name', { readCnn: '502' }]
  ])('keeps the front as main over a set-back wing with %s', (_, over) => {
    const got = sides(winged, { ...place, ...over });
    expect(got.map((s) => s.street)).toEqual(['A ST', 'B ST']);
    expect(mainOf(got)).toEqual(['main', 'A ST', 8]);
  });

  it('keeps the sides of a sharp corner apart, though one faces the street of the other', () => {
    // The second wall turns 35 degrees from the first; its street starts 8 m out from their corner.
    const turn = (35 * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const slant: Street = {
      cnn: '600',
      name: 'SLANT ST',
      line: [
        [8 + 8 * sin, -8 * cos],
        [8 + 8 * sin + 60 * cos, -8 * cos + 60 * sin]
      ]
    };
    const sharp: Ring = [
      [0, 0],
      [8, 0],
      [8 + 12 * cos, 12 * sin],
      [8 + 12 * cos, 30],
      [0, 30]
    ];
    const got = sides(sharp, { on: [FRONT, slant], lots: [] });
    // Taken as one front, the longer wall would be main.
    expect(roles(got)).toEqual({ 'FRONT ST': 'main', 'SLANT ST': 'corner' });
    expect(new StreetsByFace([FRONT, slant]).facing([8, 0], [0, -1], 30, 0.7)?.cnn).toBe('600');
  });
});

describe('streetSides beside other lots', () => {
  // On Front St: a corner house on Side St and the house next to it, wall to wall.
  const lots = new LotsByPlace([
    { lot: 'corner', rings: [box(22, 0, 30, 30)] },
    { lot: 'next', rings: [box(14, 0, 22, 30)] }
  ]);
  const NEXT = box(14, 0, 22, 20);
  const next = {
    lots: [[box(14, 0, 22, 30)]],
    on: [FRONT, SIDE],
    inOtherLot: lots.inOtherLot(['next'])
  };

  it('gives the house next to a corner house no side on its party wall', () => {
    // Side St is 18 m from the wall, past the corner house: without the lots it would be a side.
    expect(sides(NEXT, { ...next, inOtherLot: () => false })).toHaveLength(2);
    expect(roles(sides(NEXT, next))).toEqual({ 'FRONT ST': 'main' });
  });

  it('keeps both sides of the corner house', () => {
    const got = sides(CORNER, { ...CORNER_LOT, inOtherLot: lots.inOtherLot(['corner']) });
    expect(roles(got)).toEqual({ 'FRONT ST': 'main', 'SIDE ST': 'corner' });
  });

  it("does not take a read street seen only through a neighbour's lot as main", () => {
    const addresses = new Map([['200', 3]]);
    const got = sides(NEXT, { ...next, addresses, readCnn: '200' });
    expect(got.map((s) => [s.ordinal, s.street, s.role])).toEqual([[0, 'FRONT ST', 'main']]);
  });

  it('gives a building with every side blocked none', () => {
    expect(sides(NEXT, { ...next, inOtherLot: () => true })).toEqual([]);
  });

  it('keeps a side with a minority of its points in another lot, and one with half', () => {
    // Eight metres have nine points, x 14 to 22.
    const past = (x: number) => (p: Pt) => p[0] > x;
    expect(sides(NEXT, { ...next, on: [FRONT], inOtherLot: past(18.5) })).toHaveLength(1);
    expect(sides(NEXT, { ...next, on: [FRONT], inOtherLot: past(17.5) })).toEqual([]);
    // Seven metres have eight.
    const seven = { ...next, on: [FRONT] };
    expect(sides(box(14, 0, 21, 20), { ...seven, inOtherLot: past(17.5) })).toHaveLength(1);
  });
});

describe('lotsByPlace', () => {
  it("never counts a building's own lots, a condominium's other records among them", async () => {
    const db = await miniDuck();
    const [at] = await db.all<{ x: number; y: number }>(`
      SELECT ST_X(c) AS x, ST_Y(c) AS y FROM (
        SELECT ST_Transform(ST_Centroid(geom), 'EPSG:4326', 'EPSG:7131', always_xy := true) AS c
        FROM src_parcels WHERE blklot = '3512101')`);
    const p: Pt = [at.x, at.y];
    const lots = await lotsByPlace(db);
    expect(lots.inOtherLot(['3512002'])(p)).toBe(false);
    expect(lots.inOtherLot(['3512001'])(p)).toBe(true);
    expect(lots.inOtherLot(['3512001', '3512002'])(p)).toBe(false);
    // South of the lots is Mission St.
    expect(lots.inOtherLot([])([at.x, at.y - 20])).toBe(false);
  });

  it('leaves out the hole of a lot', () => {
    const holed = new LotsByPlace([
      { lot: 'a', rings: [box(0, 0, 100, 100), box(40, 40, 60, 60)] }
    ]);
    expect(holed.inOtherLot([])([10, 10])).toBe(true);
    expect(holed.inOtherLot([])([50, 50])).toBe(false);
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
