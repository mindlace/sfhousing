import { describe, expect, it } from 'vitest';
import { building } from '../test/make';
import {
  combinedBy,
  lotsOn,
  rollYearOf,
  siteBefore,
  withFormerLots,
  type LotChange,
  type LotRow
} from './facts';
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
  {
    lot,
    block: '0001',
    added,
    dropped,
    standing: dropped === null,
    centre: null,
    zoningToday: null,
    heightLimitTodayFt: null
  }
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
const byYear = (...rows: RawRoll[]) => tallyRoll([rows], new Map(), () => true).rolls;
const on = (year: number, parcel: string, o: Partial<RawRoll> = {}) =>
  rollRow(parcel, { closed_roll_year: String(year), ...o });

const site = (thing = permit('2009-03-01'), rolls = byYear(rollRow('0001001'))) =>
  siteBefore(thing, { lots, changes, rolls, outlines: new Map(), shared: new Set() });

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
    const roll = byYear(rollRow('0001001'), rollRow('0001002', { number_of_units: '2.0' }));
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
    expect(site(permit('2009-03-01'), byYear())).toMatchObject({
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
    siteBefore(permit('2016-03-01'), {
      lots: late,
      changes: merged,
      rolls: byYear(...rows),
      outlines: new Map(),
      shared: new Set()
    });

  it('reads a lot the roll does not have yet from the lots it came from', () => {
    expect(lateSite(on(2015, '0001001'), on(2015, '0001002'))).toEqual({
      thing: 'permit:a',
      rollYear: 2015,
      lots: ['0001001', '0001002'],
      // The area is the standing lot's own, which this one has nowhere.
      site: { combined: true, earlierUse: 'commercial', lotAreaSqft: null }
    });
  });

  it('keeps the own row of a lot that has one, even without an area', () => {
    const got = lateSite(on(2015, '0001003', { lot_area: '0.0' }), on(2015, '0001001'));
    expect(got).toMatchObject({ lots: ['0001003'], site: { lotAreaSqft: null } });
  });

  it('does not know the site when the former lots are not on the roll either', () => {
    expect(lateSite(on(2015, '0009001'))).toMatchObject({
      lots: [],
      site: { combined: true, earlierUse: null, lotAreaSqft: null }
    });
  });

  describe('the area, when the roll year has none', () => {
    // A lot that stood all along, and a permit of 2009, which takes the 2008 roll.
    const alone = new Map([lotRow('0001003', null, null)]);
    const area = (...rows: RawRoll[]) =>
      siteBefore(permit('2009-03-01'), {
        lots: alone,
        changes: [],
        rolls: byYear(...rows),
        outlines: new Map(),
        shared: new Set()
      }).site;
    const bare = on(2008, '0001003', { lot_area: '0.0' });

    it('takes it from a later year, and leaves the use to the roll year', () => {
      const later = on(2012, '0001003', { number_of_units: '4.0' });
      expect(area(bare, later)).toMatchObject({ earlierUse: 'commercial', lotAreaSqft: 2500 });
      expect(area(later)).toMatchObject({ earlierUse: null, lotAreaSqft: 2500 });
    });

    it('takes the nearest year, and the earlier of two as near', () => {
      const at = (year: number, sqft: string) => on(year, '0001003', { lot_area: sqft });
      expect(area(bare, at(2014, '100'), at(2010, '200')).lotAreaSqft).toBe(200);
      expect(area(bare, at(2009, '300'), at(2007, '400')).lotAreaSqft).toBe(400);
    });

    it('stays unknown for a lot with no area in any year', () => {
      expect(area(bare, on(2012, '0001003', { lot_area: '0.0' })).lotAreaSqft).toBeNull();
    });

    it("gives a split lot the building's own part, not the whole", () => {
      const parted = new Map([
        lotRow('0001001', null, '2010-06-01'),
        lotRow('0001003', '2010-06-01', null),
        lotRow('0001004', '2010-06-01', null)
      ]);
      const split: LotChange[] = [
        { day: '2010-06-01', dropped: ['0001001'], added: ['0001003', '0001004'], combined: false }
      ];
      const rows = [on(2008, '0001001', { lot_area: '8000' }), on(2011, '0001003')];
      const got = siteBefore(permit('2009-03-01'), {
        lots: parted,
        changes: split,
        rolls: byYear(...rows),
        outlines: new Map(),
        shared: new Set()
      });
      expect(got).toMatchObject({ lots: ['0001001'], site: { lotAreaSqft: 2500 } });

      // Split before the roll day, and the roll has not caught up.
      const lagging = siteBefore(permit('2012-03-01'), {
        lots: parted,
        changes: split,
        rolls: byYear(on(2011, '0001001', { lot_area: '8000' }), on(2013, '0001003')),
        outlines: new Map(),
        shared: new Set()
      });
      expect(lagging).toMatchObject({ lots: ['0001001'], site: { lotAreaSqft: 2500 } });
    });

    it('still sums two lots made one', () => {
      const got = site(
        permit('2009-03-01'),
        byYear(rollRow('0001001'), on(2009, '0001002'), on(2012, '0001003', { lot_area: '9999' }))
      );
      expect(got.site.lotAreaSqft).toBe(5000);
    });

    it("takes a lagging lot's own later area, not its former lots'", () => {
      const got = lateSite(on(2015, '0001001'), on(2018, '0001003', { lot_area: '6000' }));
      expect(got.site.lotAreaSqft).toBe(6000);
    });
  });

  describe('the area of a lot that stands today', () => {
    const alone = new Map([lotRow('0001003', null, null)]);
    const outlines = new Map([
      ['0001001', 1111],
      ['0001003', 3333]
    ]);
    const area = (o: Partial<Parameters<typeof siteBefore>[1]>) =>
      siteBefore(permit('2009-03-01'), {
        lots: alone,
        changes: [],
        rolls: byYear(on(2008, '0001003', { lot_area: '8000' })),
        outlines,
        shared: new Set(),
        ...o
      }).site.lotAreaSqft;

    it("is its outline's, even over a roll area from before a split", () => {
      expect(area({})).toBe(3333);
      expect(area({ outlines: new Map() })).toBe(8000);
    });

    it('takes the roll area of a lot whose outline another standing lot has', () => {
      expect(area({ shared: new Set(['0001003']) })).toBe(8000);
    });

    it('takes a shared outline when no roll year has an area', () => {
      expect(area({ shared: new Set(['0001003']), rolls: byYear() })).toBe(3333);
    });

    it("is not an outline's for a lot retired since", () => {
      expect(area({ lots: new Map([lotRow('0001003', null, '2012-01-01')]) })).toBe(8000);
    });

    it("gives the building's own lot's where a former lot has none", () => {
      const got = siteBefore(permit('2009-03-01'), {
        lots,
        changes,
        rolls: byYear(rollRow('0001001')),
        outlines: new Map([['0001003', 4444]]),
        shared: new Set()
      });
      expect(got).toMatchObject({ lots: ['0001001'], site: { lotAreaSqft: 4444 } });
    });
  });

  describe('a building on several lots', () => {
    const three = new Map([
      lotRow('0001001', null, '2010-06-01'),
      lotRow('0001003', '2010-06-01', null),
      lotRow('0001004', '2010-06-01', null)
    ]);
    const split: LotChange[] = [
      { day: '2010-06-01', dropped: ['0001001'], added: ['0001003', '0001004'], combined: false }
    ];
    const both = building({
      id: 'permit:b',
      lots: ['0001003', '0001004'],
      events: { 'permit-filed': '2009-03-01' }
    });
    const rows = byYear(
      on(2008, '0001001', { number_of_units: '3.0' }),
      on(2012, '0001003', { lot_area: '1000' }),
      on(2012, '0001004', { lot_area: '1500' })
    );

    it('sums its lots', () => {
      const whole = new Map([lotRow('0001003', null, null), lotRow('0001004', null, null)]);
      const got = siteBefore(both, {
        lots: whole,
        changes: [],
        rolls: rows,
        outlines: new Map(),
        shared: new Set()
      });
      expect(got).toMatchObject({
        lots: [],
        site: { earlierUse: null, lotAreaSqft: 2500 }
      });
    });

    it('reads a former lot they share once', () => {
      const got = siteBefore(both, {
        lots: three,
        changes: split,
        rolls: rows,
        outlines: new Map(),
        shared: new Set()
      });
      expect(got).toMatchObject({
        lots: ['0001001'],
        site: { earlierUse: 'housing', lotAreaSqft: 2500 }
      });
    });

    it('follows a change that drops and adds one lot only once', () => {
      const day = '2010-06-01';
      const kept = new Map([
        lotRow('0001001', null, day),
        lotRow('0001002', day, day),
        lotRow('0001003', day, null)
      ]);
      const change: LotChange[] = [
        { day, dropped: ['0001001', '0001002'], added: ['0001002', '0001003'], combined: false }
      ];
      expect(lotsOn('0001002', '2008-01-01', kept, change)).toEqual(['0001001']);
      expect(combinedBy('0001002', change, '2000-01-01', '2025-12-31')).toBe(false);
      expect(withFormerLots('0001002', change)).toEqual(['0001002', '0001001']);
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
    const rows = [2008, 2015].flatMap((year) => old.map((lot) => on(year, lot)));
    const before = (day: string, filed: string, count?: number, own: RawRoll[] = []) =>
      siteBefore(permit(filed), {
        ...redrawn(day, count),
        rolls: byYear(...rows, ...own),
        outlines: new Map(),
        shared: new Set()
      });

    it('reads nothing through it, and through one up to the limit', () => {
      expect(before('2010-06-01', '2009-03-01')).toMatchObject({
        lots: [],
        site: { combined: false, earlierUse: null, lotAreaSqft: null }
      });
      expect(before('2010-06-01', '2009-03-01', MOST_LOTS_COMBINED).site.lotAreaSqft).toBe(
        2500 * MOST_LOTS_COMBINED
      );
    });

    it("gives a site that leads through it the building's own lot", () => {
      const own = [on(2016, '0001003', { lot_area: '3000' })];
      for (const [day, filed] of [
        ['2010-06-01', '2009-03-01'],
        ['2014-06-01', '2016-03-01']
      ])
        expect(before(day, filed, undefined, own).site.lotAreaSqft).toBe(3000);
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
