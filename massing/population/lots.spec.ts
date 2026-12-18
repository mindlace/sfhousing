import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTableFromRows, openDuck, type CellValue, type Duck } from '../../pipeline/lib/duck';
import {
  applyLotRules,
  neighbourPairs,
  removalsOf,
  sameGroundGroups,
  staleNotSameGround,
  NOT_SAME_GROUND,
  type ShapedLot
} from './lots';

type RollRow = [
  year: number,
  parcel: string,
  use: string,
  propertyClass: string,
  built: number | null,
  units: number
];

let db: Duck;

/** Square map lots: id, x, y, side, as the `parcels` table. */
async function squares(rows: [id: string, x: number, y: number, size: number][]): Promise<void> {
  const square = ([id, x, y, s]: [string, number, number, number]) =>
    `('${id}', ST_GeomFromText('POLYGON((${x} ${y}, ${x + s} ${y}, ${x + s} ${y + s}, ${x} ${y + s}, ${x} ${y}))'))`;
  await db.run(
    `CREATE OR REPLACE TABLE parcels AS SELECT * FROM (VALUES ${rows.map(square).join(', ')}) AS t(id, geom)`
  );
}

beforeEach(async () => {
  db = await openDuck();
});
afterEach(() => db.close());

/** The synthetic tables applyLotRules reads; every lot is 300 m² unless given. */
async function tables(
  roll: RollRow[],
  blklots: [blklot: string, mapblklot: string][],
  completions: [blocklot: string, units: number, year: number][] = [],
  areas: Record<string, number> = {},
  groups: [id: string, groupId: string, outlineId?: string][] = []
): Promise<void> {
  await createTableFromRows(
    db,
    'lot_groups',
    [
      ['id', 'VARCHAR'],
      ['group_id', 'VARCHAR'],
      ['outline_id', 'VARCHAR']
    ],
    groups.map(([id, group, outline]) => [id, group, outline ?? group])
  );
  await createTableFromRows(
    db,
    'src_roll',
    [
      ['closed_roll_year', 'INTEGER'],
      ['parcel_number', 'VARCHAR'],
      ['use_code', 'VARCHAR'],
      ['property_class_code', 'VARCHAR'],
      ['year_property_built', 'INTEGER'],
      ['number_of_units', 'INTEGER']
    ],
    roll as CellValue[][]
  );
  await createTableFromRows(
    db,
    'blklots',
    [
      ['blklot', 'VARCHAR'],
      ['mapblklot', 'VARCHAR']
    ],
    blklots
  );
  const lots = [...new Set(blklots.map(([, m]) => m))];
  await createTableFromRows(
    db,
    'lot_areas',
    [
      ['id', 'VARCHAR'],
      ['area_m2', 'DOUBLE']
    ],
    lots.map((id) => [id, areas[id] ?? 300])
  );
  await createTableFromRows(
    db,
    'completions',
    [
      ['blocklot', 'VARCHAR'],
      ['units', 'INTEGER'],
      ['year', 'INTEGER']
    ],
    completions
  );
}

interface PopulationRow {
  id: string;
  homes: number;
  year: number;
  last_year: number;
  homes_from: string;
  use_class: string;
  twin_ids: string;
}
const population = () =>
  db.all<PopulationRow>(
    'SELECT id, homes, year, last_year, homes_from, use_class FROM population_lots ORDER BY id'
  );

