import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { canonicalJson } from '../../pipeline/lib/lock';
import { dataDir, readJson } from '../../reference/lib/store';
import type { FloorUse } from '../../reference/lib/uses';
import type { Amount, LotShape, Spreads } from '../../reference/sizes/form';
import { amountFrom } from '../../reference/sizes/range';
import { committedSources } from '../commands/start';
import { runEngine } from '../run/runner';
import { NO_MARKET } from '../engines';
import {
  endingOf,
  finishedOf,
  noOffice,
  type CityState,
  type FloorIn,
  type FloorJob,
  type IsoDay,
  type JobUnderWay,
  type Project,
  type StartLot,
  type Thing
} from '../lib/form';
import { readData } from '../lib/files';
import { lotsOn, type LotChange, type LotRow, type RollRow } from '../lots/facts';
import {
  datedFloor,
  type DatedFloor,
  type PermitTold,
  type PlanFigure,
  type WorkTold
} from '../record/floor';
import { theRecord } from '../record/sites';
import { building, CONTEXT, historyOf } from '../test/make';
import { job } from '../test/work';
import { CARRIED_BACK, floorKnownBy, foundFloor, useOfCode } from './floor';
import { officeOpening } from './office';
import { STANDING_PATH, readStanding, type Standing } from './standing';
import { carriedBackOff, centileOf, heldBy } from './range';
import { buildStart, lotFloorSources, readStart } from './state';
import { finishedSince } from './undo';

const REPO = resolve(import.meta.dirname, '../..');
const DAY: IsoDay = '2005-01-01';
const LOT = '0001001';
const spreads = readJson<Spreads>(join(dataDir(REPO), 'sizes', 'spreads.json'))!;

const amount = (squareFeet: number, more: Partial<Amount> = {}): Amount => ({
  squareFeet,
  low: squareFeet / 2,
  high: squareFeet * 2,
  mark: 'stated',
  source: 'planning',
  from: ['figure#a'],
  ...more
});
const span = (squareFeet: number) => ({
  squareFeet,
  low: squareFeet / 2,
  high: squareFeet * 2
});
const floor = (
  byUse: FloorIn['byUse'],
  known: string | null,
  uses = Object.keys(byUse) as FloorIn['uses']
): FloorIn => {
  const sizes = Object.values(byUse);
  const total = amount(sizes.reduce((sum, size) => sum + size.squareFeet, 0));
  return { uses, total: sizes.length > 0 ? total : null, byUse, known };
};

const lotRow = (lot: string, over: Partial<LotRow> = {}): LotRow => ({
  lot,
  block: lot.slice(0, 4),
  added: null,
  dropped: null,
  standing: true,
  centre: null,
  zoningToday: null,
  heightLimitTodayFt: null,
  ...over
});
/** A lot of offices with no homes and no floor, unless it is given. */
const rollRow = (lot: string, over: Partial<RollRow> = {}): RollRow => ({
  lot,
  homes: 0,
  use: 'commercial',
  code: 'COMO',
  stories: 2,
  floorAreaSqft: 0,
  yearBuilt: 1920,
  lotAreaSqft: 2500,
  ...over
});
const vacant = { use: 'vacant-or-parking', code: 'GOVT', yearBuilt: 1930 } as const;
const shape = (lot: string, squareFeet = 9000): LotShape => ({ lot, ...span(squareFeet) });
/** Floor from a shape, a demolition or an estimate: all have the one range, which tells none. */
const laterSpan = (squareFeet: number) => ({
  squareFeet,
  low: Math.round(squareFeet / CARRIED_BACK.high),
  high: Math.round(squareFeet / CARRIED_BACK.low)
});

interface Made {
  day?: IsoDay;
  things?: Thing[];
  projects?: Project[];
  jobs?: FloorJob[];
  lots?: LotRow[];
  changes?: LotChange[];
  roll?: RollRow[];
  shapes?: LotShape[];
  plans?: Record<string, PlanFigure[]>;
  works?: WorkTold[];
  laterRoll?: RollRow[];
  standing?: Record<string, Standing['stood']>;
  /** The floor by hand of a lot in `standing`: null when its shape reads it wrong. */
  stated?: Record<string, number | null>;
}
const start = (o: Made): CityState => {
  const dated: DatedFloor = {
    plans: new Map(Object.entries(o.plans ?? {})),
    works: o.works ?? [],
    shapes: new Map((o.shapes ?? []).map((s) => [s.lot, s])),
    spreads
  };
  return buildStart({
    day: o.day ?? DAY,
    rollYear: 2007,
    record: historyOf(o.things ?? [], {
      ...(o.projects && { projects: o.projects }),
      ...(o.jobs && { jobs: o.jobs })
    }),
    lots: o.lots ?? [lotRow(LOT)],
    changes: o.changes ?? [],
    roll: o.roll ?? [rollRow(LOT)],
    laterRoll: o.laterRoll ?? [],
    lastSales: new Map(),
    standing: Object.entries(o.standing ?? {}).map(([lot, stood]) => ({
      ...{ lot, stood },
      ...(o.stated && lot in o.stated && { squareFeet: o.stated[lot] })
    })),
    floor: dated,
    office: () => noOffice(DAY)
  });
};
const lotOf = (o: Made, lot = LOT): StartLot => start(o).lots.find((l) => l.lot === lot)!;

type More = Partial<Parameters<typeof building>[0]>;
const demolition = (squareFeet: number | null, more: More & { filed?: string } = {}) => {
  const { filed = '2011-02-01', ...rest } = more;
  return building({
    kind: 'demolition',
    lots: [LOT],
    events: { 'permit-filed': filed, completed: '2012-06-01' },
    floor: floor(squareFeet === null ? {} : { industrial: amount(squareFeet) }, '2011-02-01'),
    ...rest
  });
};
const built = (certificate: string, more: More = {}) =>
  building({ lots: [LOT], events: { 'permit-filed': '2005-02-01', certificate }, ...more });

