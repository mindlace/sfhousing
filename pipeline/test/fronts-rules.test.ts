import { describe, expect, it } from 'vitest';
import type { Pt } from '../../src/lib/solids/rings';
import { FRONT_TYPES } from '../fronts-config';
import type { House } from '../lib/fronts/houses';
import type { FieldGuess } from '../lib/fronts/python';
import type { Reading } from '../lib/fronts/readings';
import type { FrontRecord, FrontType } from '../lib/fronts/record';
import { drawOf, drawTypes, floorsFit, recordOf, runsOf, typesOpen } from '../lib/fronts/rules';
import type { StreetSide } from '../lib/fronts/sides';

const WIDTH = 7.6;

/** House `k` of a row along y = 0, seen from the south: 1910, 9 m high. */
function house(k: number, o: Partial<House> = {}): House {
  const id = String(k).padStart(3, '0');
  return {
    bid: `b${id}`,
    lot: `0001${id}`,
    block: '0001',
    year: 1910,
    useCode: 'SRES',
    units: 1,
    widthM: WIDTH,
    setbackM: 0,
    areaM2: 100,
    roofM: 9,
    topM: 9,
    streetRoofM: 9,
    pitchedShare: 0,
    x: (k + 0.5) * WIDTH,
    y: 7,
    reading: null,
    ...o
  };
}
const row = (n: number, of: (k: number) => Partial<House> = () => ({})): House[] =>
  Array.from({ length: n }, (_, k) => house(k, of(k)));

function reading(type: Reading['type'], o: Partial<Reading> = {}): Reading {
  return {
    lot: '0001001',
    cnn: '100',
    type,
    floors: 3,
    roof: 'cornice',
    bay: 'angled',
    bays: 1,
    doorSide: 'left',
    doorLevel: 'upper',
    entry: 'recessed',
    stair: 'straight',
    garage: 'single',
    shop: false,
    overhang: false,
    tone: 'light',
    note: '',
    ...o
  };
}

/** The main side of house `k`: its width of the street line, 0.2 m short at each end. */
function side(k: number, o: Partial<StreetSide> = {}): StreetSide {
  const [a, b]: Pt[] = [
    [k * WIDTH + 0.2, 0],
    [(k + 1) * WIDTH - 0.2, 0]
  ];
  return {
    bid: house(k).bid,
    ordinal: 0,
    cnn: '100',
    street: 'FRONT ST',
    a,
    b,
    lengthM: b[0] - a[0],
    strayM: 0,
    addresses: 1,
    role: 'main',
    toLotLineM: 0,
    pavementM: [0],
    ...o
  };
}

/** A row of likelihoods as the model gives it: FRONT_TYPES, then OT. */
const chances = (p: Partial<Record<FrontType | 'OT', number>>): Float64Array =>
  Float64Array.from([...FRONT_TYPES, 'OT'] as const, (t) => p[t] ?? 0);
const same = (houses: House[], p: Float64Array) => new Map(houses.map((h) => [h.bid, p]));

const GUESS: FieldGuess = {
  floors: [
    ['3', 0.6],
    ['2', 0.4]
  ],
  roof: [
    ['cornice', 0.5],
    ['gable', 0.4],
    ['hip', 0.1]
  ],
  bay: [
    ['angled', 0.6],
    ['none', 0.4]
  ],
  bays: [
    ['1', 0.7],
    ['0', 0.3]
  ],
  doorSide: [
    ['left', 0.5],
    ['right', 0.4],
    ['centre', 0.1]
  ],
  doorLevel: [
    ['upper', 0.7],
    ['ground', 0.3]
  ],
  entry: [['recessed', 1]],
  stair: [
    ['straight', 0.7],
    ['none', 0.3]
  ],
  garage: [
    ['none', 0.6],
    ['single', 0.4]
  ],
  shop: [
    ['n', 0.9],
    ['y', 0.1]
  ],
  overhang: [['n', 1]],
  tone: [
    ['light', 0.5],
    ['mid', 0.4],
    ['dark', 0.1]
  ]
};
const record = (h: House, o: Partial<FieldGuess> = {}, run = [h], type: FrontType = 'FCB') =>
  recordOf(h, type, { ...GUESS, ...o }, run);