describe('the roll and completion rules', () => {
  it('sums homes over condo sublots and takes the latest roll year per parcel', async () => {
    await tables(
      [
        // a condo lot: two sublots of 3 homes each in 2025; the 2024 row of one says 9
        [2025, '0002002', 'MRES', 'D', 1925, 3],
        [2025, '0002003', 'MRES', 'D', 1931, 3],
        [2024, '0002002', 'MRES', 'D', 1925, 9],
        // a parcel the roll last saw in 2019 still counts, with that year's homes
        [2019, '0003001', 'SRES', 'F', 1950, 2]
      ],
      [
        ['0002002', '0002001'],
        ['0002003', '0002001'],
        ['0003001', '0003001']
      ]
    );
    await applyLotRules(db);
    expect(await population()).toEqual([
      {
        id: '0002001',
        homes: 6,
        year: 1925,
        last_year: 1931,
        homes_from: 'roll',
        use_class: 'residential'
      },
      {
        id: '0003001',
        homes: 2,
        year: 1950,
        last_year: 1950,
        homes_from: 'roll',
        use_class: 'residential'
      }
    ]);
  });

  it('admits a residential hotel by class RH and refuses offices with two flats', async () => {
    await tables(
      [
        [2025, '0010001', 'COMH', 'RH', 1912, 80],
        [2025, '0011001', 'COMO', 'O', 1960, 2]
      ],
      [
        ['0010001', '0010001'],
        ['0011001', '0011001']
      ]
    );
    await applyLotRules(db);
    const rows = await population();
    expect(rows.map((r) => [r.id, r.use_class])).toEqual([['0010001', 'residential-hotel']]);
  });

  it('leaves out year 1900 and a lot whose last parcel was built in 2023', async () => {
    await tables(
      [
        [2025, '0020001', 'MRES', 'D', 1900, 4],
        [2025, '0021002', 'MRES', 'D', 1950, 2],
        [2025, '0021003', 'MRES', 'D', 2023, 2],
        [2025, '0022001', 'MRES', 'D', 1901, 4],
        // a year past its roll year is no year: the lot's years are the other parcel's
        [2025, '0023002', 'MRES', 'D', 1910, 2],
        [2025, '0023003', 'MRES', 'D', 2031, 2]
      ],
      [
        ['0020001', '0020001'],
        ['0021002', '0021001'],
        ['0021003', '0021001'],
        ['0022001', '0022001'],
        ['0023002', '0023001'],
        ['0023003', '0023001']
      ]
    );
    const counts = await applyLotRules(db);
    expect((await population()).map((r) => [r.id, r.year, r.last_year])).toEqual([
      ['0022001', 1901, 1901],
      ['0023001', 1910, 1910]
    ]);
    expect(counts.rollYearsOutOfRange).toBe(1);
  });

  it('leaves out a lot of 20,000 m² or more', async () => {
    await tables(
      [
        [2025, '0030001', 'MRES', 'D', 1960, 400],
        [2025, '0031001', 'MRES', 'D', 1960, 400]
      ],
      [
        ['0030001', '0030001'],
        ['0031001', '0031001']
      ],
      [],
      { '0030001': 20000, '0031001': 19999 }
    );
    await applyLotRules(db);
    expect((await population()).map((r) => r.id)).toEqual(['0031001']);
  });

  it('adds a completion-record lot only when the roll shows fewer than two homes', async () => {
    await tables(
      [
        [2025, '0040001', 'MRES', 'D', 2010, 1],
        [2025, '0041001', 'MRES', 'D', 2011, 10]
      ],
      [
        ['0040001', '0040001'],
        ['0041001', '0041001'],
        ['0042001', '0042001'],
        ['0043001', '0043001'],
        ['0044001', '0044001']
      ],
      [
        ['0040001', 12, 2010], // roll shows 1: added with the record's homes and year
        ['0041001', 5, 2012], // roll shows 10: the roll's lot stays, nothing added
        ['0042001', 30, 2023], // completed after 2022
        ['0043001', 1, 2015], // one home
        ['0044001', 20, 2008],
        ['0044001', 4, 2016], // two records on one lot: summed, the first year
        ['9999001', 8, 2010] // no active lot
      ]
    );
    const counts = await applyLotRules(db);
    expect((await population()).map((r) => [r.id, r.homes, r.year, r.homes_from])).toEqual([
      ['0040001', 12, 2010, 'completions'],
      ['0041001', 10, 2011, 'roll'],
      ['0044001', 24, 2008, 'completions']
    ]);
    expect(counts).toMatchObject({
      fromRoll: 1,
      completionsAdded: 2,
      completionRowsWithoutLot: 1
    });
  });
});