describe('the finer use of a lot', () => {
  it('reads each code of the roll', () => {
    const codes = ['COMO', 'COMR', 'COMH', 'IND', 'GOVT', 'SRES', 'MRES', 'COMM', 'MISC', '', 'X'];
    expect(codes.map(useOfCode)).toEqual([
      ...['office', 'retail', 'hotel', 'industrial', 'institutional', 'housing', 'housing'],
      ...['unknown', 'unknown', 'unknown', null]
    ]);
  });

  it('calls a lot of offices with two homes office, and keeps its use housing', () => {
    const lot = lotOf({ roll: [rollRow(LOT, { homes: 2, use: 'housing', floorAreaSqft: 9000 })] });
    expect(lot.use).toEqual({ value: 'housing', from: 'undone' });
    expect(lot.floorUse).toEqual({ value: 'office', from: 'undone' });
  });

  it('leaves a mixed lot unknown', () => {
    const lot = lotOf({ roll: [rollRow(LOT, { code: 'COMM', floorAreaSqft: 9000 })] });
    expect(lot.floorUse?.value).toBe('unknown');
  });

  it('is none on a vacant lot with no floor, whatever its code, or what was built on it since', () => {
    const roll = [rollRow(LOT, vacant)];
    expect(lotOf({ roll })).toMatchObject({ floorUse: null, floor: null });
    const later = { roll, shapes: [shape(LOT)], things: [built('2010-05-01')] };
    expect(lotOf(later)).toMatchObject({ floorUse: null, floor: null });
    expect(lotOf({ roll, shapes: [shape(LOT)] }).floorUse?.value).toBe('institutional');
  });

  it('is forgotten with a building of after the day', () => {
    const roll = [rollRow(LOT, { yearBuilt: 2006, floorAreaSqft: 9000 })];
    expect(lotOf({ roll, shapes: [shape(LOT)] })).toMatchObject({
      ...{ use: null, floorUse: null, floor: null }
    });
    // The code is the new building's. The homes a demolition gives back make the lot housing, and
    // no finer use would tell that a house was taken down.
    const things = [
      demolition(2000, {
        events: { 'permit-filed': '2004-02-01', completed: '2005-06-01' },
        figures: [{ name: 'homes-removed', value: 2, when: null }]
      })
    ];
    expect(lotOf({ roll, things })).toMatchObject({
      use: { value: 'housing' },
      floorUse: { value: 'housing', from: 'undone' },
      floor: { value: { squareFeet: 2000 }, from: 'carried-back' }
    });
  });
});