describe('typesOpen', () => {
  it('opens types by year', () => {
    expect(typesOpen(1880)).toEqual(['GB']);
    expect(typesOpen(1895)).toEqual(['GB']);
    for (const type of ['PB', 'MB', 'OG'] as const) expect(typesOpen(1912)).not.toContain(type);
    expect(typesOpen(1912)).toContain('CR');
    expect(typesOpen(1926)).not.toContain('CR');
    expect(typesOpen(1940)).not.toContain('PB');
    expect(typesOpen(1941)).toContain('PB');
    expect(typesOpen(1948)).not.toContain('MB');
    expect(typesOpen(1949)).toContain('MB');
    expect(typesOpen(2005)).toEqual(['MB']);
    expect(typesOpen(2006)).toEqual(['MB', 'AP']);
    expect(typesOpen(null)).toEqual(FRONT_TYPES);
    expect(FRONT_TYPES).toHaveLength(14);
  });

  it('has a type for every year', () => {
    for (let year = 1850; year <= 2030; year++) expect(typesOpen(year), `${year}`).not.toEqual([]);
  });
});

describe('drawOf', () => {
  it('draws the same for the same lot, and apart for another lot or salt', () => {
    expect(drawOf('0001001', 'type')).toBe(drawOf('0001001', 'type'));
    expect(drawOf('0001001', 'type')).not.toBe(drawOf('0001002', 'type'));
    expect(drawOf('0001001', 'type')).not.toBe(drawOf('0001001', 'tone'));
  });

  it('stays in [0, 1) and spreads evenly', () => {
    const draws = Array.from({ length: 10_000 }, (_, k) => drawOf(String(k), 'type'));
    expect(Math.min(...draws)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...draws)).toBeLessThan(1);
    expect(draws.reduce((sum, d) => sum + d, 0) / draws.length).toBeCloseTo(0.5, 1);
  });
});

describe('runsOf', () => {
  const runs = (houses: House[], sides = houses.map((_, k) => side(k))) =>
    runsOf(houses, sides).map((run) => run.map((h) => h.bid));

  it('takes neighbours of the same time and height, in the order they stand', () => {
    const houses = row(5);
    expect(runs([houses[3], houses[0], houses[4], houses[2], houses[1]])).toEqual([
      ['b000', 'b001', 'b002', 'b003', 'b004']
    ]);
  });

  it('breaks at more than a year or a metre between neighbours, or an unknown year', () => {
    expect(runs(row(4, (k) => ({ year: [1910, 1911, 1913, 1913][k] })))).toEqual([
      ['b000', 'b001'],
      ['b002', 'b003']
    ]);
    expect(runs(row(4, (k) => ({ streetRoofM: [9, 10, 11.2, 11.2][k] })))).toEqual([
      ['b000', 'b001'],
      ['b002', 'b003']
    ]);
    expect(runs(row(2, () => ({ year: null })))).toEqual([['b000'], ['b001']]);
  });

  it('breaks at a gap of more than 1 m', () => {
    const at = (gap: number) => [side(0), side(1, { a: [side(0).b[0] + gap, 0] })];
    expect(runs(row(2), at(1))).toHaveLength(1);
    expect(runs(row(2), at(1.1))).toHaveLength(2);
  });

  it('stays on one side of one street', () => {
    expect(runs(row(2), [side(0), side(1, { cnn: '200', street: 'SIDE ST' })])).toHaveLength(2);
    // The next segment of the same street is that street.
    expect(runs(row(2), [side(0), side(1, { cnn: '101' })])).toHaveLength(1);
    // Round a corner, and a cottage behind.
    const { b } = side(0);
    expect(runs(row(2), [side(0), side(1, { a: b, b: [b[0], 7] })])).toHaveLength(2);
    expect(runs(row(2), [side(0), side(1, { a: [b[0], 20], b: [b[0] + 7, 20] })])).toHaveLength(2);
  });

  it('uses main sides only, and leaves no house out', () => {
    const houses = row(3);
    const sides = [side(0), side(1, { role: 'corner' }), side(2)];
    expect(runs(houses, sides)).toEqual([['b000'], ['b001'], ['b002']]);
  });

  it('ends on a round block', () => {
    // Twelve houses round a circle, each side ending where the next one starts.
    const at = (k: number): Pt => {
      const angle = (k * Math.PI) / 6;
      return [14 * Math.cos(angle), 14 * Math.sin(angle)];
    };
    const sides = Array.from({ length: 12 }, (_, k) => side(k, { a: at(k), b: at(k + 1) }));
    const [run, ...others] = runs(row(12), sides);
    expect(others).toEqual([]);
    expect(run).toHaveLength(12);
  });
});

