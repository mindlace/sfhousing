import { describe, expect, it } from 'vitest';
import type { EarlierUse, MeasureContext, Site, Thing, When } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { sites } from './sites';

const site = (of: Partial<Site>): Site => ({
  combined: null,
  earlierUse: null,
  lotAreaSqft: null,
  ...of
});
const at = (
  homes: number,
  of: Partial<Site> | null = null,
  o: { lots?: string[]; day?: When | [When, ...When[]] } = {}
) =>
  building({
    homes,
    lots: o.lots ?? [],
    site: of && site(of),
    events: { authorised: o.day ?? '2010-01-01' }
  });

const readings = (things: Thing[], context: MeasureContext = CONTEXT) =>
  sites.read(historyOf(things), context);
const values = (got: ReturnType<typeof readings>, line: string) =>
  got.filter((r) => r.line === line).map((r) => [r.cell, r.value]);

describe('combined lots', () => {
  const project = (id: string, ...things: Thing[]) => ({ id, things });
  const read = (...projects: ReturnType<typeof project>[]) =>
    sites.read(historyOf([], { projects }), CONTEXT);

  it('reads a project as combined when one of its buildings is', () => {
    const got = read(
      project('a', at(5, { combined: false }), at(6, { combined: true })),
      project('b', at(20, { combined: false })),
      project('c', at(300, { combined: true }), at(1))
    );
    expect(values(got, 'sites/combined')).toEqual([
      ['1-9', null],
      ['10-49', 0.5],
      ['50-199', null],
      ['200+', 1]
    ]);
    expect(cellOf(got, 'sites/combined', '10-49')!.n).toBe(2);
  });

  it('leaves unknown sites out of the share and of n', () => {
    const got = read(
      project('a', at(5)),
      project('b', at(5, { combined: null })),
      project('c', at(5, { combined: false })),
      project('d', at(5, { combined: null }), at(1, { combined: true }))
    );
    expect(cellOf(got, 'sites/combined', '1-9')).toMatchObject({ value: 0.5, n: 2 });
  });

  it("sums a project's homes over the buildings authorised in the window", () => {
    const got = read(
      project('a', at(8, { combined: true }), at(100, { combined: true }, { day: '2004-01-01' }))
    );
    expect(cellOf(got, 'sites/combined', '1-9')).toMatchObject({ value: 1, n: 1 });
    expect(cellOf(got, 'sites/combined', '50-199')).toMatchObject({ value: null, n: 0 });
  });
});

describe('earlier use and lot size', () => {
  it('shares buildings over the earlier uses, leaving out unknown ones', () => {
    const uses: (EarlierUse | null)[] = ['housing', 'housing', 'commercial', 'other', null];
    const got = readings([...uses.map((earlierUse) => at(1, { earlierUse })), at(1)]);
    expect(values(got, 'sites/earlier-use')).toEqual([
      ['vacant-or-parking', 0],
      ['housing', 0.5],
      ['commercial', 0.25],
      ['industrial', 0],
      ['government', 0],
      ['other', 0.25]
    ]);
    expect(cellOf(got, 'sites/earlier-use', 'housing')!.n).toBe(4);
  });

  it('shares buildings over the lot sizes, each bound in the group above', () => {
    const areas = [2499, 2500, 4999.5, 5000, 9999, 10000, 19999, 20000, null];
    const got = readings(areas.map((lotAreaSqft) => at(1, { lotAreaSqft })));
    expect(values(got, 'sites/lot-size')).toEqual([
      ['under 2,500', 1 / 8],
      ['2,500-4,999', 2 / 8],
      ['5,000-9,999', 2 / 8],
      ['10,000-19,999', 2 / 8],
      ['20,000+', 1 / 8]
    ]);
    expect(cellOf(got, 'sites/lot-size', '20,000+')!.n).toBe(8);
  });

  it('gives null, never NaN, where no site is known', () => {
    const got = readings([at(5, null, { lots: ['0001001'] })]);
    const lines = ['sites/combined', 'sites/earlier-use', 'sites/lot-size'];
    const held = got.filter((r) => lines.includes(r.line));
    expect(held.every((r) => r.value === null && r.n === 0)).toBe(true);
  });

  it('widens the range by a claimed day that moves a building in or out of the window', () => {
    const got = readings([
      at(1, { earlierUse: 'housing' }),
      at(1, { earlierUse: 'commercial' }, { day: ['2005-01-01', '2004-12-31'] }),
      at(1, { earlierUse: 'industrial' }, { day: ['2004-12-31', '2005-01-01'] })
    ]);
    expect(cellOf(got, 'sites/earlier-use', 'housing')).toMatchObject({
      value: 0.5,
      low: 1 / 3,
      high: 1
    });
    expect(cellOf(got, 'sites/earlier-use', 'industrial')).toMatchObject({
      value: 0,
      low: 0,
      high: 1 / 3
    });
  });
});

