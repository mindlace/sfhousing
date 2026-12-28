import { describe, expect, it } from 'vitest';
import { building } from '../test/make';
import { combinedBy, rollYearOf, siteBefore, type LotChange, type LotRow } from './facts';
import { MOST_LOTS_COMBINED } from './parcels';
import { tallyRoll, type RawRoll } from './roll';

const permit = (filed: string, certificate?: string) =>
  building({
    id: 'permit:a',
    lots: ['0001003'],
    events: { 'permit-filed': filed, ...(certificate ? { certificate } : {}) }
  });

const lotRow = (lot: string, added: string | null, dropped: string | null): [string, LotRow] => [
  lot,
  { lot, block: '0001', added, dropped, centre: null, zoningToday: null, heightLimitTodayFt: null }
];
const lots = new Map([
  lotRow('0001001', null, '2010-06-01'),
  lotRow('0001002', null, '2010-06-01'),
  lotRow('0001003', '2010-06-01', null)
]);
const changes: LotChange[] = [
  { day: '2010-06-01', dropped: ['0001001', '0001002'], added: ['0001003'], combined: true }
];

const rollRow = (parcel_number: string, o: Partial<RawRoll> = {}): RawRoll => ({
  closed_roll_year: '2008',
  parcel_number,
  use_code: 'COMO',
  property_class_code: 'O',
  number_of_units: '0.0',
  property_area: '1000.0',
  assessed_improvement_value: '1.0',
  lot_area: '2500.0',
  ...o
});
const tallies = (...rows: RawRoll[]) =>
  tallyRoll([rows], new Map(), () => true).rolls.get(2008) ?? new Map();

const site = (thing = permit('2009-03-01'), roll = tallies(rollRow('0001001'))) =>
  siteBefore(thing, { lots, changes, roll });

describe('the site before a building', () => {
  it('takes the roll of the year before the permit, never before 2007', () => {
    expect(rollYearOf(permit('2015-03-01'))).toBe(2014);
    expect(rollYearOf(permit('2008'))).toBe(2007);
    expect(rollYearOf(permit('2001-03-01'))).toBe(2007);
  });

  it('does not know the site of a building finished before the first roll', () => {
    expect(rollYearOf(permit('2004-01-01', '2006-12-31'))).toBeNull();
    expect(rollYearOf(permit('2004-01-01', '2007-01-01'))).toBe(2007);
    expect(site(permit('2004-01-01', '2006'))).toEqual({
      thing: 'permit:a',
      rollYear: null,
      lots: [],
      site: { combined: null, earlierUse: null, lotAreaSqft: null }
    });
  });

  it('reads the lots as they stood that year, summing their areas', () => {
    const roll = tallies(rollRow('0001001'), rollRow('0001002', { number_of_units: '2.0' }));
    expect(site(permit('2009-03-01'), roll)).toEqual({
      thing: 'permit:a',
      rollYear: 2008,
      lots: ['0001001', '0001002'],
      site: { combined: true, earlierUse: 'housing', lotAreaSqft: 5000 }
    });
  });

  it('gives no area when one of the lots is not on the roll', () => {
    expect(site()).toMatchObject({
      lots: ['0001001'],
      site: { combined: true, earlierUse: 'commercial', lotAreaSqft: null }
    });
    expect(site(permit('2009-03-01'), tallies())).toMatchObject({
      lots: [],
      site: { earlierUse: null, lotAreaSqft: null }
    });
  });

  // Added in 2014 and not yet on the 2015 roll, which the permit of 2016 takes.
  const late = new Map([
    lotRow('0001001', null, '2014-06-01'),
    lotRow('0001002', null, '2014-06-01'),
    lotRow('0001003', '2014-06-01', null)
  ]);
  const merged: LotChange[] = [{ ...changes[0], day: '2014-06-01' }];
  const lateSite = (...rows: RawRoll[]) =>
    siteBefore(permit('2016-03-01'), { lots: late, changes: merged, roll: tallies(...rows) });

  it('reads a lot the roll does not have yet from the lots it came from', () => {
    expect(lateSite(rollRow('0001001'), rollRow('0001002'))).toEqual({
      thing: 'permit:a',
      rollYear: 2015,
      lots: ['0001001', '0001002'],
      site: { combined: true, earlierUse: 'commercial', lotAreaSqft: 5000 }
    });
  });

  it('keeps the own row of a lot that has one, even without an area', () => {
    const got = lateSite(rollRow('0001003', { lot_area: '0.0' }), rollRow('0001001'));
    expect(got).toMatchObject({ lots: ['0001003'], site: { lotAreaSqft: null } });
  });

  it('does not know the site when the former lots are not on the roll either', () => {
    expect(lateSite(rollRow('0009001'))).toMatchObject({
      lots: [],
      site: { combined: true, earlierUse: null, lotAreaSqft: null }
    });
  });

  describe('through a redrawn district', () => {
    const old = Array.from({ length: MOST_LOTS_COMBINED + 1 }, (_, i) => `0001${String(i + 100)}`);
    const redrawn = (day: string, count = old.length) => ({
      lots: new Map([
        ...old.slice(0, count).map((lot) => lotRow(lot, null, day)),
        lotRow('0001003', day, null)
      ]),
      changes: [{ day, dropped: old.slice(0, count), added: ['0001003'], combined: false }]
    });
    const rows = old.map((lot) => rollRow(lot));
    const before = (day: string, filed: string, count?: number) =>
      siteBefore(permit(filed), { ...redrawn(day, count), roll: tallies(...rows) });

    it('gives no area for a site that leads through it, and one up to the limit', () => {
      expect(before('2010-06-01', '2009-03-01').site).toEqual({
        combined: false,
        earlierUse: 'commercial',
        lotAreaSqft: null
      });
      expect(before('2010-06-01', '2009-03-01', MOST_LOTS_COMBINED).site.lotAreaSqft).toBe(
        2500 * MOST_LOTS_COMBINED
      );
    });

    it('does not read a missing lot from before it', () => {
      expect(before('2014-06-01', '2016-03-01')).toMatchObject({ rollYear: 2015, lots: [] });
      expect(before('2014-06-01', '2016-03-01', MOST_LOTS_COMBINED).lots).toHaveLength(
        MOST_LOTS_COMBINED
      );
    });

    it('does not take a combination from behind it', () => {
      const earlier: LotChange = {
        day: '2008-01-01',
        dropped: ['0001900', '0001901'],
        added: [old[0]],
        combined: true
      };
      const all = [earlier, ...redrawn('2010-06-01').changes];
      expect(combinedBy('0001003', all, '2000-01-01', '2025-12-31')).toBe(false);
    });
  });

  it('counts a combination from ten years before the permit to the end of 2025', () => {
    expect(combinedBy('0001003', changes, '2010-06-01', '2025-12-31')).toBe(true);
    expect(combinedBy('0001003', changes, '2010-06-02', '2025-12-31')).toBe(false);
    expect(combinedBy('0001003', changes, '2000-01-01', '2010-05-31')).toBe(false);
    const split: LotChange = {
      day: '2012-01-01',
      dropped: ['0001003'],
      added: ['0001004'],
      combined: false
    };
    expect(combinedBy('0001004', [...changes, split], '2000-01-01', '2025-12-31')).toBe(true);
    expect(site(permit('2021-01-01')).site.combined).toBe(false);
  });
});