describe('the floor of a lot', () => {
  it("takes the roll's, with the low and high of the roll, and leaves floorAreaSqft", () => {
    const of = (over: Partial<RollRow>) =>
      lotOf({ roll: [rollRow(LOT, { floorAreaSqft: 9000, ...over })], shapes: [shape(LOT, 5)] });
    const { low, high } = amountFrom({
      ...{ value: 9000, source: 'roll', class: 'other', spreads, from: [] }
    });
    expect(of({})).toMatchObject({
      floorAreaSqft: { value: 9000, from: 'undone' },
      floor: { value: { squareFeet: 9000, low, high }, from: 'undone' }
    });
    const homes = of({ homes: 1, use: 'housing', code: 'SRES' }).floor!.value;
    expect(homes.low).not.toBe(low);
  });

  it('takes the shape where the roll has no floor and nothing was built since', () => {
    // Finished by the day, or never, a building leaves the shape as it is.
    const things = [
      building({ lots: [LOT], events: { certificate: '2004-05-01' } }),
      building({ lots: [LOT], events: { 'permit-filed': '2006-05-01', withdrawn: '2007-01-01' } })
    ];
    const state = start({ things, shapes: [shape(LOT)] });
    expect(state.lots[0].floor).toEqual({ value: laterSpan(9000), from: 'carried-back' });
    expect(state.lots[0].floorAreaSqft).toBeNull();
    expect(state.counts.floor.lotsByShape).toBe(1);
  });

  it('does not take the shape of a building finished in 2010', () => {
    const things = [built('2010-05-01')];
    expect(lotOf({ things, shapes: [shape(LOT)] }).floor).toBeNull();
    // Nor where the building names a lot that was made of this one.
    const merged = {
      lots: [
        lotRow(LOT, { dropped: '2008-01-01', standing: false }),
        lotRow('0001009', { added: '2008-01-01' })
      ],
      changes: [{ day: '2008-01-01', dropped: [LOT], added: ['0001009'], combined: false }],
      things: [built('2010-05-01', { lots: ['0001009'] })]
    };
    expect(lotOf({ ...merged, shapes: [shape(LOT)] }).floor).toBeNull();
  });

  it('takes what stood on a lot cleared in 2012 from its demolition', () => {
    const state = start({
      things: [demolition(4000), built('2014-01-01')],
      shapes: [shape(LOT)]
    });
    expect(state.lots[0].floor).toEqual({ value: laterSpan(4000), from: 'carried-back' });
    expect(state.counts.floor.lotsByShape).toBe(0);
  });

  const authorised = { 'permit-filed': '2004-02-01', authorised: '2006-02-01' };
  const taken = (o: Made) => lotOf({ shapes: [shape(LOT)], ...o }).floor;

  it('does not take the shape where a building is authorised and neither finished nor ended', () => {
    expect(taken({ things: [building({ lots: [LOT], events: authorised })] })).toBeNull();
    const ended = building({ lots: [LOT], events: { ...authorised, ended: '2009-01-01' } });
    expect(taken({ things: [ended] })?.value.squareFeet).toBe(9000);
    const filed = building({ lots: [LOT], events: { 'permit-filed': '2004-02-01' } });
    expect(taken({ things: [filed] })?.value.squareFeet).toBe(9000);
  });

  it('does not take the shape where the later roll has a building of since the day', () => {
    expect(taken({ laterRoll: [rollRow(LOT, { yearBuilt: 2005 })] })).toBeNull();
    expect(taken({ laterRoll: [rollRow(LOT, { yearBuilt: 2004 })] })?.value.squareFeet).toBe(9000);
  });

  it('does not take the shape where a job that adds floor was finished since the day', () => {
    const work = (adds: boolean, completed: string) =>
      taken({
        jobs: [job({ lots: [LOT], adds, events: { 'permit-filed': '2003-01-01', completed } })]
      });
    expect(work(true, '2010-01-01')).toBeNull();
    expect(work(true, '2004-01-01')?.value.squareFeet).toBe(9000);
    expect(work(false, '2010-01-01')?.value.squareFeet).toBe(9000);
  });

  it('takes the shape of a lot that is vacant and of no year, or not on the roll, by hand alone', () => {
    const roll = [rollRow(LOT, { ...vacant, yearBuilt: null })];
    for (const of of [{ roll }, { roll: [] }]) {
      expect(taken(of)).toBeNull();
      expect(taken({ ...of, standing: { [LOT]: null } })).toBeNull();
      expect(taken({ ...of, standing: { [LOT]: false } })).toBeNull();
      expect(taken({ ...of, standing: { [LOT]: true } })?.value.squareFeet).toBe(9000);
    }
    // The other rules hold for it all the same, and a lot may be taken away by hand.
    const things = [building({ lots: [LOT], events: authorised })];
    expect(taken({ roll, things, standing: { [LOT]: true } })).toBeNull();
    expect(taken({ standing: { [LOT]: false } })).toBeNull();
  });

  it('takes the floor stated by hand for that of the shape, and none where none is stated', () => {
    const of = { roll: [], standing: { [LOT]: true } };
    const lotsByShape = (o: Made) => start({ shapes: [shape(LOT)], ...o }).counts.floor.lotsByShape;
    const stated = { ...of, stated: { [LOT]: 4000 } };
    expect(taken(stated)).toEqual({ value: laterSpan(4000), from: 'carried-back' });
    expect(lotsByShape(stated)).toBe(0);
    expect(taken({ ...of, stated: { [LOT]: null } })).toBeNull();
    expect(lotsByShape(of)).toBe(1);
    // The other rules hold for it all the same.
    const things = [building({ lots: [LOT], events: authorised })];
    expect(taken({ ...stated, things })).toBeNull();
  });

  it('takes no demolition where the roll says nothing of the lot', () => {
    const things = [demolition(4000), built('2014-01-01')];
    const unread = rollRow(LOT, { ...vacant, yearBuilt: null });
    for (const roll of [[unread], [], [rollRow(LOT, { yearBuilt: 2014 })]])
      expect(lotOf({ roll, things })).toMatchObject({ floor: null, floorUse: null });
    // By hand it is of what stood, and that went.
    expect(lotOf({ roll: [], things, standing: { [LOT]: true } }).floor).toBeNull();
    expect(lotOf({ roll: [rollRow(LOT, vacant)], things }).floor?.value.squareFeet).toBe(4000);
  });

  describe('estimated', () => {
    const block = (count: number, over: (i: number) => Partial<RollRow>) =>
      Array.from({ length: count }, (_, i) =>
        rollRow(`0002${String(i + 1).padStart(3, '0')}`, over(i))
      );
    /** Lots of offices of 2 stories on 1,000, 2,000 ... square feet, each with that and 7 of floor. */
    const offices = block(40, (i) => ({
      lotAreaSqft: 1000 * (i + 1),
      floorAreaSqft: 1007 + 1000 * i
    }));
    const ofLot = (over: Partial<RollRow>, others: RollRow[], more: Made = {}) => {
      const roll = [rollRow(LOT, { stories: 2, ...over }), ...others];
      return start({ roll, lots: roll.map((row) => lotRow(row.lot)), ...more });
    };
    const floorOf = (...of: Parameters<typeof ofLot>) =>
      ofLot(...of).lots.find((l) => l.lot === LOT)!.floor;

    /** With no place on the map, the lots count alike: the mean of the logs of the middle eleven. */
    const usual = (ground: number, from: number, excess = 7) => {
      const each = Array.from({ length: 11 }, (_, i) => Math.log(1 + excess / (from + 1000 * i)));
      return Math.round(ground * Math.exp(each.reduce((a, b) => a + b, 0) / 11));
    };

    it('is the middle floor by ground of the lots nearest in ground, of its use and stories', () => {
      // The 21 nearest to 20,000 square feet by their ratio to it are those of 13,000 to 33,000, and
      // the middle eleven of these, by floor per square foot, those of 18,000 to 28,000.
      const state = ofLot({ lotAreaSqft: 20_000 }, offices);
      expect(state.lots[0].floor).toEqual({
        value: laterSpan(usual(20_000, 18_000)),
        from: 'carried-back'
      });
      expect(usual(20_000, 18_000)).toBe(20_006);
      expect(state.counts.floor).toMatchObject({ lotsEstimated: 1, lotsByShape: 0 });
      // Other uses and other stories are not asked, nor a lot whose floor is a shape's.
      const others = block(60, (i) => ({
        ...(i % 2 === 0 ? { stories: 9 } : { code: 'IND', use: 'industrial' as const }),
        ...{ lotAreaSqft: 20_000, floorAreaSqft: 1 }
      })).map((row) => ({ ...row, lot: row.lot.replace(/^0002/, '0003') }));
      expect(floorOf({ lotAreaSqft: 20_000 }, [...offices, ...others])).toEqual(
        state.lots[0].floor
      );
    });

    it('asks the use alone where a group is small, and takes the middle ground of the block for none', () => {
      expect(floorOf({ stories: 5, lotAreaSqft: 20_000 }, offices)!.value).toEqual(
        laterSpan(20_006)
      );
      const beside = [{ ...rollRow('0001009', { code: 'IND', use: 'industrial' }), stories: 1 }];
      const none = (ground: number | null) =>
        floorOf({ lotAreaSqft: null }, [...offices, { ...beside[0], lotAreaSqft: ground }]);
      expect(none(20_000)!.value.squareFeet).toBe(20_006);
      // With none in the block, that of them all.
      expect(none(null)!.value.squareFeet).toBe(21_007);
      expect(floorOf({ lotAreaSqft: 20_000 }, [])).toBeNull();
    });

    it('asks those nearest on the map of lots as near in ground, and gives no two one floor', () => {
      const at = (lot: string, east: number) =>
        lotRow(lot, { centre: [-122.4 + east / 1000, 37.7] });
      const same = block(60, (i) => ({ lotAreaSqft: 2500, floorAreaSqft: 1000 + 100 * i }));
      const roll = [rollRow(LOT), rollRow('0001002'), ...same];
      const lots = [at(LOT, 10), at('0001002', 10.1), ...same.map((row, i) => at(row.lot, i))];
      const [one, two] = start({ roll, lots }).lots.map((l) => l.floor!.value.squareFeet);
      // The 21 nearest are the first 21, of 1,000 to 3,000: the last 39 have more floor.
      expect(one).toBeGreaterThan(1500);
      expect(one).toBeLessThan(2500);
      expect(two).not.toBe(one);
      expect(Math.abs(two - one)).toBeLessThan(50);
    });

    it('stands wherever a shape or a demolition is taken away or has no size', () => {
      const [given, ...others] = [
        ...[{ jobs: [], shapes: [] }, { laterRoll: [rollRow(LOT, { yearBuilt: 2014 })] }],
        { things: [building({ lots: [LOT], events: authorised })] },
        { things: [built('2014-01-01')] },
        { things: [demolition(null)] },
        { standing: { [LOT]: false } }
      ].map((more: Made) => floorOf({}, offices, { shapes: [shape(LOT, 1)], ...more }));
      expect(given).not.toBeNull();
      for (const floor of others) expect(floor).toEqual(given);
    });

    it('stands on a vacant lot with a year, from the shapes of others, and on none without', () => {
      const lots = block(30, (i) => ({ ...vacant, lotAreaSqft: 1000 * (i + 1) }));
      const shapes = lots.map((row, i) => shape(row.lot, 507 + 1000 * i));
      const state = ofLot({ ...vacant, stories: 7, lotAreaSqft: 15_000 }, lots, { shapes });
      // The 21 nearest are those of 8,000 to 28,000, the middle eleven those of 13,000 to 23,000.
      expect(state.lots[0].floor!.value.squareFeet).toBe(usual(15_000, 13_000, -493));
      expect(state.lots[0].floorUse?.value).toBe('institutional');
      const none = { ...vacant, yearBuilt: null, lotAreaSqft: 15_000 };
      expect(floorOf(none, lots, { shapes })).toBeNull();
    });
  });

  it('shares what one demolition took down over its lots, so that no floor is there twice', () => {
    const lots = [LOT, '0001002'];
    const state = start({
      things: [demolition(4000, { lots })],
      lots: lots.map((id) => lotRow(id)),
      roll: [rollRow(LOT), rollRow('0001002', { floorAreaSqft: 700 })]
    });
    expect(state.lots.map((l) => l.floor!.value.squareFeet)).toEqual([2000, 700]);
  });

  it('adds up the demolitions of a lot, and knows nothing when one has no size', () => {
    const [two, some] = [
      [demolition(4000), demolition(1000)],
      [demolition(4000), demolition(null)]
    ];
    expect(lotOf({ things: two }).floor!.value.squareFeet).toBe(5000);
    expect(lotOf({ things: some, shapes: [shape(LOT)] }).floor).toBeNull();
    // One that repeats another's floor lacks none.
    const repeats = demolition(null, { floor: { ...floor({}, null), sameAs: 'permit:1' } });
    expect(lotOf({ things: [demolition(4000), repeats] }).floor!.value.squareFeet).toBe(4000);
  });

  it('takes no demolition of what was built since the day', () => {
    const things = [built('2008-05-01'), demolition(4000)];
    expect(lotOf({ things }).floor).toBeNull();
    // Filed before the new building was finished, it is of the old one.
    const old = demolition(4000, { filed: '2005-03-01' });
    expect(lotOf({ things: [built('2008-05-01'), old] }).floor!.value.squareFeet).toBe(4000);
  });
});

