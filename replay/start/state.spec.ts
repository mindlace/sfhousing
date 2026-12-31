import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataDir, readJson } from '../../reference/lib/store';
import type { Spreads } from '../../reference/sizes/form';
import { noOffice, type IsoDay, type Project, type StartLot, type Thing } from '../lib/form';
import type { LotChange, LotRow, RollRow } from '../lots/facts';
import { building, historyOf } from '../test/make';
import { buildStart, readStart } from './state';

const DAY: IsoDay = '2005-01-01';
const REPO = resolve(import.meta.dirname, '../..');
const spreads = readJson<Spreads>(join(dataDir(REPO), 'sizes', 'spreads.json'))!;

const lot = (id: string, over: Partial<LotRow> = {}): LotRow => ({
  lot: id,
  block: id.slice(0, 4),
  added: null,
  dropped: null,
  standing: true,
  centre: [-122.4, 37.7],
  zoningToday: 'RH-1',
  heightLimitTodayFt: 40,
  ...over
});
const rollRow = (id: string, over: Partial<RollRow> = {}): RollRow => ({
  lot: id,
  homes: 1,
  use: 'housing',
  code: 'SRES',
  stories: 2,
  floorAreaSqft: 1500 * Math.max(1, over.homes ?? 1),
  yearBuilt: 1920,
  lotAreaSqft: 2500,
  ...over
});
const demolition = (
  lots: string[],
  removed: number | null,
  completed = '2005-06-01',
  id = 'demolition:1'
): Thing =>
  building({
    id,
    kind: 'demolition',
    lots,
    events: { 'permit-filed': '2005-02-01', completed },
    figures: removed === null ? [] : [{ name: 'homes-removed', value: removed, when: completed }]
  });
const alteration = (lots: string[], net: number | null, completed = '2006-03-01'): Thing =>
  building({
    kind: 'alteration',
    lots,
    events: { 'permit-filed': '2005-02-01', completed },
    figures: [
      { name: 'homes-before', value: 7, when: completed },
      ...(net === null ? [] : [{ name: 'net-homes' as const, value: net, when: completed }])
    ]
  });
const planning = (id: string, homes: number | null, filed = '2004-05-01'): Thing =>
  building({ id, kind: 'planning-case', homes, events: { filed } });
/** A permit filed before the day and finished after it, sized by a figure of `dated`. */
const permit = (id: string, homes: number | null, dated = '2006-02-01', filed = '2004-03-01') =>
  building({
    id,
    lots: ['0001001'],
    events: { 'permit-filed': filed, certificate: '2008-01-01' },
    figures: homes === null ? [] : [{ name: 'homes', value: homes, when: dated }]
  });

interface Made {
  things?: Thing[];
  projects?: Project[];
  lots?: LotRow[];
  changes?: LotChange[];
  roll?: RollRow[];
  day?: IsoDay;
  rollYear?: number;
  lastSales?: Map<string, IsoDay>;
}
const start = (o: Made = {}) =>
  buildStart({
    day: o.day ?? DAY,
    rollYear: o.rollYear ?? 2007,
    record: historyOf(o.things ?? [], o.projects ? { projects: o.projects } : {}),
    lots: o.lots ?? [lot('0001001')],
    changes: o.changes ?? [],
    roll: o.roll ?? [rollRow('0001001')],
    lastSales: o.lastSales ?? new Map(),
    floor: {
      plans: new Map(),
      figureDays: new Map(),
      permits: new Map(),
      shapes: new Map(),
      spreads
    },
    office: () => noOffice(DAY)
  });
const lotOf = (o: Made, id = '0001001'): StartLot => start(o).lots.find((l) => l.lot === id)!;
const undone = <T>(value: T) => ({ value, from: 'undone' });