describe('the blocks that hold the homes', () => {
  const blocks = (n: number) => ({ ...CONTEXT, blocks: n });

  it('puts all homes in the top block when one block holds them', () => {
    const got = readings(
      [at(5, null, { lots: ['0001001'] }), at(7, null, { lots: ['0001002'] })],
      blocks(100)
    );
    expect(values(got, 'sites/blocks')).toEqual([
      ['1%', 1],
      ['5%', 1],
      ['10%', 1]
    ]);
  });

  it("counts the top share of all blocks, rounded up, by the first lot's block", () => {
    const got = readings(
      [
        at(6, null, { lots: ['0001001', '0002001'] }),
        at(3, null, { lots: ['0002001'] }),
        at(1, null, { lots: ['0003A001'] }),
        at(100)
      ],
      blocks(21)
    );
    expect(values(got, 'sites/blocks')).toEqual([
      ['1%', 0.6],
      ['5%', 0.9],
      ['10%', 1]
    ]);
    expect(cellOf(got, 'sites/blocks', '1%')!.n).toBe(3);
  });

  it('gives no share when there are no blocks', () => {
    const got = readings([at(5, null, { lots: ['0001001'] })]);
    expect(cellOf(got, 'sites/blocks', '1%')).toMatchObject({ value: null, low: null });
  });
});

describe('a second try', () => {
  const first = (ended: When | [When, ...When[]], lots = ['0001001']) =>
    building({ homes: 10, lots, events: { 'permit-filed': '2005-01-01', ended } });
  const next = (day: When, lots = ['0001001'], homes = 10) =>
    building({ homes, lots, events: { 'permit-filed': day } });
  const tried = (...things: Thing[]) =>
    values(readings(things), 'sites/second-try').map(([, value]) => value);
  const one = (things: Thing[]) => cellOf(readings(things), 'sites/second-try', 'after 1')!;

  it('counts a new permit on the same lot as a second try, and one on another lot as none', () => {
    expect(tried(first('2010-01-01'), next('2011-06-01'))).toEqual([0, 1, 1]);
    expect(tried(first('2010-01-01'), next('2011-06-01', ['0002001']))).toEqual([0, 0, 0]);
    expect(
      tried(first('2010-01-01', ['0001001', '0002001']), next('2010-06-01', ['0002001']))
    ).toEqual([1, 1, 1]);
    expect(tried(first('2010-01-01'), next('2010-06-01', ['0001001'], 0))).toEqual([0, 0, 0]);
  });

  it('does not count a permit filed before the first try ended', () => {
    expect(tried(first('2010-01-01'), next('2009-06-01'))).toEqual([0, 0, 0]);
    expect(tried(first('2010-01-01'), next('2010-01-01'))).toEqual([0, 0, 0]);
  });

  it('counts no try after a building that finished before it ended', () => {
    const done = (certificate: When, ended: When) =>
      building({
        homes: 10,
        lots: ['0001001'],
        events: { 'permit-filed': '2005-01-01', certificate, ended }
      });
    const after = next('2014-01-01');
    expect(one([done('2008-01-01', '2012-06-01'), after])).toMatchObject({ n: 0 });
    expect(one([done('2012', '2012-06-01'), after])).toMatchObject({ n: 0 });
    expect(one([done('2015-01-01', '2012-06-01'), after])).toMatchObject({ n: 1 });
  });

  it('waits no longer than the history watched', () => {
    expect(tried(first('2024-06-01'))).toEqual([0, null, null]);
  });

  it('reads only tries that ended in the window, on a known day, on a known lot', () => {
    expect(one([first('2004-12-31')])).toMatchObject({ value: null, n: 0 });
    expect(one([first('2010')])).toMatchObject({ value: null, n: 0 });
    expect(one([first('2010-01-01', [])])).toMatchObject({ value: null, n: 0 });
  });

  it('leaves out a wait when a filing known only to the year it ended cannot be ordered', () => {
    expect(one([first('2010-03-01'), next('2010')])).toMatchObject({ n: 0 });
    expect(one([first('2010-03-01'), next('2010-06-01'), next('2010')])).toMatchObject({ n: 0 });
  });

  it('watches a wait to the start of a later year a filing is known only to', () => {
    const later = [first('2010-03-01'), next('2012')];
    expect(tried(...later)).toEqual([0, null, null]);
    expect(one(later)).toMatchObject({ n: 1 });
    expect(tried(...later, next('2013-06-01'))).toEqual([0, null, null]);
    expect(tried(...later, next('2011-06-01'))).toEqual([0, 1, 1]);
    expect(tried(...later, next('2014'))).toEqual([0, null, null]);
  });

  it('takes no account of a filing known only to a year before the ending or not watched', () => {
    expect(tried(first('2010-03-01'), next('2009'))).toEqual([0, 0, 0]);
    expect(tried(first('2010-03-01'), next('2026'))).toEqual([0, 0, 0]);
  });

  it('ranges over the claimed days of the ending', () => {
    expect(one([first(['2010-01-01', '2010-09-01']), next('2011-06-01')])).toMatchObject({
      value: 0,
      low: 0,
      high: 1
    });
  });
});
