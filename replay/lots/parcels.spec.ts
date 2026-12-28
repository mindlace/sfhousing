import { describe, expect, it } from 'vitest';
import { blockCount, lotsOn } from './facts';
import {
  landLots,
  lotChanges,
  MOST_LOTS_COMBINED,
  outlineAreas,
  type HeightDistrict,
  type ParcelRow
} from './parcels';

/** A parcel `east` metres along from the others. */
function parcel(blklot: string, o: Partial<ParcelRow> & { east?: number } = {}): ParcelRow {
  const { east = 0, ...rest } = o;
  return {
    blklot,
    mapblklot: blklot,
    active: 'true',
    zoning_code: 'RH-1',
    date_rec_add: '',
    date_rec_drop: '',
    centroid_latitude: '37.77',
    centroid_longitude: String(-122.42 + east / 88_000),
    ...rest
  };
}
const retired = { active: 'false', date_rec_drop: '2010-06-01T00:00:00.000' };
const added = { date_rec_add: '2010-06-01T00:00:00.000' };

const read = (rows: ParcelRow[]) => {
  const lots = landLots(rows, []);
  return { lots: new Map(lots.map((l) => [l.lot, l])), changes: lotChanges(lots) };
};

describe('lots through time', () => {
  it('calls two lots made one a combination, and names what was there before', () => {
    const { lots, changes } = read([
      parcel('0001001', retired),
      parcel('0001002', { ...retired, east: 20 }),
      parcel('0001003', { ...added, east: 10 })
    ]);
    expect(changes).toEqual([
      { day: '2010-06-01', dropped: ['0001001', '0001002'], added: ['0001003'], combined: true }
    ]);
    expect(lotsOn('0001003', '2005-01-01', lots, changes)).toEqual(['0001001', '0001002']);
    expect(lotsOn('0001003', '2015-01-01', lots, changes)).toEqual(['0001003']);
    expect(lotsOn('0001003', '2010-06-01', lots, changes)).toEqual(['0001003']);
  });

  it('does not call one lot split into condominiums a combination', () => {
    const { changes } = read([
      parcel('0001001', retired),
      parcel('0001002', { ...retired, east: 1 }),
      parcel('0001003', added)
    ]);
    expect(changes).toMatchObject([{ combined: false }]);
  });

  it('does not call a block redrawn into as many lots a combination', () => {
    const { changes } = read([
      parcel('0001001', retired),
      parcel('0001002', { ...retired, east: 20 }),
      parcel('0001003', added),
      parcel('0001004', { ...added, east: 20 })
    ]);
    expect(changes).toMatchObject([{ combined: false }]);
  });

  it('calls a change that drops more than 20 lots a redrawn district, not a combination', () => {
    const merged = (count: number) =>
      read([
        ...Array.from({ length: count }, (_, i) =>
          parcel(`0001${String(i + 1).padStart(3, '0')}`, { ...retired, east: i * 20 })
        ),
        parcel('0001900', added)
      ]).changes;
    expect(MOST_LOTS_COMBINED).toBe(20);
    expect(merged(20)).toMatchObject([{ combined: true }]);
    expect(merged(21)).toMatchObject([{ combined: false }]);
  });

  it('counts a lot on both sides of a change on neither side', () => {
    const { changes } = read([
      parcel('0001001', retired),
      parcel('0001002', { ...retired, ...added, east: 20 })
    ]);
    expect(changes).toEqual([
      {
        day: '2010-06-01',
        dropped: ['0001001', '0001002'],
        added: ['0001002'],
        combined: false
      }
    ]);
  });

  it('gives only lots standing on the day', () => {
    const { lots, changes } = read([parcel('0001001', retired)]);
    expect(lotsOn('0001001', '2010-05-31', lots, changes)).toEqual(['0001001']);
    expect(lotsOn('0001001', '2010-06-01', lots, changes)).toEqual([]);
  });

  it('keeps changes to their block and day', () => {
    const { changes } = read([
      parcel('0001001', retired),
      parcel('0002001', added),
      parcel('0001002', { date_rec_add: '2011-01-01T00:00:00.000' })
    ]);
    expect(changes).toEqual([]);
  });

  it('follows a lot back through two changes, and gives none for a lot made of no lot', () => {
    const later = '2012-01-01T00:00:00.000';
    const { lots, changes } = read([
      parcel('0001001', retired),
      parcel('0001002', { ...retired, east: 20 }),
      parcel('0001003', { ...added, active: 'false', date_rec_drop: later }),
      parcel('0001004', { date_rec_add: later }),
      parcel('0009001', added)
    ]);
    expect(lotsOn('0001004', '2005-01-01', lots, changes)).toEqual(['0001001', '0001002']);
    expect(lotsOn('0009001', '2005-01-01', lots, changes)).toEqual([]);
    expect(lotsOn('0404404', '2005-01-01', lots, changes)).toEqual(['0404404']);
  });

  it('makes one land lot of its parcels, standing while any of them does', () => {
    const [lot, ...rest] = landLots(
      [
        parcel('0001001', { ...retired, zoning_code: 'NC' }),
        parcel('0001101', { mapblklot: '0001001', ...added }),
        parcel('0001102', { mapblklot: '0001001', date_rec_add: '2014-01-01T00:00:00.000' }),
        parcel('0001999', { mapblklot: '' })
      ],
      []
    );
    expect(rest).toEqual([]);
    expect(lot).toEqual({
      lot: '0001001',
      block: '0001',
      added: null,
      dropped: null,
      standing: true,
      centre: [-122.42, 37.77],
      zoningToday: 'NC',
      heightLimitTodayFt: null
    });
  });

  it('takes the height of the district that holds the centre', () => {
    const square = (east: number, gen_hght: string): HeightDistrict => ({
      gen_hght,
      polygons: [
        [
          [
            [-122.421 + east, 37.769],
            [-122.419 + east, 37.769],
            [-122.419 + east, 37.771],
            [-122.421 + east, 37.771],
            [-122.421 + east, 37.769]
          ]
        ]
      ]
    });
    const heights = [square(1, '80'), square(0, '40')];
    expect(landLots([parcel('0001001')], heights)[0].heightLimitTodayFt).toBe(40);
    expect(landLots([parcel('0001001')], [square(0, '9999')])[0].heightLimitTodayFt).toBeNull();
  });

  it('counts the blocks with a standing lot', () => {
    const lots = landLots(
      [
        parcel('0001001'),
        parcel('0001002'),
        parcel('0001A001'),
        parcel('0002001', retired),
        // Retired with no day recorded.
        parcel('0003001', { active: 'false' }),
        parcel('VACSTJES')
      ],
      []
    );
    expect(blockCount(lots)).toBe(2);
  });
});