describe('the lots on the day', () => {
  it('holds the lots added by the day and not dropped by it', () => {
    const state = start({
      lots: [
        lot('0001003', { added: '2005-01-02' }),
        lot('0001002', { added: DAY }),
        lot('0001001', { dropped: DAY, standing: false }),
        lot('0001004', { dropped: '2009-01-01', standing: false })
      ],
      roll: []
    });
    expect(state.lots.map((l) => [l.lot, l.outline])).toEqual([
      ['0001002', true],
      ['0001004', false]
    ]);
    expect(state).toMatchObject({ day: DAY, rollYear: 2007 });
  });

  it('counts a value of the later roll as undone, with nothing to undo', () => {
    expect(lotOf({})).toMatchObject({
      centre: [-122.4, 37.7],
      onRoll: true,
      use: undone('housing'),
      homes: undone(1),
      stories: undone(2),
      floorAreaSqft: undone(1500),
      yearBuilt: undone(1920),
      lotAreaSqft: undone(2500)
    });
  });

  it('gives a lot its last sale, and null where none is known', () => {
    const state = start({
      lots: [lot('0001001'), lot('0001002')],
      roll: [],
      lastSales: new Map([['0001001', '2003-07-30']])
    });
    expect(state.lots.map((l) => l.lastSale)).toEqual(['2003-07-30', null]);
  });

  it("counts a value of the day's own roll as recorded", () => {
    expect(lotOf({ day: '2007-01-01' }).homes).toEqual({ value: 1, from: 'recorded' });
  });

  it('knows nothing of a building the roll dates after the day, but the lot area', () => {
    const later = lotOf({ roll: [rollRow('0001001', { yearBuilt: 2005, homes: 9 })] });
    expect(later).toMatchObject({
      onRoll: true,
      use: null,
      homes: null,
      stories: null,
      floorAreaSqft: null,
      yearBuilt: null,
      lotAreaSqft: undone(2500)
    });
    expect(lotOf({ roll: [rollRow('0001001', { yearBuilt: 2004 })] }).homes).toEqual(undone(1));
  });

  it('takes no 0 the roll writes for a value it does not have', () => {
    const bare = lotOf({ roll: [rollRow('0001001', { homes: 0, floorAreaSqft: 0 })] });
    expect([bare.homes, bare.floorAreaSqft]).toEqual([null, null]);
    const empty = { homes: 0, floorAreaSqft: 0, use: 'vacant-or-parking' as const };
    const vacant = lotOf({ roll: [rollRow('0001001', empty)] });
    expect([vacant.homes, vacant.floorAreaSqft]).toEqual([undone(0), undone(0)]);
    const shop = lotOf({ roll: [rollRow('0001001', { homes: 0, use: 'commercial' })] });
    expect(shop.homes).toEqual(undone(0));
  });

  it('marks a lot the roll leaves out and guesses nothing', () => {
    const state = start({ roll: [] });
    expect(state.lots[0]).toMatchObject({
      onRoll: false,
      use: null,
      homes: null,
      stories: null,
      floorAreaSqft: null,
      yearBuilt: null,
      lotAreaSqft: null
    });
    expect(state.counts.lotsNotOnRoll).toBe(1);
  });

  it("marks today's limits as carried back", () => {
    expect(lotOf({})).toMatchObject({
      heightLimitFt: { value: 40, from: 'carried-back' },
      zoning: { value: 'RH-1', from: 'carried-back' }
    });
    const none = lot('0001001', { zoningToday: null, heightLimitTodayFt: null });
    expect(lotOf({ lots: [none] })).toMatchObject({ heightLimitFt: null, zoning: null });
  });
});

describe('a count of homes the floor cannot hold', () => {
  const held = (homes: number, floorAreaSqft: number | null) =>
    lotOf({ roll: [rollRow('0001001', { homes, floorAreaSqft })] });

  it('is not known under 120 sq ft a home, and keeps the floor area', () => {
    const under = held(10, 1199);
    expect([under.homes, under.floorAreaSqft]).toEqual([null, undone(1199)]);
    expect(held(10, 1200).homes).toEqual(undone(10));
  });

  it('is judged only of several homes with a floor area above 0', () => {
    expect(held(1, 50).homes).toEqual(undone(1));
    expect(held(2, 0).homes).toEqual(undone(2));
    expect(held(2, null).homes).toEqual(undone(2));
  });

  it('is no count for the work undone either', () => {
    // The row of 500 homes would hold the new building's 5; the other one does.
    const roll = [
      rollRow('0001001', { homes: 500, floorAreaSqft: 1000 }),
      rollRow('0001002', { homes: 8 })
    ];
    const made = building({
      lots: ['0001001', '0001002'],
      homes: 5,
      events: { 'permit-filed': '2005-02-01', completed: '2006-03-01' }
    });
    const lots = [lot('0001001'), lot('0001002')];
    expect(lotOf({ things: [made], roll, lots }, '0001002').homes).toEqual(undone(3));
  });
});

