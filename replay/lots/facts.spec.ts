import { describe, expect, it } from 'vitest';
import { building } from '../test/make';
import { combinedBy, rollYearOf, siteBefore, type LotChange, type LotRow } from './facts';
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
    expect(site().site).toEqual({ combined: true, earlierUse: 'commercial', lotAreaSqft: null });
    expect(site(permit('2009-03-01'), tallies()).site.earlierUse).toBeNull();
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
