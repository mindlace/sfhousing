import { describe, expect, it } from 'vitest';
import type { CityState, IsoDay, StartLot, Thing } from '../lib/form';
import type { LotChange, LotRow, RollRow } from '../lots/facts';
import { building, historyOf } from '../test/make';
import { compareWithRoll } from './compare';

const DAY: IsoDay = '2015-01-01';
const A = '0001001';
const B = '0001002';
const C = '0001003';
const D = '0001004';
const E = '0001005';

const rollRow = (lot: string, homes: number, over: Partial<RollRow> = {}): RollRow => ({
  lot,
  homes,
  use: 'housing',
  code: '',
  stories: null,
  floorAreaSqft: null,
  yearBuilt: null,
  lotAreaSqft: null,
  ...over
});
const lot = (id: string): LotRow => ({
  lot: id,
  block: id.slice(0, 4),
  added: null,
  dropped: null,
  standing: true,
  centre: null,
  zoningToday: null,
  heightLimitTodayFt: null
});
/** A state of 2007 holding these lots; null for homes it does not know. */
const stateOf = (homes: [string, number | null][]): CityState => ({
  day: '2007-01-01',
  rollYear: 2007,
  lots: homes.map(
    ([id, n]) =>
      ({
        lot: id,
        onRoll: true,
        homes: n === null ? null : { value: n, from: 'recorded' },
        lastSale: null
      }) as StartLot
  ),
  underWay: [],
  jobsUnderWay: [],
  office: {} as CityState['office'],
  counts: {} as CityState['counts']
});
let made = 0;
const work = (
  kind: Thing['kind'],
  lots: string[],
  homes: number | null,
  completed = '2010-06-01',
  more: Partial<Record<'certificate', string>> = {}
): Thing => {
  const name =
    kind === 'building' ? 'homes' : kind === 'alteration' ? 'net-homes' : 'homes-removed';
  made += 1;
  return building({
    id: `${kind}:${made}`,
    kind,
    lots,
    events: { completed, ...more },
    figures: homes === null ? [] : [{ name, value: homes, when: completed }]
  });
};

interface Made {
  earlier: [string, number | null][];
  later: RollRow[];
  things?: Thing[];
  changes?: LotChange[];
}
const compare = (o: Made) =>
  compareWithRoll(stateOf(o.earlier), historyOf(o.things ?? []), o.later, DAY, {
    earlier: o.earlier.map(([id, n]) => rollRow(id, n ?? 0)),
    lots: [...new Set([...o.earlier.map(([id]) => id), ...o.later.map((r) => r.lot)])].map(lot),
    changes: o.changes ?? []
  });

