import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FLOOR_USES, WORK_USES } from '../../../reference/lib/uses';
import { amountFrom, rangeOfSum } from '../../../reference/sizes/range';
import { readSizes } from '../../../reference/sizes/read';
import { exactly, floorOf } from '../../lib/floor';
import type {
  FloorByUse,
  FloorIn,
  FloorJob,
  FloorSize,
  MeasureContext,
  Thing
} from '../../lib/form';
import { building, CONTEXT, historyOf, type NamedEvents } from '../../test/make';
import { job } from '../../test/work';
import {
  floorItems,
  flowReadings,
  gainOf,
  isWithoutHomes,
  middlesOf,
  moveItems,
  type Counted,
  type FloorStep
} from './counted';

const { spreads } = readSizes(resolve(import.meta.dirname, '../../../reference/data'));
const RANGED: MeasureContext = { ...CONTEXT, spreads };
const roll = (squareFeet: number): FloorSize =>
  amountFrom({ value: squareFeet, source: 'roll', class: 'other', spreads, from: ['lot:1'] });
const spanOf = (squareFeet: number, low: number, high: number): FloorSize => ({
  ...exactly(squareFeet),
  low,
  high
});
/** Floor of these sizes; `uses` alone where it holds more than has a size. */
const floor = (byUse: FloorByUse, uses = Object.keys(byUse) as FloorIn['uses']): FloorIn => ({
  uses,
  total: null,
  byUse,
  known: null
});
const put = (events: NamedEvents, of?: FloorIn, more: Partial<Thing> = {}): Thing => {
  const { events: _events, ...rest } = more;
  return building({ events, floor: of, ...rest });
};
const authorised = (day: string, of?: FloorIn): Thing => put({ authorised: day }, of);

/** One year of a flow of items. */
const yearOfItems = (items: Counted[], year: number, context = RANGED) =>
  flowReadings({ line: 'work/a-line', items, context, by: 'year' }).find(
    (r) => r.cell === String(year)
  )!;
const offices = (things: Thing[], step: FloorStep = 'authorised') =>
  floorItems(historyOf(things), step, ['office']);