describe('drawTypes', () => {
  const alone = (houses: House[]) => houses.map((h) => [h]);

  it('draws in proportion to the likelihoods', () => {
    const houses = Array.from({ length: 10_000 }, (_, k) => house(k, { lot: `${k}` }));
    const types = drawTypes(alone(houses), same(houses, chances({ FCB: 0.7, MR: 0.3 })));
    const share = [...types.values()].filter((t) => t === 'FCB').length / houses.length;
    expect(Math.abs(share - 0.7)).toBeLessThan(0.02);
  });

  it('draws only types open in the year, whatever is likeliest', () => {
    const houses = row(200);
    const types = drawTypes(alone(houses), same(houses, chances({ MB: 0.9, FCB: 0.06, GB: 0.04 })));
    expect(new Set(types.values())).toEqual(new Set(['FCB', 'GB']));
    const old = [house(0, { year: 1880 })];
    expect([...drawTypes([old], same(old, chances({ MB: 1 }))).values()]).toEqual(['GB']);
  });

  it('never draws OT, and gives a house read as OT its likeliest other type', () => {
    const p = chances({ OT: 0.8, MB: 0.11, MR: 0.05, FCB: 0.04 });
    const houses = row(100);
    expect([...drawTypes(alone(houses), same(houses, p)).values()]).not.toContain('OT');
    const read = [house(0, { reading: reading('OT') })];
    // MB was not built in 1910.
    expect([...drawTypes([read], same(read, p)).values()]).toEqual(['MR']);
  });

  it('gives a run with no reading one draw, from its mean likelihoods', () => {
    // Each house alone would draw either type; over many runs of two the mean decides.
    const sure = [chances({ FCB: 1 }), chances({ MR: 0.4, FCB: 0.6 })];
    let mr = 0;
    for (let k = 0; k < 4000; k++) {
      const run = [house(0, { lot: `a${k}` }), house(1, { lot: `b${k}` })];
      const types = drawTypes([run], new Map(run.map((h, i) => [h.bid, sure[i]])));
      expect(types.get('b000')).toBe(types.get('b001'));
      if (types.get('b000') === 'MR') mr++;
    }
    expect(Math.abs(mr / 4000 - 0.2)).toBeLessThan(0.02);
  });

  it('draws for a run only types open in every year of it', () => {
    for (let k = 0; k < 50; k++) {
      const run = [house(0, { lot: `${k}`, year: 1940 }), house(1, { lot: `x${k}`, year: 1941 })];
      const types = drawTypes([run], same(run, chances({ PB: 0.9, OG: 0.1 })));
      expect([...types.values()]).toEqual(['OG', 'OG']);
    }
  });

  it('gives each unread house the type of the nearest read house of its run', () => {
    const run = row(7, (k) =>
      k === 1 ? { reading: reading('GB') } : k === 5 ? { reading: reading('FC') } : {}
    );
    const types = drawTypes([run], same(run, chances({ FCB: 1 })));
    expect(run.map((h) => types.get(h.bid))).toEqual(['GB', 'GB', 'GB', 'GB', 'FC', 'FC', 'FC']);
  });

  it("keeps a read house's type outside the type's years, and gives it to its neighbours", () => {
    const run = row(2, (k) => (k === 0 ? { reading: reading('MB') } : {}));
    const types = drawTypes([run], same(run, chances({ FCB: 1 })));
    expect([...types.values()]).toEqual(['MB', 'MB']);
  });

  it('gives a house read as Craftsman by its note that type', () => {
    const run = [house(0, { reading: reading('GB', { note: 'craftsman' }) })];
    expect(drawTypes([run], same(run, chances({ GB: 1 }))).get('b000')).toBe('CR');
  });

  it('says which house the model gave no likelihoods', () => {
    expect(() => drawTypes([[house(3)]], new Map())).toThrow('b003 has no likelihoods');
  });
});

describe('floorsFit', () => {
  it('allows 2.4 to 4.5 m a floor', () => {
    expect([1, 2, 3, 4].map((n) => floorsFit(n, 9))).toEqual([false, true, true, false]);
    expect(floorsFit(1, 4.5)).toBe(true);
    expect(floorsFit(1, 4.6)).toBe(false);
    for (const h of [0, -3, NaN]) expect(floorsFit(1, h)).toBe(false);
  });
});