describe('undoing the work of the years up to the roll', () => {
  const built = (finished: string, homes: number | null = 40) =>
    building({
      lots: ['0001001'],
      homes,
      events: { 'permit-filed': '2004-03-01', completed: finished }
    });

  it('forgets what the roll says of a lot with a building finished in 2006', () => {
    const roll = [rollRow('0001001', { homes: 43, yearBuilt: 2006, stories: 6 })];
    expect(lotOf({ things: [built('2006-05-01')], roll })).toMatchObject({
      homes: null,
      use: null,
      stories: null,
      floorAreaSqft: null,
      yearBuilt: null,
      lotAreaSqft: undone(2500)
    });
  });

  it('leaves a building finished by the day, or after the roll, as the roll has it', () => {
    for (const finished of ['2004-12-31', DAY, '2007-01-01']) {
      expect(lotOf({ things: [built(finished)] }).homes).toEqual(undone(1));
    }
  });

  it('does not know what stood where the roll describes the new building', () => {
    const things = [built('2005-11-14', 67)];
    const roll = [rollRow('0001001', { homes: 69, yearBuilt: 2005 })];
    expect(lotOf({ things, roll })).toMatchObject({ homes: null, use: null, yearBuilt: null });
    const gone = lotOf({ things: [...things, demolition(['0001001'], 3)], roll });
    expect(gone.homes).toEqual(undone(3));
    expect(lotOf({ things: [built('2006-05-01', null)], roll }).homes).toBeNull();
  });

  it('takes a building once from old rows, and only from one that holds more', () => {
    const thing = building({
      lots: ['0001001', '0001002'],
      homes: 12,
      events: { 'permit-filed': '2004-03-01', completed: '2006-05-01' }
    });
    const on = (first: number, second: number) =>
      start({
        things: [thing],
        lots: [lot('0001001'), lot('0001002')],
        roll: [rollRow('0001001', { homes: first }), rollRow('0001002', { homes: second })]
      }).lots.map((l) => l.homes);
    expect(on(14, 20)).toEqual([undone(14), undone(8)]);
    expect(on(2, 11)).toEqual([undone(2), undone(11)]);
  });

  const unbuilt = rollRow('0001001', {
    homes: 0,
    use: 'vacant-or-parking',
    stories: null,
    floorAreaSqft: null,
    yearBuilt: null
  });

  it('leaves a vacant row with no year as it is: the roll has not caught up', () => {
    const lot = lotOf({ things: [built('2006-05-01')], roll: [unbuilt] });
    expect([lot.use, lot.homes]).toEqual([undone('vacant-or-parking'), undone(0)]);
  });

  it('dates what stood on such a row by a demolition', () => {
    const things = [demolition(['0001001'], 2), built('2006-05-01')];
    const lot = lotOf({ things, roll: [unbuilt] });
    expect([lot.use, lot.homes]).toEqual([undone('housing'), undone(2)]);
  });

  it('judges each lot of a building by its own row', () => {
    const thing = building({
      lots: ['0001001', '0001002'],
      homes: 12,
      events: { 'permit-filed': '2004-03-01', completed: '2006-05-01' }
    });
    const state = start({
      things: [thing],
      lots: [lot('0001001'), lot('0001002')],
      roll: [rollRow('0001001', { homes: 2 }), rollRow('0001002', { homes: 12, yearBuilt: 2006 })]
    });
    expect(state.lots.map((l) => [l.homes, l.yearBuilt])).toEqual([
      [undone(2), undone(1920)],
      [null, null]
    ]);
  });

  it('counts no 0 homes on a lot whose use is unknown', () => {
    const vacant = rollRow('0001001', { homes: 0, use: 'vacant-or-parking', floorAreaSqft: 0 });
    const lot = lotOf({ things: [demolition(['0001001'], 0)], roll: [vacant] });
    expect([lot.use, lot.homes]).toEqual([null, null]);
  });

  it('gives a demolished house back its homes', () => {
    const empty = { homes: 0, use: 'vacant-or-parking' as const, stories: null, floorAreaSqft: 0 };
    const gone = lotOf({
      things: [demolition(['0001001'], 2)],
      roll: [rollRow('0001001', empty)]
    });
    expect(gone).toMatchObject({
      homes: undone(2),
      use: undone('housing'),
      stories: null,
      floorAreaSqft: null,
      yearBuilt: null
    });
  });

  it('keeps what the roll says of a building that still stands beside a demolition', () => {
    const kept = lotOf({ things: [demolition(['0001001'], 0)] });
    expect(kept).toMatchObject({ homes: undone(1), stories: undone(2), use: undone('housing') });
    expect(lotOf({ things: [demolition(['0001001'], null)] }).homes).toBeNull();
  });

  const untouched = { homes: undone(2), stories: undone(2), yearBuilt: undone(1920) };

  it('puts nothing back where the roll still shows the demolished homes', () => {
    for (const yearBuilt of [1920, null]) {
      const roll = [rollRow('0001001', { homes: 2, yearBuilt })];
      const kept = lotOf({ things: [demolition(['0001001'], 2)], roll });
      expect([kept.homes, kept.stories]).toEqual([undone(2), undone(2)]);
    }
  });

  it('takes a 0 floor area of housing for no value, not for no building', () => {
    const roll = [rollRow('0001001', { yearBuilt: 1931, floorAreaSqft: 0 })];
    const kept = lotOf({ things: [demolition(['0001001'], 1)], roll });
    expect([kept.homes, kept.yearBuilt, kept.floorAreaSqft]).toEqual([
      undone(1),
      undone(1931),
      null
    ]);
  });

  it('gives back the homes of a demolition the roll already shows', () => {
    const things = [demolition(['0001001'], 2)];
    const fewer = lotOf({ things, roll: [rollRow('0001001', { homes: 1 })] });
    expect(fewer.homes).toEqual(undone(3));
    const vacant = rollRow('0001001', { homes: 0, use: 'vacant-or-parking', floorAreaSqft: 0 });
    expect(lotOf({ things, roll: [vacant] }).homes).toEqual(undone(2));
    const empty = lotOf({ things: [demolition(['0001001'], 0)], roll: [vacant] });
    expect([empty.use, empty.yearBuilt]).toEqual([null, null]);
  });

  it('takes nothing off where the roll does not yet show the new building', () => {
    const roll = [rollRow('0001001', { homes: 2 })];
    expect(lotOf({ things: [built('2006-05-01')], roll })).toMatchObject(untouched);
  });

  it('keeps the facts of a row older than the permit, taking off only from more homes', () => {
    const things = [built('2006-05-01', 1)];
    const kept = lotOf({ things, roll: [rollRow('0001001', { yearBuilt: 2003 })] });
    expect([kept.homes, kept.stories, kept.yearBuilt]).toEqual([
      undone(1),
      undone(2),
      undone(2003)
    ]);
    const more = lotOf({ things, roll: [rollRow('0001001', { homes: 3 })] });
    expect([more.homes, more.stories]).toEqual([undone(2), undone(2)]);
    const none = lotOf({ things: [built('2006-05-01', 0)] });
    expect([none.homes, none.use, none.floorAreaSqft]).toEqual([
      undone(1),
      undone('housing'),
      undone(1500)
    ]);
  });

  it('takes a row dated in the filing year or later, or in none, for the new building', () => {
    for (const yearBuilt of [2004, null]) {
      const roll = [rollRow('0001001', { homes: 41, yearBuilt })];
      const lot = lotOf({ things: [built('2006-05-01')], roll });
      expect([lot.homes, lot.stories, lot.yearBuilt]).toEqual([null, null, null]);
    }
    // Filed in 1998, so a row of 2003 is of this building though it is older than the day.
    const long = building({
      lots: ['0001001'],
      homes: 22,
      events: { 'permit-filed': '1998-03-01', completed: '2005-12-02' }
    });
    const roll = [rollRow('0001001', { yearBuilt: 2003 })];
    expect(lotOf({ things: [long], roll }).floorAreaSqft).toBeNull();
  });

  it('dates a permit with no filing day by the first day the history has for it', () => {
    const thing = building({
      lots: ['0001001'],
      homes: 40,
      events: { issued: '1998-03-01', completed: '2005-12-02' }
    });
    const roll = [rollRow('0001001', { yearBuilt: 2003 })];
    expect(lotOf({ things: [thing], roll }).stories).toBeNull();
  });

  it('does not know the stories of a lot the roll gives more than any building has', () => {
    const storiesOf = (stories: number) =>
      lotOf({ roll: [rollRow('0001001', { stories })] }).stories;
    expect(storiesOf(80)).toEqual(undone(80));
    expect(storiesOf(81)).toBeNull();
    expect(storiesOf(963)).toBeNull();
  });

  it('takes no unit count the roll leaves out for fewer homes', () => {
    const roll = [rollRow('0001001', { homes: 0, yearBuilt: 2004 })];
    const lot = lotOf({ things: [built('2006-05-01')], roll });
    expect([lot.homes, lot.floorAreaSqft, lot.yearBuilt]).toEqual([null, null, null]);
  });

  it('judges each work against the row as the roll has it', () => {
    // Neither the demolition of the old house nor the building that took its place is on the roll.
    const things = [demolition(['0001001'], 2), built('2006-05-01')];
    const roll = [rollRow('0001001', { homes: 2 })];
    expect(lotOf({ things, roll })).toMatchObject(untouched);
    const oneForOne = [demolition(['0001001'], 1), built('2006-05-01', 1)];
    expect(lotOf({ things: oneForOne }).homes).toEqual(undone(1));
  });

  it('undoes a demolition closed after the new building was up last of all', () => {
    const things = [demolition(['0001001'], 1, '2006-09-01'), built('2006-05-01', 1)];
    const roll = [rollRow('0001001', { yearBuilt: 2006 })];
    expect(lotOf({ things, roll }).homes).toEqual(undone(1));
  });

  it('counts no home of a later building beside the demolished ones', () => {
    const roll = [rollRow('0001001', { homes: 3, yearBuilt: 2007 })];
    expect(lotOf({ things: [demolition(['0001001'], 1)], roll })).toMatchObject({
      homes: undone(1),
      use: undone('housing'),
      stories: null,
      floorAreaSqft: null,
      yearBuilt: null
    });
    expect(lotOf({ things: [demolition(['0001001'], 0)], roll }).homes).toBeNull();
  });

  it('knows nothing of a later building that an alteration changed', () => {
    const roll = [rollRow('0001001', { homes: 9, yearBuilt: 2006 })];
    const changed = lotOf({ things: [alteration(['0001001'], 2)], roll });
    expect([changed.homes, changed.yearBuilt]).toEqual([null, null]);
  });

  it('undoes the last work first', () => {
    const things = [demolition(['0001001'], 2), built('2006-05-01')];
    const roll = [rollRow('0001001', { homes: 40, yearBuilt: 2006 })];
    expect(lotOf({ things, roll }).homes).toEqual(undone(2));
  });

  it('takes the net homes of an alteration off its lot, and does nothing without them', () => {
    const roll = [rollRow('0001001', { homes: 5 })];
    expect(lotOf({ things: [alteration(['0001001'], 2)], roll }).homes).toEqual(undone(3));
    expect(lotOf({ things: [alteration(['0001001'], -2)], roll }).homes).toEqual(undone(7));
    expect(lotOf({ things: [alteration(['0001001'], null)], roll })).toMatchObject({
      homes: undone(5),
      stories: undone(2)
    });
  });

  /** An alteration from `before` homes to `after`, finished in 2006. */
  const change = (before: number, after: number) =>
    building({
      kind: 'alteration',
      lots: ['0001001'],
      events: { 'permit-filed': '2005-02-01', completed: '2006-03-01' },
      figures: (
        [
          ['homes-before', before],
          ['homes-after', after],
          ['net-homes', after - before]
        ] as const
      ).map(([name, value]) => ({ name, value, when: '2006-03-01' }))
    });
  const altered = (homes: number, before: number, after: number) =>
    lotOf({ things: [change(before, after)], roll: [rollRow('0001001', { homes })] }).homes;

  it('undoes no alteration the roll does not show yet', () => {
    expect(altered(3, 3, 1)).toEqual(undone(3));
    expect(altered(1, 1, 2)).toEqual(undone(1));
  });

  it('undoes an alteration the roll shows', () => {
    expect(altered(1, 3, 1)).toEqual(undone(3));
    expect(altered(4, 3, 4)).toEqual(undone(3));
  });

  it('compares an alteration with its homes before only when every row has a count', () => {
    // The one row with a count holds the homes of before; the other's 500 are not known.
    const roll = [
      rollRow('0001001', { homes: 3 }),
      rollRow('0001002', { homes: 500, floorAreaSqft: 1000 })
    ];
    const things = [{ ...change(3, 1), lots: ['0001001', '0001002'] }];
    const lots = [lot('0001001'), lot('0001002')];
    expect(lotOf({ things, roll, lots }).homes).toEqual(undone(5));
  });

  it('leaves no lot of housing at 0 homes', () => {
    expect(altered(1, 3, 4)).toBeNull();
  });

  const combined: Made = {
    lots: [
      lot('0001001', { dropped: '2006-02-01', standing: false }),
      lot('0001002', { dropped: '2006-02-01', standing: false }),
      lot('0001003', { added: '2006-02-01' })
    ],
    changes: [
      { day: '2006-02-01', dropped: ['0001001', '0001002'], added: ['0001003'], combined: true }
    ],
    roll: [rollRow('0001003', { homes: 60 }), rollRow('0001002', { homes: 4 })]
  };

  it('returns a lot combined in 2006 as the lots it came from', () => {
    const state = start(combined);
    expect(state.lots.map((l) => l.lot)).toEqual(['0001001', '0001002']);
    for (const former of state.lots) {
      expect(former).toMatchObject({
        outline: false,
        onRoll: false,
        use: null,
        homes: null,
        floorAreaSqft: null,
        lotAreaSqft: null
      });
    }
  });

  it('dates the homes of a combined lot by a demolition, shared over the lots it came from', () => {
    const state = start({ ...combined, things: [demolition(['0001003'], 3)] });
    expect(state.lots.map((l) => [l.homes, l.use])).toEqual([
      [undone(2), undone('housing')],
      [undone(1), undone('housing')]
    ]);
    const one = start({ ...combined, things: [demolition(['0001003'], 1)] });
    expect(one.lots.map((l) => l.homes)).toEqual([undone(1), null]);
  });
});

