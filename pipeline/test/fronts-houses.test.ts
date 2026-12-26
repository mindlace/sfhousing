import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Duck } from '../lib/duck';
import { housesOf, lotsOfBuildings, trainingType, type House } from '../lib/fronts/houses';
import type { Reading } from '../lib/fronts/readings';
import type { StreetSide } from '../lib/fronts/sides';
import { loadSolidsDb } from '../steps/solids';
import { MINI } from './helpers';

const MISSION = { cnn: '1000', street: 'MISSION ST' };
const FIXTURE_AVE = { cnn: '2000', street: 'FIXTURE AVE' };

let db: Duck;

/** The side along a building's south wall, on Mission St with the pavement at `pavement` metres. */
async function southSide(
  bid: string,
  o: Partial<StreetSide> & { from?: number; pavement?: number } = {}
): Promise<StreetSide> {
  const { from = 0, pavement = 20, ...rest } = o;
  const [box] = await db.all<{ x0: number; x1: number; y0: number }>(
    `SELECT ST_XMin(geom) AS x0, ST_XMax(geom) AS x1, ST_YMin(geom) AS y0
     FROM buildings WHERE bid = '${bid}'`
  );
  return {
    bid,
    ordinal: 0,
    ...MISSION,
    a: [box.x0 + from, box.y0],
    b: [box.x1, box.y0],
    lengthM: box.x1 - box.x0 - from,
    strayM: 0,
    addresses: 1,
    role: 'main',
    toLotLineM: 5,
    pavementM: [pavement, pavement, pavement],
    ...rest
  };
}