describe('removals', () => {
  it('removes for no LiDAR shape, under 20% built and floor per home outside 15 to 320, and counts each', () => {
    const lot = (lotId: string, change: Partial<ShapedLot>): ShapedLot => ({
      lotId,
      hasShape: true,
      builtShare: 0.6,
      floorAreaM2: 1000,
      homes: 10,
      ...change
    });
    const rows = [
      lot('a', { hasShape: false, builtShare: 0 }),
      lot('b', { builtShare: 0.19 }),
      lot('c', { floorAreaM2: 3210 }), // 321 m² a home
      lot('d', {}), // 100 m² a home: stays
      lot('e', { floorAreaM2: 150, builtShare: 0.2 }), // 15 m² a home, 20% built: stays
      lot('f', { floorAreaM2: 3200 }) // 320 m² a home: stays
    ];
    expect(removalsOf(rows).map((r) => r.reason)).toEqual([
      'no-lidar-shape',
      'under-20pct-built',
      'floor-per-home-outside'
    ]);
    expect(removalsOf(rows).map((r) => r.lotId)).toEqual(['a', 'b', 'c']);
  });

  it('gives a lot only its first fault', () => {
    const removals = removalsOf([
      { lotId: 'x', hasShape: true, builtShare: 0.1, floorAreaM2: 10, homes: 10 }
    ]);
    expect(removals).toEqual([{ reason: 'under-20pct-built', lotId: 'x' }]);
  });
});

