import { describe, expect, it } from 'vitest';
import { blockCount, lotsOn } from './facts';
import {
  landLots,
  lotChanges,
  MOST_LOTS_COMBINED,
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
        parcel('VACSTJES')
      ],
      []
    );
    expect(blockCount(lots)).toBe(2);
  });
});