describe('a split block', () => {
  /** A square outline of 20 m around a point `east` metres along, or with a hole of 10 m. */
  const outline = (east: number, holed = false): number[][][][] => {
    const ring = (half: number) => {
      const [x, y] = [-122.42 + east / 88_000, 37.77];
      const [dx, dy] = [half / 88_000, half / 111_000];
      return [
        [x - dx, y - dy],
        [x + dx, y - dy],
        [x + dx, y + dy],
        [x - dx, y + dy],
        [x - dx, y - dy]
      ];
    };
    return [holed ? [ring(10), ring(5)] : [ring(10)]];
  };
  // Block 0001 drops its lot; block 0001A adds two, and one more that goes the same day.
  const stillborn = parcel('0001A001', { ...retired, ...added });
  const split = (old: ParcelRow[], outlines: [string, number][] = [['0001A002', 0]]) => {
    const lots = landLots([...old, stillborn, parcel('0001A002', added)], []);
    const changes = lotChanges(lots, () => new Map(outlines.map(([l, e]) => [l, outline(e)])));
    return { lots: new Map(lots.map((l) => [l.lot, l])), changes };
  };

  it('leads back to the old block', () => {
    const { lots, changes } = split([parcel('0001001', retired)]);
    expect(changes).toEqual([
      {
        day: '2010-06-01',
        dropped: ['0001001', '0001A001'],
        added: ['0001A001', '0001A002'],
        combined: false
      }
    ]);
    expect(lotsOn('0001A002', '2005-01-01', lots, changes)).toEqual(['0001001']);
  });

  it('is not linked to the block of another number, or to another day', () => {
    const later = '2011-01-01T00:00:00.000';
    for (const old of [
      parcel('0002001', retired),
      parcel('0001001', { ...retired, date_rec_drop: later })
    ]) {
      expect(split([old]).changes).toMatchObject([{ dropped: ['0001A001'] }]);
    }
  });

  it('links each old lot by itself, only one that lay where a new lot is', () => {
    const { changes } = split([
      parcel('0001001', retired),
      parcel('0001002', { ...retired, east: 500 }),
      parcel('0001003', { ...retired, centroid_latitude: '', centroid_longitude: '' })
    ]);
    expect(changes).toMatchObject([{ dropped: ['0001001', '0001A001'] }]);
  });

  it('links nothing without an outline of the new lot, or into a hole of it', () => {
    const old = [parcel('0001001', retired)];
    expect(split(old, []).changes).toMatchObject([{ dropped: ['0001A001'] }]);
    const lots = landLots([...old, stillborn, parcel('0001A002', added)], []);
    const holed = () => new Map([['0001A002', outline(0, true)]]);
    expect(lotChanges(lots, holed)).toMatchObject([{ dropped: ['0001A001'] }]);
  });

  it('keeps a block that adds its own lots, or drops a real one, to itself', () => {
    const inside = () => new Map([['0001A002', outline(0)]]);
    const old = parcel('0001001', retired);
    const unlinked = (rows: ParcelRow[]) => lotChanges(landLots([old, ...rows], []), inside);
    // The old block adds a lot of its own, so its drops are its own change's.
    expect(
      unlinked([parcel('0001002', added), stillborn, parcel('0001A002', added)])
    ).toMatchObject([{ dropped: ['0001001'] }, { dropped: ['0001A001'] }]);
    expect(
      unlinked([parcel('0001A001', { ...retired, east: 40 }), parcel('0001A002', added)])
    ).toMatchObject([{ dropped: ['0001A001'] }]);
    // A block that drops nothing is not a change.
    expect(unlinked([parcel('0001A002', added)])).toEqual([]);
  });
});