describe('twin lots: one outline under two map lots', () => {
  it('counts a two-lot condo once with all its homes', async () => {
    await tables(
      [
        [2025, '0503112', 'MRES', 'D', 1985, 1],
        [2025, '0503114', 'MRES', 'D', 1984, 7],
        [2025, '0503115', 'MRES', 'D', 1986, 7]
      ],
      [
        ['0503112', '0503112'],
        ['0503113', '0503113'],
        ['0503114', '0503113'],
        ['0503115', '0503113']
      ],
      [],
      {},
      [
        ['0503112', '0503112'],
        ['0503113', '0503112']
      ]
    );
    await applyLotRules(db);
    expect(await population()).toEqual([
      {
        id: '0503112',
        homes: 15,
        year: 1984,
        last_year: 1986,
        homes_from: 'roll',
        use_class: 'residential'
      }
    ]);
    const [row] = await db.all<{ twin_ids: string }>('SELECT twin_ids FROM population_lots');
    expect(row.twin_ids).toBe('0503113');
  });

  it('counts a group whose second lot holds one home, though neither passes alone', async () => {
    await tables(
      [
        [2025, '0600010', 'COMO', 'O', 1912, 1],
        [2025, '0600011', 'MRES', 'D', 1914, 1]
      ],
      [
        ['0600010', '0600010'],
        ['0600011', '0600011']
      ],
      [],
      {},
      [
        ['0600010', '0600010'],
        ['0600011', '0600010']
      ]
    );
    await applyLotRules(db);
    expect((await population()).map((r) => [r.id, r.homes, r.year, r.use_class])).toEqual([
      ['0600010', 2, 1912, 'residential']
    ]);
  });

  it('lets a completion row on any lot of the group count for the group, never over the roll', async () => {
    await tables(
      [
        [2025, '0700001', 'MRES', 'D', 2012, 1],
        [2025, '0710002', 'MRES', 'D', 2014, 6]
      ],
      [
        ['0700001', '0700001'],
        ['0700002', '0700002'],
        ['0710001', '0710001'],
        ['0710002', '0710002']
      ],
      [
        ['0700002', 40, 2012], // the group's roll shows 1 home: the record's 40 count
        ['0710001', 9, 2014] // the group's roll shows 6: nothing added
      ],
      {},
      [
        ['0700001', '0700001'],
        ['0700002', '0700001'],
        ['0710001', '0710001'],
        ['0710002', '0710001']
      ]
    );
    await applyLotRules(db);
    expect((await population()).map((r) => [r.id, r.homes, r.homes_from])).toEqual([
      ['0700001', 40, 'completions'],
      ['0710001', 6, 'roll']
    ]);
  });

  it('groups lots sharing over half of the larger, and leaves containers and slivers alone', async () => {
    await squares([
      ['0001002', 0, 0, 20],
      ['0001001', 0, 0, 20],
      ['0001003', 0.1, 0, 20],
      ['0001004', 20, 0, 20], // touches 0001001-3
      ['0001005', 36, 0, 20], // overlaps 0001004 by a fifth of either
      ['0002001', 102, 2, 16], // inside 0002002, 64% of it: the same ground
      ['0002002', 100, 0, 20],
      ['0004001', 300, 0, 10], // inside 0004002 but a ninth of it: a container, not one building
      ['0004002', 300, 0, 30],
      ['0003001', 200, 0, 20],
      ['0003002', 219.5, 0, 20] // a 0.5 m sliver over 0003001: 2.5% of either
    ]);
    const groups = await sameGroundGroups(db);
    // 0001001-3 are one outline; 0002001 joins 0002002 under the lower id, with the larger lot's
    // outline
    expect(groups).toEqual([
      ['0001001', '0001001', '0001001'],
      ['0001002', '0001001', '0001001'],
      ['0001003', '0001001', '0001001'],
      ['0002001', '0002001', '0002002'],
      ['0002002', '0002001', '0002002']
    ]);
    const [{ n }] = await db.all<{ n: number }>('SELECT count(*) AS n FROM lot_groups');
    expect(n).toBe(5);
  });

  it('never merges a listed pair, nor leaves it out of neighbours', async () => {
    await squares([
      ['0006001', 0, 0, 20], // 64% of 0006002: same ground by the rule, but listed
      ['0006002', 0, 0, 25]
    ]);
    const listed = [{ a: '0006001', b: '0006002', reason: 'a container' }];
    expect(await sameGroundGroups(db, listed)).toEqual([]);
    const { pairs, sameGround } = await neighbourPairs(db, ['0006001'], listed);
    expect(pairs).toEqual([{ id: '0006001', neighbour: '0006002' }]);
    expect(sameGround).toBe(0);
    expect(await staleNotSameGround(db, listed)).toEqual([]);
  });

  it('names a listed pair the rule would no longer join', async () => {
    await squares([
      ['0007001', 0, 0, 20],
      ['0007002', 30, 0, 20] // apart
    ]);
    const listed = [{ a: '0007001', b: '0007002', reason: 'once a container' }];
    expect(await staleNotSameGround(db, listed)).toEqual(listed);
  });

  it('lists 0300021 and 0300025 as not the same ground', () => {
    expect(NOT_SAME_GROUND.map(({ a, b }) => [a, b])).toEqual([['0300021', '0300025']]);
    expect(NOT_SAME_GROUND[0].reason).toMatch(/0300022/);
  });

  it("keeps a nested group under the lowest id with the larger lot's area", async () => {
    await tables(
      [
        [2025, '1424049', 'MRES', 'D', 1906, 1],
        [2025, '1424050', 'MRES', 'D', 2020, 1]
      ],
      [
        ['1424049', '1424049'],
        ['1424050', '1424050']
      ],
      [],
      // the inner lot, with the lower id, is small; the outer lot is over 20,000 m²
      { '1424049': 166, '1424050': 25000 },
      [
        ['1424049', '1424049', '1424050'],
        ['1424050', '1424049', '1424050']
      ]
    );
    await applyLotRules(db);
    expect(await population()).toEqual([]);
    const [row] = await db.all<{ id: string; homes: number; outline_id: string }>(
      'SELECT id, homes, outline_id FROM roll_lots'
    );
    expect(row).toEqual({ id: '1424049', homes: 2, outline_id: '1424050' });
  });

  it('never gives a lot its same-ground lots as neighbours', async () => {
    await squares([
      ['0005001', 0, 0, 20],
      ['0005002', 20, 0, 20], // adjoins
      ['0005003', 2, 2, 16], // inside, 64% of it: same ground
      ['0005007', 0, 0, 40], // a container over 0005001 and more: a quarter of it, a neighbour
      ['0005004', -19.6, 0, 20], // a 0.4 m sliver over 0005001: a neighbour
      ['0005005', 20.3, 20.3, 10], // 0.42 m off the corner: a neighbour
      ['0005006', 60, 0, 20], // far
      ['0005008', -20, -20, 20], // twins off the corner, one building: given once, by the larger
      ['0005009', -19, -19, 19]
    ]);
    await sameGroundGroups(db);
    const { pairs, sameGround } = await neighbourPairs(db, ['0005001']);
    expect(pairs).toEqual([
      { id: '0005001', neighbour: '0005002' },
      { id: '0005001', neighbour: '0005004' },
      { id: '0005001', neighbour: '0005005' },
      { id: '0005001', neighbour: '0005007' },
      { id: '0005001', neighbour: '0005008' }
    ]);
    expect(sameGround).toBe(1);
  });
});