describe('the floor of a building under way', () => {
  const office = { office: amount(9000) };

  const own = (squareFeet: number, isHomesAlone = false) => {
    const { low, high } = amountFrom({
      ...{ value: squareFeet, source: 'planning', from: [], spreads },
      class: isHomesAlone ? 'homes-only' : 'other'
    });
    return { squareFeet, low, high };
  };

  it("is given when Planning or the words had it by the day, with that source's own range", () => {
    // Another source, of later, may have moved the range of the record's size.
    expect(floorKnownBy(floor(office, '2004-05-01', ['office', 'retail']), DAY, spreads)).toEqual({
      value: { uses: ['office', 'retail'], byUse: { office: own(9000) } },
      from: 'recorded'
    });
    const homes = floorKnownBy(floor({ housing: amount(9000) }, '2004-05-01'), DAY, spreads)!;
    expect(homes.value.byUse.housing).toEqual(own(9000, true));
    const words = { office: amount(9000, { source: 'words' }) };
    expect(floorKnownBy(floor(words, '2004-05-01'), DAY, spreads)).not.toBeNull();
    const oneUse = { office: amount(9000, { source: 'one-use', basis: 'planning' }) };
    expect(floorKnownBy(floor(oneUse, '2004-05-01'), DAY, spreads)?.value.byUse.office).toEqual(
      own(9000)
    );
  });

  it('is none when it was known only later, as when it never was', () => {
    // 2005 may be after 1 January, and a size with no day may be of any.
    for (const known of ['2009-05-01', '2005', null])
      expect(floorKnownBy(floor(office, known), DAY, spreads)).toBeNull();
    expect(floorKnownBy(undefined, DAY, spreads)).toBeNull();
    expect(floorKnownBy(floor({}, null, ['office']), DAY, spreads)).toBeNull();
  });

  it('is none when shapes of 2023 share out the figure, or one of its uses is from later', () => {
    const share = { office: amount(9000, { source: 'planning-share' }) };
    expect(floorKnownBy(floor(share, '2004-05-01'), DAY, spreads)).toBeNull();
    const roll = { office: amount(9000), retail: amount(800, { source: 'roll' }) };
    expect(floorKnownBy(floor(roll, '2004-05-01'), DAY, spreads)).toBeNull();
  });

  it('is counted when it is held back, and stands on no thing of the project', () => {
    const filed = (more: More) =>
      building({ events: { 'permit-filed': '2004-01-01', certificate: '2008-01-01' }, ...more });
    const estimate = amount(9000, { mark: 'estimated', from: ['estimate:homes'] });
    const state = start({
      things: [
        filed({ id: 'permit:a', floor: floor(office, '2004-05-01') }),
        filed({ id: 'permit:b', floor: floor(office, '2009-05-01') }),
        filed({ id: 'permit:c' }),
        filed({ id: 'permit:d', floor: floor({ housing: estimate }, null) })
      ]
    });
    const [a, ...others] = state.underWay.map((u) => u.sizes[0].floor);
    expect(a?.from).toBe('recorded');
    expect(others).toEqual([null, null, null]);
    expect(state.counts.floor).toMatchObject({ recorded: 1, heldBack: 1, none: 2 });
    expect(state.underWay[0].project.things[0]).not.toHaveProperty('floor');
  });
});