describe('the area of an outline', () => {
  // Degrees of so many feet at 37.77 north.
  const METRES_A_FOOT = 0.3048;
  const north = (feet: number) => (feet * METRES_A_FOOT) / 110_992;
  const east = (feet: number) => (feet * METRES_A_FOOT) / 88_094;
  const square = (side: number, at = 0) => {
    const x = (feet: number) => -122.42 + east(feet + at);
    const y = (feet: number) => 37.77 + north(feet);
    return [
      [x(0), y(0)],
      [x(side), y(0)],
      [x(side), y(side)],
      [x(0), y(side)],
      [x(0), y(0)]
    ];
  };
  const page = (...features: [string, string, number[][][]][]) =>
    JSON.stringify({
      features: features.map(([mapblklot, blklot, rings]) => ({
        properties: { mapblklot, blklot },
        geometry: { type: 'MultiPolygon', coordinates: [rings] }
      }))
    });
  const measured = (pages: string[]) => outlineAreas(pages, () => true).areas;
  const within = (got: number | undefined, sqft: number) => {
    expect(got! / sqft).toBeCloseTo(1, 3);
  };

  it('measures a square on the ground in square feet, its hole taken off', () => {
    const got = measured([
      page(['0001001', '0001001', [square(100)]]),
      page(['0001002', '0001002', [square(100), square(50, 25)]])
    ]);
    within(got.get('0001001'), 10_000);
    within(got.get('0001002'), 7_500);
  });

  it('counts the outline its parcels share once, however its ring starts', () => {
    const ring = square(100);
    const turned = [...ring.slice(2, -1), ...ring.slice(0, 3)];
    const got = measured([
      page(['0001001', '0001101', [ring]], ['0001001', '0001102', [ring]]),
      page(['0001001', '0001103', [turned]])
    ]);
    within(got.get('0001001'), 10_000);
  });

  it('adds up the pieces of a lot with two outlines, and leaves out a parcel with none', () => {
    const got = measured([
      page(['0001001', '0001101', [square(100)]], ['0001001', '0001102', [square(10, 200)]]),
      JSON.stringify({ features: [{ properties: { mapblklot: '0001002' }, geometry: null }] })
    ]);
    within(got.get('0001001'), 10_100);
    expect(got.has('0001002')).toBe(false);
  });

  it('names the standing lots that share an outline with another standing lot', () => {
    const [one, two] = [square(100), square(100, 500)];
    const pages = [
      page(
        ['0001001', '0001001', [one]],
        ['0001002', '0001002', [one]],
        ['0001003', '0001003', [two]],
        // Retired: its outline is not another's.
        ['0001004', '0001004', [two]]
      )
    ];
    const got = outlineAreas(pages, (lot) => lot !== '0001004');
    expect([...got.shared].sort()).toEqual(['0001001', '0001002']);
    expect(got.areas.size).toBe(4);
  });
});