describe('the projects under way', () => {
  const sizesOf = (things: Thing[]) =>
    start({ projects: [{ id: things[0].id, things }] }).underWay.flatMap((u) => u.sizes);

  it('holds a permit filed by the day and neither finished nor ended by it', () => {
    const things = [
      building({ id: 'permit:filed', events: { 'permit-filed': '2004-02-01' } }),
      building({ id: 'permit:done', events: { 'permit-filed': '2003-02-01', completed: DAY } }),
      building({ id: 'permit:ended', events: { 'permit-filed': '2003-02-01', ended: DAY } }),
      building({ id: 'permit:later', events: { 'permit-filed': '2005-01-02' } }),
      building({
        id: 'permit:built',
        events: { 'permit-filed': '2000-02-01', completed: '2002-01-01', ended: '2003-01-01' }
      })
    ];
    const state = start({ things });
    expect(state.underWay.map((u) => u.project.id)).toEqual(['permit:filed']);
    expect(state.counts).toMatchObject({ buildingsUnderWay: 1, notIssued: 1 });
  });

  it('holds a project with only a Planning case neither ended nor withdrawn', () => {
    const state = start({
      things: [
        planning('case:open', 5),
        building({ id: 'case:gone', kind: 'planning-case', events: { withdrawn: '2004-02-01' } })
      ]
    });
    expect(state.underWay.map((u) => [u.project.id, u.sizes])).toEqual([['case:open', []]]);
  });

  it("takes a permit's own size by the day first", () => {
    const things = [permit('permit:1', 44, '2004-06-01'), planning('case:1', 40)];
    expect(sizesOf(things)).toEqual([
      { building: 'permit:1', homes: { value: 44, from: 'recorded' }, floor: null }
    ]);
  });

  it("takes Planning's size before a later permit's", () => {
    const [size] = sizesOf([permit('permit:1', 44), planning('case:1', 40)]);
    expect(size).toEqual({
      building: 'permit:1',
      homes: { value: 40, from: 'recorded' },
      floor: null
    });
  });

  it("splits Planning's size over the unsized buildings, the remainder to the first", () => {
    const things = [
      permit('permit:2', 44),
      permit('permit:1', null),
      permit('permit:3', 9, '2004-06-01'),
      planning('case:1', 3),
      planning('case:2', 11)
    ];
    expect(sizesOf(things).map((s) => [s.building, s.homes!.value])).toEqual([
      ['permit:1', 6],
      ['permit:2', 5],
      ['permit:3', 9]
    ]);
  });

  it('carries a later size back and marks it', () => {
    const state = start({ things: [permit('permit:1', 44)] });
    expect(state.underWay[0].sizes).toEqual([
      { building: 'permit:1', homes: { value: 44, from: 'carried-back' }, floor: null }
    ]);
    expect(state.counts).toMatchObject({ carriedBack: 1, carriedBackHomes: 44, fromPlanning: 0 });
  });

  it('takes no size from a Planning case of no homes', () => {
    const [size] = sizesOf([permit('permit:1', 13), planning('case:1', 0)]);
    expect(size.homes).toEqual({ value: 13, from: 'carried-back' });
  });

  it('leaves a permit that never shows a size without one', () => {
    const state = start({ things: [permit('permit:1', null)] });
    expect(state.underWay[0].sizes).toEqual([{ building: 'permit:1', homes: null, floor: null }]);
    expect(state.counts).toMatchObject({ noSize: 1, carriedBack: 0 });
  });

  it('calls a project with no event since 1999 quiet', () => {
    const at = (day: string) =>
      start({ things: [building({ events: { 'permit-filed': day } })] }).underWay[0].quiet;
    expect([at('1999-12-31'), at('1999'), at('2000-01-01'), at('2000')]).toEqual([
      true,
      true,
      false,
      false
    ]);
    expect(
      start({ things: [building({ events: { 'permit-filed': '1998-01-01' } })] }).counts.quiet
    ).toBe(1);
  });

  it('gives an engine nothing dated after the day but what is marked', () => {
    const thing = building({
      id: 'permit:1',
      lots: ['0001001'],
      seenUntil: '2010-01-01',
      site: { combined: true, earlierUse: 'housing', lotAreaSqft: 5 },
      events: {
        'permit-filed': ['2004-01-01', '2003-12-01', '2005-03-01'],
        issued: '2005-02-01'
      },
      figures: [
        { name: 'homes', value: 4, when: '2006-01-01' },
        { name: 'stories', value: 3, when: null },
        { name: 'affordable-homes', value: 1, when: '2004-02-01' }
      ]
    });
    const state = start({ things: [thing] });
    for (const u of state.underWay)
      for (const t of u.project.things) {
        expect(
          t.events.every((e) => e.when <= state.day && e.also.every((d) => d <= state.day))
        ).toBe(true);
        expect(t.figures.every((f) => f.when !== null && f.when <= state.day)).toBe(true);
        expect(t.site).toBeNull();
        expect(t.seenUntil).toBeUndefined();
      }
    expect(state.underWay[0].project.things[0].events).toEqual([
      { name: 'permit-filed', when: '2004-01-01', also: ['2003-12-01'] }
    ]);
  });

  it('leaves out an event known only to the start year', () => {
    // '2005' may be after 1 January 2005.
    const state = start({
      things: [
        building({ events: { 'permit-filed': '2004-01-01', completed: '2005' } }),
        building({ events: { 'permit-filed': '2005' } })
      ]
    });
    expect(state.underWay).toHaveLength(1);
    expect(state.underWay[0].project.things[0].events.map((e) => e.name)).toEqual(['permit-filed']);
  });

  it('leaves out a thing filed after the day, whatever else is dated before it', () => {
    const late = building({
      id: 'permit:late',
      kind: 'alteration',
      events: { completed: '2000-09-22', 'permit-filed': '2006-10-05' }
    });
    const state = start({
      projects: [{ id: 'case:1', things: [planning('case:1', 4), late] }]
    });
    expect(state.underWay[0].project.things.map((t) => t.id)).toEqual(['case:1']);
  });

  it('names the lots of the day, and leaves out a lot with none', () => {
    const state = start({
      things: [planning('case:1', 4)].map((t) => ({
        ...t,
        lots: ['0001003', '0001004', '9999999', '0001002']
      })),
      lots: [
        lot('0001001', { dropped: '2006-02-01', standing: false }),
        lot('0001002'),
        lot('0001003', { added: '2006-02-01' }),
        lot('0001004', { added: '2008-01-01' })
      ],
      changes: [
        { day: '2006-02-01', dropped: ['0001001', '0001002'], added: ['0001003'], combined: true }
      ],
      roll: []
    });
    expect(state.underWay[0].project.things[0].lots).toEqual(['0001001', '0001002']);
  });

  it('names a project after a thing it has by the day', () => {
    const things = [
      building({ id: 'permit:later', events: { 'permit-filed': '2008-01-01' } }),
      planning('case:1', 4)
    ];
    const state = start({ projects: [{ id: 'permit:later', things }] });
    expect(state.underWay.map((u) => u.project.id)).toEqual(['case:1']);
    expect(state.underWay[0].project.things.map((t) => t.id)).toEqual(['case:1']);
  });
});