describe('what counts as floor', () => {
  it('adds up a year of offices as rangeOfSum does', () => {
    const sizes = [roll(100_000), roll(40_000), exactly(5000)];
    const things = sizes.map((office) => authorised('2010-05-01', floor({ office })));
    things.push(authorised('2011-05-01', floor({ office: roll(7000) })));
    expect(yearOfItems(offices(things), 2010)).toEqual({
      line: 'work/a-line',
      cell: '2010',
      ...rangeOfSum(sizes, spreads),
      n: 3,
      unsized: 0,
      estimated: 0
    });
  });

  it('takes the uses of one building as sizes that err together', () => {
    const [office, retail] = [roll(100_000), roll(40_000)];
    const items = floorItems(
      historyOf([authorised('2010-05-01', floor({ office, retail, housing: roll(9000) }))]),
      'authorised',
      WORK_USES
    );
    expect(yearOfItems(items, 2010)).toMatchObject({
      ...rangeOfSum([[office, retail]], spreads),
      n: 1
    });
  });

  it('reads 0 in a year with none, with a high of 0', () => {
    const items = offices([authorised('2010-05-01', floor({ office: roll(100_000) }))]);
    expect(yearOfItems(items, 2012)).toMatchObject({ value: 0, low: 0, high: 0, n: 0 });
    expect(flowReadings({ line: 'l', items: [], context: RANGED, by: 'year' })).toHaveLength(21);
  });

  it('dates each step by its own event, and a finish by the first certificate', () => {
    const steps = { authorised: '2010-05-01', certificate: '2012-01-01', completed: '2013-01-01' };
    const items = (step: FloorStep, kind: Thing['kind']) =>
      offices([put(steps, floorOf({ office: 1000 }), { kind })], step).map((i) => i.event.when);
    expect(items('authorised', 'building')).toEqual(['2010-05-01']);
    expect(items('completed', 'building')).toEqual(['2012-01-01']);
    expect(items('demolished', 'demolition')).toEqual(['2012-01-01']);
    expect(items('demolished', 'building')).toEqual([]);
    expect(items('completed', 'demolition')).toEqual([]);
    expect(items('added', 'alteration')).toEqual([]);
  });

  it('counts two permits of one tower as two buildings and its floor once', () => {
    const tower = floor({ office: roll(900_000) });
    const again: FloorIn = { ...floor({}, ['office']), sameAs: 'permit:tower' };
    const items = offices([authorised('2010-05-01', tower), authorised('2010-07-01', again)]);
    expect(yearOfItems(items, 2010)).toMatchObject({ value: 900_000, n: 2, unsized: 0 });
    const [count] = flowReadings({
      ...{ line: 'l', items, context: { ...RANGED, from: '2010-01-01' }, by: 'year', count: true }
    });
    expect(count).toEqual({ line: 'l', cell: '2010', value: 2, low: 2, high: 2, n: 2 });
  });

  it('counts a job of two projects once', () => {
    const [one, two] = [authorised('2010-05-01'), authorised('2010-06-01')];
    const both = job({
      events: { completed: '2012-02-01' },
      project: one.id,
      lots: [...one.lots, ...two.lots],
      added: { office: exactly(3000) }
    });
    const items = floorItems(historyOf([one, two], { jobs: [both] }), 'added', ['office']);
    expect(yearOfItems(items, 2012)).toMatchObject({ value: 3000, n: 1 });
  });

  it('widens the high, and not the value, by a building with no size', () => {
    const sized = [10_000, 20_000, 90_000].map((n) =>
      authorised('2010-05-01', floorOf({ office: n }))
    );
    const items = offices([...sized, authorised('2011-05-01', floor({}, ['office']))]);
    expect(yearOfItems(items, 2011)).toMatchObject({
      value: 0,
      low: 0,
      high: 20_000,
      n: 1,
      unsized: 1
    });
    expect(yearOfItems(items, 2010)).toMatchObject({ value: 120_000, high: 120_000, unsized: 0 });
  });

  it('takes the middle of the sized ones of the window alone', () => {
    const items = offices([
      authorised('1999-05-01', floorOf({ office: 1_000_000 })),
      authorised('2010-05-01', floorOf({ office: 10_000 })),
      authorised('2010-05-01', floorOf({ office: 30_000 })),
      authorised('2011-05-01', floor({}, ['office']))
    ]);
    expect(yearOfItems(items, 2011).high).toBe(20_000);
  });

  it('gives a use with a size its value where another use has none', () => {
    const shopAndOffice = floor({ office: exactly(8000) }, ['office', 'retail']);
    const history = historyOf([authorised('2010-05-01', shopAndOffice)]);
    const [all] = floorItems(history, 'authorised', WORK_USES);
    expect(all).toMatchObject({ sizes: [exactly(8000)], unsized: true, lacks: ['retail'] });
    expect(floorItems(history, 'authorised', ['office'])[0].unsized).toBe(false);
    expect(floorItems(history, 'authorised', ['retail'])[0].sizes).toEqual([]);
  });

  describe('the high of a building with no size for a use it names', () => {
    const sized = [
      authorised('2010-05-01', floorOf({ office: 10_000 })),
      authorised('2010-05-01', floorOf({ office: 10_000, retail: 3000 })),
      ...[2000, 3000, 3000].map((retail) => authorised('2010-05-01', floorOf({ retail })))
    ];
    /** What it adds to the high of a year in which nothing else stands. */
    const gain = (of: FloorIn, uses: Parameters<typeof floorItems>[2]): number => {
      const history = historyOf([...sized, authorised('2015-05-01', of)]);
      const { value, high } = yearOfItems(floorItems(history, 'authorised', uses), 2015);
      return high! - value!;
    };

    it('gains the middle of each use it lacks, the same on every line', () => {
      const both = floor({}, ['office', 'retail']);
      expect(gain(both, ['office'])).toBe(10_000);
      expect(gain(both, ['retail'])).toBe(3000);
      expect(gain(both, WORK_USES)).toBe(13_000);
    });

    it('tells the gain of one building over a set of uses', () => {
      const items = (things: Thing[]) => floorItems(historyOf(things), 'authorised', WORK_USES);
      const middles = middlesOf(items(sized));
      expect([...middles]).toEqual([
        ['office', 10_000],
        ['retail', 3000]
      ]);
      const [lacking] = items([authorised('2015-05-01', floor({}, ['office', 'retail']))]);
      expect(gainOf(lacking, middles)).toBe(13_000);
      expect(gainOf(items(sized)[0], middles)).toBe(0);
    });

    it('gains no more in all than its known total leaves', () => {
      const housing = exactly(20_000);
      const left = (squareFeet: number): FloorIn => ({
        ...floor({ housing }, ['housing', 'office', 'retail']),
        total: exactly(20_000 + squareFeet)
      });
      expect(gain(left(11_000), WORK_USES)).toBe(11_000);
      expect(gain(left(11_000), ['office'])).toBe(10_000);
      expect(gain(left(2000), ['office'])).toBe(2000);
      expect(gain(left(0), WORK_USES)).toBe(0);
      expect(gain(left(90_000), WORK_USES)).toBe(13_000);
    });

    it('reaches all its floor of unknown use, on each line and once on all work space', () => {
      for (const unknown of [exactly(750_000), exactly(400)]) {
        const housing = exactly(9000);
        const of: FloorIn = {
          ...floor({ housing, unknown }, ['housing', 'office', 'retail', 'unknown']),
          total: exactly(9000 + unknown.squareFeet)
        };
        for (const uses of [['office'], ['retail'], WORK_USES] as const)
          expect(gain(of, uses)).toBe(unknown.squareFeet);
        const history = historyOf([...sized, authorised('2015-05-01', of)]);
        const reading = (use: 'unknown' | 'office') =>
          yearOfItems(floorItems(history, 'authorised', [use]), 2015);
        expect(reading('unknown')).toMatchObject({ value: unknown.squareFeet, unsized: 0 });
        expect(reading('office')).toMatchObject({ value: 0, low: 0, unsized: 1 });
      }
    });
  });

  it('lowers the low by a permit that is right by a chance of 0.6', () => {
    const jobs = [
      job({ events: { completed: '2012' }, added: { office: exactly(1000) } }),
      job({
        ...{ events: { completed: '2012' }, added: { office: exactly(5000) } },
        chance: { adds: 0.6 }
      })
    ];
    const items = floorItems(historyOf([], { jobs }), 'added', ['office']);
    expect(yearOfItems(items, 2012)).toMatchObject({ value: 6000, low: 4000, high: 6000 });
    const counts = flowReadings({ line: 'l', items, context: RANGED, by: 'year', count: true });
    expect(counts.find((r) => r.cell === '2012')).toMatchObject({ value: 2, low: 1.6, high: 2 });
  });

  it('moves floor between years by the other claimed day', () => {
    const items = offices([
      put({ authorised: ['2010-12-30', '2011-01-05'] }, floorOf({ office: 9000 })),
      put({ authorised: ['2010-03-01', '2010-04-01'] }, floorOf({ office: 1000 })),
      put({ authorised: ['2004-12-01', '2005-02-01'] }, floorOf({ office: 400 }))
    ]);
    expect(yearOfItems(items, 2010)).toMatchObject({ value: 10_000, low: 1000, high: 10_000 });
    expect(yearOfItems(items, 2011)).toMatchObject({ value: 0, low: 0, high: 9000, n: 0 });
    expect(yearOfItems(items, 2005)).toMatchObject({ value: 0, low: 0, high: 400 });
  });

  it('never narrows a range by what may move out of it', () => {
    // What the rolls grew may be a seventh of what it says, and as one it leans by more than that:
    // with the large one a sum may have the lower low.
    const growth = (value: number) =>
      amountFrom({ value, source: 'roll-change', class: 'other', spreads, from: ['lot:1'] });
    const [stays, moves] = [Array<FloorSize>(1000).fill(growth(10_000)), growth(20_000_000)];
    const { low } = rangeOfSum([...stays, moves], spreads);
    expect(rangeOfSum(stays, spreads).low).toBeGreaterThan(low);
    const items = offices([
      ...stays.map((office) => authorised('2010-05-01', floor({ office }))),
      put({ authorised: ['2010-12-30', '2011-01-05'] }, floor({ office: moves }))
    ]);
    expect(yearOfItems(items, 2010).low).toBe(low);
  });

  it('keeps space of unknown use out of all work space, and on its own line', () => {
    const history = historyOf([
      authorised('2010-05-01', floorOf({ unknown: 7000 })),
      authorised('2010-05-01', floorOf({ office: 1000 })),
      authorised('2010-05-01', floor({})),
      authorised('2010-05-01')
    ]);
    const items = (uses: Parameters<typeof floorItems>[2]) =>
      yearOfItems(floorItems(history, 'authorised', uses), 2010);
    expect(items(WORK_USES)).toMatchObject({ value: 1000, high: 1000, n: 1, unsized: 0 });
    expect(items(['unknown'])).toMatchObject({ value: 7000, high: 21_000, n: 3, unsized: 2 });
  });

  it('takes a building with homes as holding housing, whatever else is known', () => {
    const history = historyOf([
      building({ homes: 3, events: { authorised: '2010-05-01' } }),
      building({
        ...{ kind: 'demolition', events: { completed: '2010-05-01' } },
        figures: [{ name: 'homes-removed', value: 2, when: null }]
      })
    ]);
    for (const step of ['authorised', 'demolished'] as const) {
      expect(floorItems(history, step, ['housing'])).toMatchObject([{ sizes: [], unsized: true }]);
      expect(floorItems(history, step, ['unknown'])).toEqual([]);
    }
  });

  it('counts nothing for a use given as 0', () => {
    const history = historyOf([
      authorised('2010-05-01', floorOf({ office: 0 })),
      authorised('2010-05-01', floor({ office: exactly(0), retail: exactly(500) }))
    ]);
    expect(floorItems(history, 'authorised', ['office', 'unknown'])).toEqual([]);
    expect(floorItems(history, 'authorised', ['retail'])).toHaveLength(1);
    const none = job({ events: { completed: '2012' }, added: { office: exactly(0) } });
    expect(floorItems(historyOf([], { jobs: [none] }), 'added', ['office', 'unknown'])).toEqual([]);
  });

  it('never counts parking', () => {
    const done = { completed: '2012-02-01' };
    const jobs = [
      job({ events: done, moved: [{ from: 'parking', to: 'housing', size: exactly(600) }] }),
      job({ events: done, moved: [{ from: 'parking', to: 'office', size: exactly(900) }] })
    ];
    const history = historyOf([], { jobs });
    expect(floorItems(history, 'added', ['housing', ...WORK_USES, 'unknown'])).toEqual([]);
    expect(moveItems(history, { to: 'housing' })).toEqual([]);
    expect(moveItems(history, { to: 'office' })).toMatchObject([{ sizes: [exactly(900)] }]);
    expect(moveItems(history, { from: 'parking', to: 'housing' })).toHaveLength(1);
    expect(moveItems(history, {})).toHaveLength(1);
  });

  it('puts a demolished office under demolished and not under out of offices', () => {
    const history = historyOf([
      put({ completed: '2012-02-01' }, floorOf({ office: 4000 }), { kind: 'demolition' })
    ]);
    expect(floorItems(history, 'demolished', ['office'])).toHaveLength(1);
    expect(moveItems(history, { from: 'office' })).toEqual([]);
  });

  it('counts the moves of one job as one, by the chance of its own kind', () => {
    const moved = [
      { from: 'office' as const, to: 'housing' as const, size: exactly(8000) },
      { from: 'retail' as const, to: 'housing' as const, size: null },
      { from: 'parking' as const, to: 'housing' as const, size: exactly(300) }
    ];
    const chance = { changes: 0.7, fromParking: 0.9 };
    const history = historyOf([], {
      jobs: [
        job({ events: { completed: '2012-02-01' }, moved, chance }),
        job({ events: {}, moved })
      ]
    });
    expect(moveItems(history, { to: 'housing' })).toMatchObject([
      { sizes: [exactly(8000)], unsized: true, chance: 0.7 }
    ]);
    expect(moveItems(history, { from: 'office', to: 'housing' })).toMatchObject([
      { sizes: [exactly(8000)], unsized: false }
    ]);
    expect(moveItems(history, { from: 'parking', to: 'housing' })).toMatchObject([
      { sizes: [exactly(300)], unsized: false, chance: 0.9 }
    ]);
  });

  it('takes a job that adds floor of no known use as unknown without a size', () => {
    const events = { completed: '2012-02-01' };
    const history = historyOf([], { jobs: [job({ events, adds: true }), job({ events })] });
    expect(floorItems(history, 'added', ['unknown'])).toMatchObject([{ sizes: [], unsized: true }]);
    expect(floorItems(history, 'added', ['housing', ...WORK_USES])).toEqual([]);
  });

  it('takes a job that adds floor of no size as lacking the one use it names, else unknown', () => {
    const events = { completed: '2012-02-01' };
    const lackingOf = (o: Omit<Partial<FloorJob>, 'events'>) =>
      FLOOR_USES.filter((use) =>
        floorItems(historyOf([], { jobs: [job({ events, ...o })] }), 'added', [use]).some(
          (item) => item.unsized
        )
      );
    expect(lackingOf({ adds: true, uses: ['housing'] })).toEqual(['housing']);
    expect(lackingOf({ adds: true, uses: ['housing', 'retail'] })).toEqual(['unknown']);
    expect(lackingOf({ adds: true, uses: [] })).toEqual(['unknown']);
    expect(lackingOf({ changes: true, uses: ['office'] })).toEqual([]);
    // Its uses are those of the building: homes added over a shop are no shop added.
    const added = { housing: exactly(500) };
    expect(lackingOf({ added, uses: ['housing', 'retail'] })).toEqual([]);
    expect(lackingOf({ added: { ...added, unknown: exactly(90) }, uses: ['retail'] })).toEqual([]);
  });

  it('lets each use a job names reach what it added of unknown use alone', () => {
    const added = { unknown: exactly(1_000_000) };
    const events = { completed: '2012-02-01' };
    const history = historyOf([], { jobs: [job({ events, added, uses: ['office', 'retail'] })] });
    const read = (uses: Parameters<typeof floorItems>[2]) =>
      yearOfItems(floorItems(history, 'added', uses), 2012);
    for (const uses of [['office'], ['retail'], WORK_USES] as const)
      expect(read(uses)).toMatchObject({ value: 0, low: 0, high: 1_000_000, unsized: 1 });
    expect(read(['unknown'])).toMatchObject({ value: 1_000_000, high: 1_000_000, unsized: 0 });
    expect(read(['hotel'])).toMatchObject({ high: 0, n: 0 });
  });

  it('counts each job that changes a use, also one that names no move', () => {
    const events = { completed: '2012-02-01' };
    const garage = { from: 'parking' as const, to: 'housing' as const, size: exactly(600) };
    const jobs = [
      job({ events, changes: true, chance: { changes: 0.7 } }),
      job({ events, moved: [garage] }),
      job({ events, moved: [garage], changes: true }),
      job({ events, moved: [{ from: 'office', to: 'retail', size: exactly(900) }] })
    ];
    const history = historyOf([], { jobs });
    expect(moveItems(history, {})).toMatchObject([
      { sizes: [], unsized: true, chance: 0.7 },
      { sizes: [], unsized: true, chance: 1 },
      { sizes: [exactly(900)], unsized: false, chance: 1 }
    ]);
    expect(moveItems(history, { to: 'housing' })).toEqual([]);
  });

  it('widens a high by the permits the record is unsure of, each by its chance', () => {
    const jobs = [job({ events: { completed: '2012' }, added: { office: exactly(2000) } })];
    const items = floorItems(historyOf([], { jobs }), 'added', ['office']);
    const unsure = [0.4, 0.3].map((chance) => ({ what: 'adds' as const, year: 2013, chance }));
    const of = { line: 'l', items, context: RANGED, by: 'year' as const, unsure };
    const at = (readings: ReturnType<typeof flowReadings>) =>
      readings.find((r) => r.cell === '2013');
    expect(at(flowReadings({ ...of, count: true }))).toMatchObject({ value: 0, high: 0.7, n: 0 });
    expect(at(flowReadings(of))).toMatchObject({ value: 0, high: 1400, n: 0 });
  });

  it('takes plain numbers of an engine as they are', () => {
    const things = [
      put({ authorised: ['2010-12-30', '2011-01-05'] }, floorOf({ office: 9000 })),
      authorised('2010-05-01', floorOf({ office: 1000.5 })),
      authorised('2010-05-01', floor({}, ['office']))
    ];
    const unranged = { ...CONTEXT, ranges: false as const };
    expect(yearOfItems(offices(things), 2010, unranged)).toMatchObject({
      value: 10_000.5,
      low: 10_000.5,
      high: 10_000.5,
      n: 3
    });
    const whole = [authorised('2010-05-01', floorOf({ office: 1000 }))];
    expect(yearOfItems(offices(whole), 2010)).toMatchObject({ value: 1000, low: 1000, high: 1000 });
  });

  it('takes all the lows and all the highs where nothing says how sizes err', () => {
    const sizes = [spanOf(1000, 500, 3000), spanOf(2000, 1500, 2500)];
    const items = offices(sizes.map((office) => authorised('2010-05-01', floor({ office }))));
    expect(yearOfItems(items, 2010, CONTEXT)).toMatchObject({ value: 3000, low: 2000, high: 5500 });
  });

  it('marks the sizes that are estimates', () => {
    const housing = { ...exactly(12_000), from: ['estimate:homes'] };
    const items = floorItems(
      historyOf([authorised('2010-05-01', floor({ housing }))]),
      'authorised',
      ['housing']
    );
    expect(yearOfItems(items, 2010)).toMatchObject({ value: 12_000, estimated: 1, unsized: 0 });
  });

  it('reads a building known only to its year in that year', () => {
    const items = offices([authorised('2010', floorOf({ office: 1000 }))]);
    expect(yearOfItems(items, 2010)).toMatchObject({ value: 1000, low: 1000, n: 1 });
  });

  it("gives groups of years a year's worth, by the years of the window", () => {
    const items = offices([
      authorised('2011-05-01', floorOf({ office: 50_000 })),
      put({ authorised: ['2014-12-30', '2015-01-05'] }, floorOf({ office: 10_000 }))
    ]);
    const read = (from: string) =>
      flowReadings({ line: 'l', items, context: { ...RANGED, from }, by: 'group' });
    expect(read('2005-01-01').map((r) => [r.cell, r.low, r.value, r.high, r.n])).toEqual([
      ['2005 to 2009', 0, 0, 0, 0],
      ['2010 to 2014', 10_000, 12_000, 12_000, 2],
      ['2015 to 2019', 0, 0, 2000, 0],
      ['2020 to 2025', 0, 0, 0, 0]
    ]);
    expect(read('2011-01-01')[0]).toMatchObject({ cell: '2010 to 2014', value: 15_000 });
  });
});

describe('a building without homes', () => {
  const events = { authorised: '2010-05-01' };
  it('is one with no home counted and no housing among its uses', () => {
    expect(isWithoutHomes(put(events, floorOf({ retail: 900 })))).toBe(true);
    expect(isWithoutHomes(building({ homes: 0, events }))).toBe(true);
    expect(isWithoutHomes(put(events, floor({})))).toBe(true);
    expect(isWithoutHomes(put(events, floor({}, ['housing'])))).toBe(false);
    expect(isWithoutHomes(building({ homes: 2, events, floor: floorOf({ retail: 900 }) }))).toBe(
      false
    );
  });
});