describe('recordOf', () => {
  const read = (o: Partial<Reading>, h: Partial<House> = {}) =>
    house(0, { reading: reading('FCB', o), ...h });
  const whole = (r: FrontRecord) => {
    expect(Object.keys(r).sort()).toEqual(
      `bay bays bid doorLevel doorSide entry floors garage lot overhang roof shop source stair tone
       type`.split(/\s+/)
    );
    for (const [key, value] of Object.entries(r)) {
      expect(value, key).not.toBeNull();
      expect(value, key).not.toBeUndefined();
      expect(value, key).not.toBeNaN();
    }
  };

  it('keeps read floors that fit and guesses again those that do not', () => {
    const floors = (n: number | null, streetRoofM: number, guess = GUESS.floors) =>
      record(read({ floors: n }, { streetRoofM }), { floors: guess }).floors;
    expect(floors(3, 9)).toBe(3);
    expect(floors(2, 9)).toBe(2);
    expect(floors(1, 9)).toBe(3);
    expect(floors(null, 9)).toBe(3);
    // Two is the only fit of 6 m, however likely three is.
    expect(floors(3, 6)).toBe(2);
    // Nothing the model names fits 30 m: the count that suits the height.
    expect(floors(3, 30)).toBe(9);
    // None fits 2 m, nor a roof at or below the pavement.
    for (const low of [2, 0, -4.2, NaN]) expect(floors(3, low)).toBe(1);
    expect(floors(1, 4.7)).toBe(1);
  });

  it('fills only "?" fields of a read house', () => {
    const all = read({
      floors: 2,
      roof: 'hip',
      bay: 'round',
      bays: 2,
      doorSide: 'centre',
      doorLevel: 'ground',
      entry: 'porch',
      stair: 'inside',
      garage: 'double',
      shop: true,
      overhang: true,
      tone: 'dark'
    });
    const { lot: _lot, cnn: _cnn, note: _note, type: _type, ...fields } = all.reading!;
    expect(record(all)).toEqual({
      bid: 'b000',
      lot: '0001000',
      source: 'read',
      type: 'FCB',
      ...fields
    });
    const got = record(read({ garage: null, shop: null, entry: null, tone: 'dark' }));
    expect(got).toMatchObject({ garage: 'none', shop: false, entry: 'recessed', tone: 'dark' });
  });

  it('fills with values that go together', () => {
    expect(record(read({ bay: 'none', bays: null }))).toMatchObject({ bay: 'none', bays: 0 });
    expect(record(read({ bay: 'square', bays: null }), { bays: [['0', 1]] }).bays).toBe(1);
    const door = (o: Partial<Reading>) => {
      const { doorLevel, stair } = record(read(o));
      return [doorLevel, stair];
    };
    expect(door({ doorLevel: 'ground', stair: null })).toEqual(['ground', 'none']);
    expect(door({ doorLevel: null, stair: 'none' })).toEqual(['ground', 'none']);
    expect(door({ doorLevel: null, stair: 'side' })).toEqual(['upper', 'side']);
    // A reading stands, odd as it is.
    expect(door({ doorLevel: 'ground', stair: 'straight' })).toEqual(['ground', 'straight']);
  });

  it("follows a read neighbour's door side in a run", () => {
    const run = row(12, (k) =>
      k === 2
        ? { reading: reading('FCB', { doorSide: 'centre' }) }
        : k === 9
          ? { reading: reading('FCB', { doorSide: 'right' }) }
          : k === 6
            ? { reading: reading('FCB', { doorSide: null }) }
            : {}
    );
    const sides = run.map((h) => record(h, {}, run).doorSide);
    expect(sides).toEqual([...Array(6).fill('centre'), ...Array(6).fill('right')]);
  });

  it('varies door side, roof edge and tone within a run', () => {
    const run = row(12);
    const records = run.map((h) => record(h, {}, run));
    for (const [field, values] of [
      ['doorSide', ['left', 'right']],
      ['roof', ['cornice', 'gable']],
      ['tone', ['light', 'mid']]
    ] as const) {
      const seen = records.map((r) => r[field] as string);
      // Values under 0.15 are not used.
      expect(new Set(seen), field).toEqual(new Set(values));
      for (const v of values)
        expect(seen.filter((s) => s === v).length, `${field} ${v}`).toBeGreaterThanOrEqual(2);
    }
    for (const field of ['bay', 'garage', 'stair', 'floors'] as const)
      expect(new Set(records.map((r) => r[field])).size, field).toBe(1);
  });

  it('takes the likeliest value when none reaches 0.15', () => {
    const tone: FieldGuess['tone'] = [
      ['mid', 0.14],
      ['dark', 0.1]
    ];
    expect(record(house(0), { tone }).tone).toBe('mid');
  });

  it('gives a house with no year, units, address or landuse a whole record', () => {
    const bare = house(0, { year: null, units: null, useCode: null, streetRoofM: -3 });
    const types = drawTypes([[bare]], same([bare], chances({ GB: 0.5, OT: 0.5 })));
    const got = recordOf(bare, types.get('b000')!, GUESS, [bare]);
    whole(got);
    expect(got).toMatchObject({ source: 'guessed', type: 'GB', floors: 1 });
    whole(record(read({ floors: null, roof: null, bay: null, bays: null, shop: null })));
  });

  it('says which field has no guess', () => {
    expect(() => record(house(0), { entry: [] })).toThrow('b000 has no guess of entry');
  });
});
