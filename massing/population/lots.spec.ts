import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTableFromRows, openDuck, type CellValue, type Duck } from '../../pipeline/lib/duck';
import { applyLotRules, removalsOf, type ShapedLot } from './lots';

type RollRow = [
  year: number,
  parcel: string,
  use: string,
  propertyClass: string,
  built: number | null,
  units: number
];

let db: Duck;

beforeEach(async () => {
  db = await openDuck();
});
afterEach(() => db.close());

/** The synthetic tables applyLotRules reads; every lot is 300 m² unless given. */
async function tables(
  roll: RollRow[],
  blklots: [blklot: string, mapblklot: string][],
  completions: [blocklot: string, units: number, year: number][] = [],
  areas: Record<string, number> = {}
): Promise<void> {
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
}
const population = () => db.all<PopulationRow>('SELECT * FROM population_lots ORDER BY id');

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