describe('the plan of a project with only a Planning case', () => {
  const figure = (use: PlanFigure['use'], value: number, when: string | null): PlanFigure => ({
    ...{ id: `figure#${use}:${when}`, use, value, when }
  });
  const planning = (id: string) =>
    building({ id, kind: 'planning-case', events: { filed: '2004-01-01' } });
  const planOf = (figures: PlanFigure[]) =>
    start({ things: [planning('case:1')], plans: { 'case:1': figures } }).underWay[0].plan;

  it('gives a plan the figure of 2004 and not that of 2009', () => {
    const plan = planOf([
      figure('office', 9000, '2004-02-01'),
      figure('office', 7000, '2003-02-01'),
      figure('office', 5000, '2009-02-01'),
      figure('retail', 800, '2009-02-01'),
      figure('hotel', 600, null)
    ])!;
    expect(plan.from).toBe('recorded');
    expect(plan.value.uses).toEqual(['office']);
    expect(plan.value.byUse.office!.squareFeet).toBe(9000);
    expect(Object.keys(plan.value.byUse.office!).sort()).toEqual(['high', 'low', 'squareFeet']);
  });

  it('has none where every figure is later, or states no floor', () => {
    expect(planOf([figure('office', 9000, '2005-02-01')])).toBeNull();
    expect(planOf([figure('office', 0, '2004-02-01')])).toBeNull();
    // The latest says that there are no offices any more.
    const later = [figure('office', 9000, '2003-02-01'), figure('office', 0, '2004-02-01')];
    expect(planOf(later)).toBeNull();
  });

  it('takes of each use the latest figure among the cases', () => {
    const things = [planning('case:1'), planning('case:2')];
    const state = start({
      projects: [{ id: 'case:1', things }],
      plans: {
        'case:1': [figure('office', 9000, '2002-02-01'), figure('retail', 500, '2002-02-01')],
        'case:2': [figure('office', 7000, '2004-02-01')]
      }
    });
    const { byUse } = state.underWay[0].plan!.value;
    expect([byUse.office!.squareFeet, byUse.retail!.squareFeet]).toEqual([7000, 500]);
    expect(state.counts.floor.plans).toBe(1);
  });

  it('takes the plan of a case that ended in 2006', () => {
    const ended = building({
      ...{ id: 'case:1', kind: 'planning-case' },
      events: { filed: '2004-01-01', withdrawn: '2006-03-01' }
    });
    const state = start({
      things: [ended],
      plans: { 'case:1': [figure('office', 9000, '2004-02-01')] }
    });
    expect(state.underWay[0].plan?.value.byUse.office?.squareFeet).toBe(9000);
    expect(state.underWay[0].project.things[0].events.map((e) => e.name)).toEqual(['filed']);
  });

  it('is of a project with no building alone', () => {
    const state = start({
      projects: [
        {
          id: 'case:1',
          things: [planning('case:1'), building({ events: { 'permit-filed': '2004-06-01' } })]
        }
      ],
      plans: { 'case:1': [figure('office', 9000, '2004-02-01')] }
    });
    expect(state.underWay[0].plan).toBeNull();
    expect(state.counts.floor.plans).toBe(0);
  });
});