describe('the committed state of 2005', () => {
  const state = readStart(REPO, 2005);

  it('holds nothing dated after the day but what is marked', () => {
    expect(state.day).toBe(DAY);
    const things = state.underWay.flatMap((u) => u.project.things);
    expect(things.length).toBeGreaterThan(0);
    const days = things.flatMap((t) => [
      ...t.events.flatMap((e) => [e.when, ...e.also]),
      ...t.figures.map((f) => f.when ?? 'no day')
    ]);
    expect(days.filter((d) => !(d <= DAY))).toEqual([]);
    expect(things.filter((t) => t.site !== null || t.seenUntil !== undefined)).toEqual([]);
  });

  it('has the lots the 2007 roll still called vacant as vacant', () => {
    // Each has a building finished by 2007 on a row of vacant land with no year built.
    const behind = [
      '0573001',
      '1596043',
      '1700001',
      '2488001',
      '3714019',
      '3784018',
      '4093060',
      '4158047',
      '4264026',
      '5278019',
      '5518015',
      '7155045',
      '8705010'
    ];
    const held = state.lots.filter((l) => behind.includes(l.lot));
    expect(held.map((l) => [l.lot, l.use?.value, l.homes?.value])).toEqual(
      behind.map((lot) => [lot, 'vacant-or-parking', 0])
    );
  });

  it('holds no 0 homes on a lot whose use is unknown', () => {
    const none = state.lots.filter((l) => !l.use && l.homes?.value === 0);
    expect(none.map((l) => l.lot)).toEqual([]);
  });

  it('holds no building the roll dates after the day, and no housing of 0 homes', () => {
    expect(state.lots.filter((l) => (l.yearBuilt?.value ?? 0) >= 2005)).toEqual([]);
    const none = state.lots.filter((l) => l.use?.value === 'housing' && l.homes?.value === 0);
    expect(none.map((l) => l.lot)).toEqual([]);
  });

  it('names no lot that does not stand on the day', () => {
    const lots = new Set(state.lots.map((l) => l.lot));
    const named = state.underWay.flatMap((u) => u.project.things.flatMap((t) => t.lots));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((l) => !lots.has(l))).toEqual([]);
  });

  it('is in the order of its ids', () => {
    const inOrder = (ids: string[]) => ids.every((id, i) => i === 0 || ids[i - 1] < id);
    expect(inOrder(state.lots.map((l) => l.lot))).toBe(true);
    expect(inOrder(state.underWay.map((u) => u.project.id))).toBe(true);
    expect(inOrder(state.jobsUnderWay.map(({ job }) => job.id))).toBe(true);
  });

  it('holds no sale on or after the start', () => {
    const days = state.lots.flatMap((l) => l.lastSale ?? []);
    expect(days.length).toBeGreaterThan(60_000);
    expect(days.filter((day) => day >= '2005-01-01')).toEqual([]);
  });
});