function reading(lot: string, o: Partial<Reading> = {}): Reading {
  return {
    lot,
    cnn: MISSION.cnn,
    type: 'FCB',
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
const read = (...all: Reading[]): Map<string, Reading> => new Map(all.map((r) => [r.lot, r]));

const only = async (side: StreetSide, readings = read()): Promise<House> => {
  const [house, ...others] = await housesOf(db, [side], readings);
  expect(others).toEqual([]);
  return house;
};

describe('housesOf', () => {
  beforeEach(async () => {
    db = await loadSolidsDb({
      lockPath: join(MINI, 'sources.lock.json'),
      rawDir: join(MINI, 'raw'),
      byName: true,
      repoRoot: resolve('.'),
      fixture: true
    });
  }, 60_000);

  afterEach(() => db.close());

  it('describes a house from the sources and the boxes', async () => {
    const house = await only(await southSide('b01', { pavement: 19 }));
    expect(house).toMatchObject({
      bid: 'b01',
      lot: '3512001',
      block: '3512',
      year: 1912,
      useCode: 'SRES',
      units: 2,
      setbackM: 5,
      pitchedShare: 0,
      reading: null
    });
    expect(house.widthM).toBeCloseTo(6, 1);
    expect(house.areaM2).toBeCloseTo(120, 0);
    // The building's ground is at 20 m and its roof 12 m above that.
    expect([house.roofM, house.topM, house.streetRoofM]).toEqual([13, 13, 13]);
    expect(house.x).toBeCloseTo(50692.6, 1);
    expect(house.y).toBeCloseTo(25125.4, 1);
  });

  it('is ordered by building, and leaves out one with no main side, as a tower is given none', async () => {
    const sides = [
      await southSide('b04'),
      await southSide('b01'),
      await southSide('b06', { role: 'corner', ordinal: 1 })
    ];
    const houses = await housesOf(db, sides, read());
    expect(houses.map((h) => h.bid)).toEqual(['b01', 'b04']);
    expect(houses.map((h) => h.block)).toEqual(['3512', '0026T']);
  });

  it('takes a building that is not residential only with a reading', async () => {
    const side = await southSide('broad');
    expect(await housesOf(db, [side], read())).toEqual([]);
    const house = await only(side, read(reading('3512022')));
    expect(house).toMatchObject({ lot: '3512022', year: null, useCode: null, units: null });
    expect(house.reading?.type).toBe('FCB');
  });

  it('counts mixed homes and commercial use codes as residential', async () => {
    const side = await southSide('b03');
    expect((await only(side)).useCode).toBe('COMH');
    await db.run(`UPDATE src_roll SET use_code = 'IND' WHERE parcel_number = '8711023C'`);
    expect((await only(side)).useCode).toBe('IND'); // landuse MIXRES
    await db.run(`UPDATE src_landuse SET landuse = 'PDR' WHERE mapblklot = '8711023C'`);
    expect(await housesOf(db, [side], read())).toEqual([]);
    await db.run(`UPDATE src_roll SET use_code = 'COMR' WHERE parcel_number = '8711023C'`);
    expect((await only(side)).useCode).toBe('COMR');
  });

  it("adds a condominium's lots together, and reads each lot's last roll", async () => {
    expect(await only(await southSide('b02'))).toMatchObject({
      lot: '3512002',
      useCode: 'SRES',
      year: 1975,
      units: 3
    });
    // 900 units in 2024, 3 in 2025; lot 13 was last on the roll in 2024.
    expect((await only(await southSide('b04'))).units).toBe(3);
    expect((await only(await southSide('b13'))).units).toBe(5);
  });

  it('has no year where the roll holds an impossible one', async () => {
    await db.run(`UPDATE src_roll SET year_property_built = 0 WHERE parcel_number = '3512001'`);
    expect((await only(await southSide('b01'))).year).toBeNull();
  });

  describe('heights', () => {
    it('are the eaves of a pitched roof at the street, and its ridge at the top', async () => {
      const house = await only(await southSide('b13', { pavement: 30 }));
      expect(house.pitchedShare).toBe(1);
      expect(house.roofM).toBeCloseTo(6.9, 6);
      expect(house.topM).toBeCloseTo(9, 6);
      expect(house.streetRoofM).toBeCloseTo(4.9, 6);
    });

    it('are the false front at the street', async () => {
      const house = await only(await southSide('b02'));
      expect([house.roofM, house.topM]).toEqual([15, 16.5]);
      // The strip is half a metre deep.
      expect(house.streetRoofM).toBe(16.5);
    });

    it('find the street edge of a wall that stands 1.9 m behind the front line', async () => {
      const { a, b } = await southSide('b02');
      const side = await southSide('b02', { a: [a[0], a[1] - 1.9], b: [b[0], b[1] - 1.9] });
      expect((await only(side)).streetRoofM).toBe(16.5);
    });

    it('count from the middle of a sloping pavement', async () => {
      const house = await only(await southSide('b01', { pavementM: [18, 19, 20, 21, 30] }));
      expect(house.roofM).toBe(12);
    });

    it('take the ground under a building that has none measured as the pavement', async () => {
      await db.run(`UPDATE bx_roofs SET ground_m = NULL WHERE bid = 'b01'`);
      expect((await only(await southSide('b01', { pavement: 90 }))).roofM).toBe(12);
    });
  });

  describe('which building a reading is of', () => {
    const both = async (house: Partial<StreetSide>, shed: Partial<StreetSide>) => {
      await db.run(`UPDATE pieces SET parcel_id = '3512001' WHERE bid = 'broad'`);
      const sides = [await southSide('b01', house), await southSide('broad', shed)];
      const houses = await housesOf(db, sides, read(reading('3512001')));
      return Object.fromEntries(houses.map((h) => [h.bid, h.reading !== null]));
    };

    it("is the lot's building with the longest side on the read street", async () => {
      expect(await both({ lengthM: 6 }, { lengthM: 5 })).toEqual({ b01: true, broad: false });
      expect(await both({ lengthM: 5 }, { lengthM: 6 })).toEqual({ b01: false, broad: true });
    });

    it('leaves out sides on another street', async () => {
      expect(await both({ lengthM: 9, ...FIXTURE_AVE }, { lengthM: 5 })).toEqual({
        b01: false,
        broad: true
      });
    });

    it('takes the next segment of the read street as that street', async () => {
      expect(await both({ lengthM: 9, cnn: '1001' }, { lengthM: 5 })).toEqual({
        b01: true,
        broad: false
      });
    });

    it('is none when no side is on the read street', async () => {
      const side = await southSide('b01', FIXTURE_AVE);
      expect((await only(side, read(reading('3512001')))).reading).toBeNull();
    });

    it('is not a building that only reaches over the lot line', async () => {
      // 40 m2: a third of the building, and an eighth of the lot.
      await db.run(`INSERT INTO pieces SELECT 'b02', '3512001', geom, 40, height_m, base_m, hs
                    FROM pieces WHERE bid = 'b02'`);
      const sides = [await southSide('b01'), await southSide('b02', { lengthM: 60 })];
      const houses = await housesOf(db, sides, read(reading('3512001')));
      expect(houses.map((h) => h.reading?.lot)).toEqual(['3512001', undefined]);
      expect((await lotsOfBuildings(db)).get('b02')).toEqual(['3512002']);
      expect((await lotsOfBuildings(db)).get('b10')).toEqual(['3512010', '3512011']);
    });
  });

  describe('a building on several lots', () => {
    const readings = read(reading('3512010', { type: 'AP' }), reading('3512011', { type: 'MB' }));

    it('takes the reading of the lot with most of its main side', async () => {
      const house = await only(await southSide('b10', { from: 3 }), readings);
      expect([house.lot, house.reading?.type]).toEqual(['3512011', 'MB']);
    });

    it('takes the reading there is', async () => {
      const house = await only(
        await southSide('b10', { from: 3 }),
        read(reading('3512010', { type: 'AP' }))
      );
      expect([house.lot, house.reading?.type]).toEqual(['3512010', 'AP']);
    });

    it('is on the residential lot with most of its main side when none is read', async () => {
      const side = await southSide('b10', { from: 3 });
      // Lot 11 is on the roll as the government's.
      expect((await only(side)).lot).toBe('3512010');
      await db.run(`UPDATE src_roll SET use_code = 'MRES' WHERE parcel_number = '3512011'`);
      expect(await only(side)).toMatchObject({ lot: '3512011', year: 1955, units: 0 });
    });
  });
});

describe('trainingType', () => {
  const house = (type: Reading['type'], year: number | null, o: Partial<Reading> = {}): House => ({
    bid: 'b',
    lot: '0001001',
    block: '0001',
    year,
    useCode: 'SRES',
    units: 1,
    widthM: 7.6,
    setbackM: 0,
    areaM2: 100,
    roofM: 7,
    topM: 8,
    streetRoofM: 7,
    pitchedShare: 0,
    x: 0,
    y: 0,
    reading: reading('0001001', { type, ...o })
  });
  const sloped = { roof: 'slope', floors: 2 } as const;

  it('is the type that was read', () => {
    expect(trainingType(house('FCB', 1910))).toBe('FCB');
    expect(trainingType(house('OT', 1910))).toBe('OT');
  });

  it.each(['Craftsman gable, no bay', 'wide Tudor, large side gable', 'side-gabled house'])(
    'is Craftsman by the note "%s", whatever the type and the year',
    (note) => {
      expect(trainingType(house('MR', 1950, { note }))).toBe('CR');
    }
  );

  it.each(['tile strip beside gable', 'side slope beside gable'])(
    'keeps its type with the note "%s"',
    (note) => {
      expect(trainingType(house('MR', 1930, { note }))).toBe('MR');
    }
  );

  it.each(['GB', 'CT', 'FC', 'DH', 'OT'] as const)(
    'is Craftsman for a low %s with a sloped street roof, up to 1925 or with no year',
    (type) => {
      expect(trainingType(house(type, 1925, sloped))).toBe('CR');
      expect(trainingType(house(type, null, sloped))).toBe('CR');
      expect(trainingType(house(type, 1926, sloped))).toBe(type);
    }
  );

  it('is not Craftsman for other types, taller houses or other roofs', () => {
    for (const type of ['OG', 'PB', 'SS', 'MR'] as const)
      expect(trainingType(house(type, 1920, sloped))).toBe(type);
    expect(trainingType(house('DH', 1920, { ...sloped, floors: 3 }))).toBe('DH');
    expect(trainingType(house('DH', 1920, { ...sloped, floors: null }))).toBe('DH');
    expect(trainingType(house('DH', 1920, { ...sloped, roof: 'gable' }))).toBe('DH');
  });

  it('throws for a house with no reading', () => {
    expect(() => trainingType({ ...house('GB', 1900), reading: null })).toThrow('no reading');
  });
});