describe('the history beside a later roll', () => {
  it('adds what the history finished and takes off what it removed', () => {
    const got = compare({
      earlier: [[A, 4]],
      later: [rollRow(A, 14)],
      things: [work('building', [A], 10), work('demolition', [A], 2), work('alteration', [A], 1)]
    });
    expect(got).toMatchObject({ lots: 1, rollChange: 10, historyChange: 9, gap: 0.1 });
  });

  it('reads only lots on both rolls', () => {
    const got = compare({
      earlier: [
        [A, 1],
        [B, 2],
        [C, null]
      ],
      later: [rollRow(A, 3), rollRow(C, 5), rollRow(D, 7), rollRow(E, 0)],
      things: [work('building', [A], 2), work('building', [C], 4), work('building', [D], 6)]
    });
    expect(got).toMatchObject({ lots: 1, rollChange: 2, historyChange: 2, gap: 0 });
    expect(got.outside).toEqual([
      { group: 'unknown in the start state', lots: 1, earlier: 0, later: 5, history: 4 },
      { group: 'unknown on the later roll', lots: 0, earlier: 0, later: 0, history: 0 },
      { group: 'on the earlier roll only', lots: 1, earlier: 2, later: 0, history: 0 },
      { group: 'on the later roll only', lots: 2, earlier: 0, later: 7, history: 6 }
    ]);
    expect(got.leftOut).toEqual({ works: 1, added: 6, removed: 0 });
    expect(got.zeroed).toMatchObject({ lots: 2, rollChange: 7, historyChange: 6 });
    expect(got.city).toMatchObject({ rollChange: 12, historyChange: 12, gap: 0 });
  });

  it('takes housing with no homes on the later roll as no value', () => {
    const got = compare({
      earlier: [
        [A, 1],
        [B, 2]
      ],
      later: [rollRow(A, 0), rollRow(B, 0, { use: 'commercial' })]
    });
    expect(got).toMatchObject({ lots: 1, rollChange: -2 });
    expect(got.outside[1]).toEqual({
      group: 'unknown on the later roll',
      lots: 1,
      earlier: 1,
      later: 0,
      history: 0
    });
  });

  it('takes a count the floor cannot hold as no value, and says what each roll loses', () => {
    const got = compare({
      earlier: [
        [A, 1],
        [B, null]
      ],
      later: [rollRow(A, 20, { floorAreaSqft: 900 }), rollRow(B, 3, { floorAreaSqft: 360 })]
    });
    expect(got).toMatchObject({ lots: 0, rollChange: 0 });
    expect(got.outside[1]).toMatchObject({ lots: 1, earlier: 1, later: 0 });
    expect(got.tooSmall).toEqual({
      earlier: { lots: 0, homes: 0 },
      later: { lots: 1, homes: 20 }
    });
    expect(got.city.rollChange).toBe(2);
  });

  it("counts work finished on the later roll's own day or after as not yet there", () => {
    const finished = (day: string, certificate?: string) =>
      compare({
        earlier: [[A, 1]],
        later: [rollRow(A, 1)],
        things: [work('building', [A], 5, day, certificate ? { certificate } : {})]
      }).historyChange;
    expect(finished('2014-12-31')).toBe(5);
    expect(finished('2014')).toBe(5);
    expect(finished(DAY)).toBe(0);
    expect(finished('2015')).toBe(0);
    expect(finished('2007-01-01')).toBe(5);
    expect(finished('2007')).toBe(5);
    expect(finished('2006-12-31')).toBe(0);
    expect(finished('2006')).toBe(0);
    // Only events to the day before the later roll are read.
    expect(finished('2014-11-01', '2015-03-01')).toBe(5);
    expect(finished('2006-11-01', '2008-03-01')).toBe(0);
  });

  it('shares the homes of work on several lots, each home once', () => {
    const got = compare({
      earlier: [
        [A, 0],
        [B, 0]
      ],
      later: [rollRow(A, 3), rollRow(B, 2)],
      things: [work('building', [B, A], 5)]
    });
    expect(got.historyChange).toBe(5);
    expect(got.differences).toEqual([]);
  });

  it('counts the work that says no number of homes', () => {
    const got = compare({
      earlier: [[A, 1]],
      later: [rollRow(A, 2)],
      things: [work('alteration', [A], null), work('demolition', [A], null)]
    });
    expect(got).toMatchObject({ historyChange: 0, withoutFigure: 2 });
  });

  it("sorts each lot's difference into one cause and the causes add up to the gap", () => {
    const changes = [{ day: '2010-01-01', dropped: ['0001009'], added: [B], combined: false }];
    const got = compare({
      earlier: [
        [A, 1],
        [B, 1],
        [C, 1],
        [D, 1],
        [E, 1]
      ],
      later: [rollRow(A, 1), rollRow(B, 4), rollRow(C, 9), rollRow(D, 1), rollRow(E, 4)],
      things: [
        work('building', [A], 6, '2014-06-01'),
        work('building', [D], 2),
        work('building', [E], 5)
      ],
      changes
    });
    expect(got.causes).toEqual([
      { cause: 'finished within a year of a roll', lots: 1, homes: 6, over: 6, under: 0 },
      { cause: 'lot changed between the rolls', lots: 1, homes: -3, over: 0, under: -3 },
      { cause: 'roll changed with nothing in the history', lots: 1, homes: -8, over: 0, under: -8 },
      { cause: 'history with nothing in the roll', lots: 1, homes: 2, over: 2, under: 0 },
      { cause: 'sizes differ', lots: 1, homes: 2, over: 2, under: 0 }
    ]);
    const sum = got.causes.reduce((n, c) => n + c.homes, 0);
    expect(sum).toBe(got.historyChange - got.rollChange);
    expect(got.differences.map((d) => d.lot)).toEqual([C, A, B, D, E]);
  });

  it('gives the lag to work finished within a year of either roll', () => {
    const cause = (day: string) =>
      compare({
        earlier: [[A, 1]],
        later: [rollRow(A, 5)],
        things: [work('building', [A], 2, day)]
      }).causes.find((c) => c.lots === 1)!.cause;
    for (const day of ['2006-01-01', '2007-12-31', '2014-01-01', '2015-12-31', '2015']) {
      expect(cause(day)).toBe('finished within a year of a roll');
    }
    expect(cause('2005-12-31')).toBe('roll changed with nothing in the history');
    expect(cause('2016-01-01')).toBe('roll changed with nothing in the history');
    expect(cause('2008-01-01')).toBe('sizes differ');
  });
});