describe('the jobs under way', () => {
  type Figures = [FloorUse, number, string | null][];
  const figures = (of: Figures): PlanFigure[] =>
    of.map(([use, value, when]) => ({ id: `figure#${use}:${when}`, use, value, when }));
  const told = (
    id: string,
    filed: string,
    {
      added = [],
      converted = [],
      ...more
    }: Partial<Omit<PermitTold, 'added' | 'converted'>> & {
      added?: Figures;
      converted?: Figures;
    } = {}
  ): PermitTold => ({
    ...{ id, filed, lots: [LOT], uses: ['office'], before: ['office'], does: ['adds'] },
    ...{ added: figures(added), converted: figures(converted) },
    ...more
  });
  const open = { 'permit-filed': '2004-02-01', completed: '2006-02-01' };
  const work = (
    id: string,
    events: Parameters<typeof job>[0]['events'],
    permits = [told(id, String(events['permit-filed'] ?? '2004-02-01'))],
    project: string | null = null
  ): WorkTold => ({ id, project, events: job({ events }).events, permits });
  const one = (permit: PermitTold) =>
    start({ works: [work(permit.id, open, [permit])] }).jobsUnderWay[0];

  it('holds a job filed by the day and neither finished nor ended by it', () => {
    const works = [
      work('permit:open', open),
      work('permit:done', { 'permit-filed': '2003-02-01', completed: '2004-02-01' }),
      work('permit:over', { 'permit-filed': '2003-02-01', ended: '2004-02-01' }),
      work('permit:late', { 'permit-filed': '2005-02-01', issued: '2004-02-01' }),
      work('permit:2005', { 'permit-filed': '2004-02-01', completed: '2005' })
    ];
    const { jobsUnderWay } = start({ works });
    expect(jobsUnderWay.map(({ job }) => job.id)).toEqual(['permit:2005', 'permit:open']);
    expect(jobsUnderWay[1].job.events).toEqual([
      { name: 'permit-filed', when: '2004-02-01', also: [] }
    ]);
  });

  it('gives the same of one finished later, one given up later and one that stands open', () => {
    const filed = { 'permit-filed': '2004-02-01', issued: '2004-06-01' };
    const stated = { added: [['office', 900, '2004-06-01']] as Figures };
    const ends = [{ completed: '2006-02-01' }, { withdrawn: '2006-02-01' }, {}];
    const given = ends.map((end) => {
      const permit = told('permit:1', '2004-02-01', stated);
      return start({ works: [work('permit:1', { ...filed, ...end }, [permit])] }).jobsUnderWay;
    });
    expect(given[0]).toHaveLength(1);
    expect(given[1]).toEqual(given[0]);
    expect(given[2]).toEqual(given[0]);
  });

  it('gives what its words had said by the day, and nothing of where that is from', () => {
    const permit = told('permit:1', '2004-02-01', {
      ...{ before: ['retail', 'office'], does: ['adds', 'changes', 'fromParking'] },
      ...{
        added: [['office', 600, '2004-06-01'] as const, ['office', 300, '2004-06-01'] as const]
      },
      converted: [['office', 200, '2004-06-01']]
    } as Parameters<typeof told>[2]);
    const words = (value: number) => {
      const { squareFeet, low, high } = amountFrom({
        ...{ value, source: 'words', class: 'other', spreads, from: [] }
      });
      return { squareFeet, low, high };
    };
    expect(one(permit)).toEqual({
      floor: 'recorded',
      job: {
        ...{ id: 'permit:1', project: null, lots: [LOT], adds: true, changes: true },
        events: [{ name: 'permit-filed', when: '2004-02-01', also: [] }],
        uses: ['office'],
        added: { office: words(900) },
        moved: [
          { from: 'retail', to: 'unknown', size: words(200) },
          { from: 'parking', to: 'housing', size: null }
        ]
      }
    });
  });

  it('gives no size stated later, and none that its permit is not judged to add', () => {
    const late = told('permit:1', '2004-02-01', { added: [['office', 900, '2006-06-01']] });
    expect(one(late)).toMatchObject({ floor: null, job: { adds: true, added: {} } });
    const undated = told('permit:1', '2004-02-01', { added: [['office', 900, null]] });
    expect(one(undated).floor).toBeNull();
    const changes = told('permit:1', '2004-02-01', {
      ...{ does: ['changes'], before: ['industrial'], added: [['office', 900, '2004-06-01']] }
    });
    expect(one(changes)).toMatchObject({
      floor: null,
      job: { adds: false, added: {}, moved: [{ from: 'industrial', to: 'office', size: null }] }
    });
  });

  it('gives floor of no said use to the one use there is', () => {
    const added: Figures = [['unknown', 900, '2004-06-01']];
    const sizes = (uses: PermitTold['uses']) =>
      Object.keys(one(told('permit:1', '2004-02-01', { added, uses })).job.added);
    expect(sizes(['retail'])).toEqual(['retail']);
    expect(sizes(['office', 'retail'])).toEqual(['unknown']);
  });

  it('counts those with a size that was known only later', () => {
    const size = { office: amount(900) };
    const works = [work('permit:1', open), work('permit:2', open)];
    const jobs = [
      job({ id: 'permit:1', events: open, added: size }),
      job({ id: 'permit:2', events: open })
    ];
    expect(start({ works, jobs }).counts.floor).toMatchObject({ jobs: 0, jobsHeldBack: 1 });
  });

  it('tells nothing that only a permit filed later tells', () => {
    const permits = [
      told('permit:2', '2006-02-01', {
        ...{ uses: ['medical'], does: ['changes', 'fromParking'], lots: ['0001002'] },
        added: [['medical', 500, '2004-06-01']]
      }),
      told('permit:1', '2004-02-01', { added: [['office', 900, '2004-06-01']] })
    ];
    const lots = [lotRow(LOT), lotRow('0001002')];
    const state = start({ works: [work('permit:2', open, permits)], lots });
    expect(state.jobsUnderWay[0].job).toMatchObject({
      ...{ id: 'permit:1', lots: [LOT], uses: ['office'], adds: true, changes: false, moved: [] },
      added: { office: { squareFeet: 900 } }
    });
    // Nor is there a job where the early one is judged to do none of the work.
    const none = [permits[0], told('permit:1', '2004-02-01', { does: [] })];
    expect(start({ works: [work('permit:2', open, none)], lots }).jobsUnderWay).toEqual([]);
  });

  it('names its project as the start does, and only one under way', () => {
    const things = [
      building({ id: 'permit:9', events: { 'permit-filed': '2008-01-01' } }),
      building({ id: 'case:1', kind: 'planning-case', events: { filed: '2004-01-01' } })
    ];
    const at = (project: string) =>
      start({
        works: [work('permit:1', open, undefined, project)],
        projects: [{ id: 'permit:9', things }]
      }).jobsUnderWay[0].job.project;
    expect(at('permit:9')).toBe('case:1');
    expect(at('permit:7')).toBeNull();
  });

  it('names the lots of the day', () => {
    const state = start({
      works: [work('permit:1', open, [told('permit:1', '2004-02-01', { lots: ['0001009'] })])],
      lots: [
        lotRow(LOT, { dropped: '2008-01-01', standing: false }),
        lotRow('0001009', { added: '2008-01-01' })
      ],
      changes: [{ day: '2008-01-01', dropped: [LOT], added: ['0001009'], combined: false }]
    });
    expect(state.jobsUnderWay[0].job.lots).toEqual([LOT]);
  });
});

describe('the floor of the committed state', () => {
  let state: CityState;
  beforeAll(() => {
    state = readStart(REPO, 2005);
  }, 60_000);

  it('gives City Hall floor', () => {
    // Its shape over the height a floor that the sizes measure (`heightPerFloor`): where that height
    // is measured anew, this moves with no change of the shape.
    const hall = state.lots.find((l) => l.lot === '0787001')!;
    expect(hall.floor?.from).toBe('carried-back');
    expect(hall.floor?.value.squareFeet).toBe(739_623);
    expect(hall.floorUse?.value).toBe('institutional');
    expect(hall.use?.value).toBe('vacant-or-parking');
  });

  it('gives every lot in use a finer use, since one without would be known for a lost house', () => {
    const inUse = state.lots.filter((l) => l.use && l.use.value !== 'vacant-or-parking');
    expect(inUse.length).toBeGreaterThan(140_000);
    expect(inUse.filter((l) => l.floorUse === null).map((l) => l.lot)).toEqual([]);
  });

  it('keeps use, homes and floorAreaSqft of every lot as they were', () => {
    // Of the start committed at 5bf475e56, before it had floor by use.
    const hash = createHash('sha256');
    for (const { lot, use, homes, floorAreaSqft } of state.lots)
      hash.update(canonicalJson({ lot, use, homes, floorAreaSqft }) + '\n');
    expect(hash.digest('hex')).toBe(
      '9d692a935a9f3703aec8312d7a5ab84f8c1f537259e0e150c18408634a0d3d1f'
    );
  });

  it('gives no flag, source, chance or later day in anything of the state', () => {
    const TOLD = /^(source|basis|mark|flags?|chance|known|figureDays|sameAs|built|builtLast)$/;
    const found: string[] = [];
    let walked = 0;
    const walk = (value: unknown, path: string, key: string): void => {
      walked += 1;
      if (typeof value === 'string') {
        // An id holds the year of its filing, and no engine may read a date from one.
        if (/^\d{4}(-\d{2}-\d{2})?$/.test(value) && value > DAY) found.push(`${path} ${value}`);
        if (/#|^(estimate|lot):/.test(value)) found.push(`${path} ${value}`);
      } else if (value !== null && typeof value === 'object') {
        if (key === 'from') found.push(path);
        for (const [name, held] of Object.entries(value)) {
          if (TOLD.test(name)) found.push(`${path}/${name}`);
          walk(held, `${path}/${name}`, name);
        }
      }
    };
    walk({ ...state, lots: state.lots.map(({ lot: _lot, ...rest }) => rest) }, '', '');
    expect(walked).toBeGreaterThan(1_000_000);
    expect(found).toEqual([]);
    expect(state.underWay.flatMap((u) => u.project.things).filter((t) => 'floor' in t)).toEqual([]);
  }, 60_000);

  it('names no job after a permit filed later, and no lot that does not stand', () => {
    const lots = new Set(state.lots.map((l) => l.lot));
    const projects = new Set(state.underWay.map((u) => u.project.id));
    const jobs = state.jobsUnderWay.map(({ job }) => job);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(jobs.length);
    expect(jobs.filter((j) => /^permit:20(0[5-9]|[12])/.test(j.id)).map((j) => j.id)).toEqual([]);
    expect(jobs.flatMap((j) => j.lots).filter((lot) => !lots.has(lot))).toEqual([]);
    expect(jobs.filter((j) => j.project !== null && !projects.has(j.project))).toEqual([]);
  });

  it('counts what it gives', () => {
    const { floor: counts, buildingsUnderWay } = state.counts;
    const floors = state.underWay.flatMap((u) => u.sizes.map((size) => size.floor));
    expect(buildingsUnderWay).toBe(1095);
    expect(counts.recorded + counts.heldBack + counts.none).toBe(buildingsUnderWay);
    expect(floors.filter((held) => held !== null)).toHaveLength(counts.recorded);
    expect(state.jobsUnderWay.filter((j) => j.floor !== null)).toHaveLength(counts.jobs);
    expect(counts.plans).toBe(1757);
  });

  describe('beside what became of the work', () => {
    const fates = new Map<string, 'finished' | 'failed' | 'open'>();
    let dated: DatedFloor;
    beforeAll(() => {
      dated = datedFloor(REPO);
      const { projects } = theRecord(REPO).history;
      for (const work of [...projects.flatMap((p) => p.things), ...dated.works]) {
        const fate = finishedOf(work) ? 'finished' : endingOf(work) ? 'failed' : 'open';
        fates.set(work.id, fate);
        // A job may be named after another of its permits.
        if ('permits' in work) for (const p of work.permits) fates.set(p.id, fate);
      }
    }, 300_000);
    /** Of the work that ended, the share that was finished. */
    const finished = (ids: string[]): number => {
      const ended = ids.map((id) => fates.get(id)!).filter((fate) => fate !== 'open');
      expect(ended.length).toBeGreaterThan(30);
      return ended.filter((fate) => fate === 'finished').length / ended.length;
    };

    it('gives floor to buildings that were finished about as often as to others', () => {
      const sizes = state.underWay.flatMap((u) => u.sizes);
      const [some, none] = [true, false].map((has) =>
        finished(sizes.filter((s) => (s.floor !== null) === has).map((s) => s.building))
      );
      expect(Math.abs(some - none)).toBeLessThan(0.15);
    });

    it('gives a size, a move and each flag to jobs that were finished as often as to others', () => {
      const jobs = state.jobsUnderWay;
      expect(jobs.filter(({ job }) => fates.get(job.id) === 'failed').length).toBeGreaterThan(900);
      const tells: ((j: JobUnderWay) => boolean)[] = [
        (j) => j.floor !== null,
        (j) => j.job.moved.length > 0,
        (j) => j.job.adds,
        (j) => j.job.uses.length > 1
      ];
      for (const tell of tells) {
        const [some, others] = [jobs.filter(tell), jobs.filter((j) => !tell(j))];
        const shares = [some, others].map((of) => finished(of.map((j) => j.job.id)));
        expect(Math.abs(shares[0] - shares[1])).toBeLessThan(0.15);
      }
    });

    it('gives no floor of a source that was not there by the day', () => {
      const things = theRecord(REPO).history.projects.flatMap((p) => p.things);
      const floorOf = new Map(things.map((t) => [t.id, t.floor]));
      const given = state.underWay.flatMap((u) => u.sizes.filter((s) => s.floor !== null));
      for (const { building: id, floor: held } of given) {
        expect(held!.from).toBe('recorded');
        const { byUse, known } = floorOf.get(id)!;
        expect(known! <= DAY).toBe(true);
        for (const { source, basis = source } of Object.values(byUse))
          expect(['planning', 'words']).toContain(basis);
      }
    });
  });

  it('gives floor to lots that were built on about as often as those of their kind with none', () => {
    const { projects, jobs } = theRecord(REPO).history;
    const dir = join(REPO, 'replay/data/lots');
    const rows = new Map(readData<LotRow>(dir, 'lots').map((row) => [row.lot, row]));
    const changes = readData<LotChange>(dir, 'changes');
    const work = [
      ...projects.flatMap((p) => p.things).filter((t) => t.kind === 'building'),
      ...jobs!.filter((j) => j.adds)
    ].filter((w) => finishedSince(w, DAY) !== null);
    const builtOn = new Set(
      work.flatMap((w) => w.lots).flatMap((lot) => lotsOn(lot, DAY, rows, changes))
    );
    const share = (lots: StartLot[]) => lots.filter((l) => builtOn.has(l.lot)).length / lots.length;
    const byHand = new Set(readStanding(REPO).map((row) => row.lot));

    const isVacant = (l: StartLot) => l.use?.value === 'vacant-or-parking';
    const kinds = Map.groupBy(
      state.lots.filter((l) => !byHand.has(l.lot)),
      (l) =>
        [
          l.use === null ? 'none' : isVacant(l) ? 'vacant' : 'in use',
          l.yearBuilt === null ? 'no year' : 'year',
          (l.floorAreaSqft?.value ?? 0) > 0 ? 'sized' : 'not sized'
        ].join()
    );
    const seen = [...kinds].map(([kind, lots]) => {
      const some = lots.filter((l) => l.floor !== null);
      const none = lots.filter((l) => l.floor === null);
      // Nothing to compare is what hides it best: all lots of a kind have a floor, or none has.
      if (some.length > 0 && none.length > 0)
        expect([kind, Math.abs(share(some) - share(none)) < 0.05]).toEqual([kind, true]);
      return [kind, some.length > 0, none.length > 0].join();
    });
    expect(seen.sort()).toEqual([
      'in use,no year,not sized,true,false',
      'in use,no year,sized,true,false',
      'in use,year,not sized,true,false',
      'in use,year,sized,true,false',
      'none,no year,not sized,false,true',
      'vacant,no year,not sized,false,true',
      'vacant,no year,sized,true,false',
      'vacant,year,not sized,true,false',
      'vacant,year,sized,true,false'
    ]);
  }, 60_000);

  describe('beside what is known of the lots', () => {
    let sources: ReturnType<typeof lotFloorSources>;
    beforeAll(() => {
      sources = lotFloorSources(committedSources(REPO));
    }, 300_000);

    it('has a range that holds four in five of what can be measured, as of every source', () => {
      const off = Object.values(carriedBackOff(sources)).flat();
      expect(off.length).toBeGreaterThan(100_000);
      expect(centileOf(off, 0.1)).toBeCloseTo(CARRIED_BACK.low, 2);
      expect(centileOf(off, 0.9)).toBeCloseTo(CARRIED_BACK.high, 2);
      expect(heldBy(off, CARRIED_BACK)).toBeCloseTo(0.8, 2);
    }, 60_000);

    it('has no floor that is there twice more often for an estimate than by chance', () => {
      const { of } = foundFloor(sources);
      const isEstimate = new Map(sources.lots.map((lot) => [lot.lot, of(lot) === null]));
      const given = state.lots.filter((l) => l.floor !== null);
      const often = Map.groupBy(given, (l) => l.floor!.value.squareFeet);
      const later = given.filter((l) => l.floor!.from === 'carried-back');
      const share = (lots: StartLot[]) =>
        lots.filter((l) => isEstimate.get(l.lot)).length / lots.length;
      const isTwice = (l: StartLot) => often.get(l.floor!.value.squareFeet)!.length > 1;
      const apart = (lots: StartLot[]) =>
        share(lots.filter(isTwice)) - share(lots.filter((l) => !isTwice(l)));
      const isVacant = (l: StartLot) => l.use?.value === 'vacant-or-parking';
      expect(Math.abs(apart(later.filter((l) => !isVacant(l))))).toBeLessThan(0.05);
      // Half of the vacant lots have an estimate: 473 of 921. Were all of them one, or none, what
      // follows would say nothing.
      expect(Math.abs(share(later.filter(isVacant)) - 0.51)).toBeLessThan(0.05);
      // The estimates of vacant lots are held to chance, not to the known floors. Those are of other
      // sizes, and a small floor is there twice far more often than a large one. Among the small ones
      // too few are there once to compare, and they are off chance themselves: of the 96 known floors
      // under 2,000 square feet 0.802 are there twice, where chance gives 0.859. No check
      // holds those.
      const vacant = later.filter((l) => isVacant(l) && isEstimate.get(l.lot));
      expect(vacant.length).toBeGreaterThan(300);
      /** Of the whole numbers within 10% of a floor, and 10 at least, the share that a lot has. */
      const chanceOf = ({ floor }: StartLot): number => {
        const own = floor!.value.squareFeet;
        const reach = Math.max(10, Math.round(own / 10));
        const from = Math.max(1, own - reach);
        const near = Array.from({ length: own + reach - from + 1 }, (_, i) => from + i);
        const others = near.filter((squareFeet) => squareFeet !== own);
        return others.filter((squareFeet) => often.has(squareFeet)).length / others.length;
      };
      const byChance = vacant.reduce((sum, l) => sum + chanceOf(l), 0) / vacant.length;
      expect(Math.abs(vacant.filter(isTwice).length / vacant.length - byChance)).toBeLessThan(0.05);
      // Nor do many lots have one and the same.
      const same = Map.groupBy(later, (l) => l.floor!.value.squareFeet);
      expect(Math.max(...[...same.values()].map((lots) => lots.length))).toBeLessThan(8);
    });
  });

  it('gives all floor that is carried back one range', () => {
    const ratios = state.lots
      .filter((l) => l.floor?.from === 'carried-back' && l.floor.value.squareFeet > 10_000)
      .map((l) => (l.floor!.value.high / l.floor!.value.low).toFixed(2));
    expect(new Set(ratios).size).toBe(1);
  });

  it('has the floor of lots that the hand file says stood, and none of those that did not', () => {
    const rows = readStanding(REPO);
    // The roll has this one in use, so that it has the estimate that every such lot has.
    const IN_USE: Record<string, unknown> = { '3721006': expect.any(Number) };
    const floorOn = new Map(state.lots.map((l) => [l.lot, l.floor]));
    for (const { lot, stood, byShape, squareFeet = byShape } of rows)
      expect([lot, floorOn.get(lot)?.value.squareFeet ?? null]).toEqual([
        ...[lot, stood ? squareFeet : (IN_USE[lot] ?? null)]
      ]);
    for (const lot of ['3702055', '3719003', '3721006'])
      expect(rows.find((r) => r.lot === lot)?.stood).toBe(false);
    expect(STANDING_PATH).toBe('replay/hand/standing-2005.json');
  });

  it('gives an engine the opening of the hand file', () => {
    let given: CityState['office'] | null = null;
    const engine = {
      id: 'asks',
      run: ({ office }: Pick<CityState, 'office'>) => {
        given = office;
        return historyOf([]);
      }
    };
    runEngine({
      engine,
      start: state,
      market: () => NO_MARKET,
      months: 252,
      seeds: [1],
      context: CONTEXT
    });
    expect(given).toMatchObject({
      ...{ day: DAY, smallSqft: 314_714, largeSqft: 385_861, lostSqft: 337_010 }
    });
    expect(given).toEqual(
      officeOpening(
        REPO,
        state.underWay.map((u) => u.project)
      )
    );
  }, 60_000);
});
