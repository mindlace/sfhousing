import { describe, expect, it } from 'vitest';
import { FLAGS, NO_SIZES, PROJECT_FLAGS, SIZE_SOURCES, type ProjectSize } from './form';
import { flagText, noneText, projectFlagText, sourceText } from './plain';
import { asOne, rangeOfSum } from './range';
import { linesOf, reportOf, type Table } from './report';
import { ADDITION, allSources, BUILDING, madeCity } from './step-fixture';
import { alteration, building, OFFICES, planning, spreads } from './sources-fixture';
import { sizesFrom, type AllSources } from './step';

const tablesOf = (
  from: AllSources = madeCity(),
  sizes = sizesFrom(from, spreads),
  leftOut: ProjectSize[] = []
): Table[] =>
  reportOf(sizes, {
    things: from.things.history.things,
    leftOut,
    costs: new Map([
      [BUILDING, 3_000_000],
      [`permit:${ADDITION}`, 200_000]
    ])
  });
const table = (tables: Table[], title: string): Table => tables.find((t) => t.title === title)!;
const rowOf = (t: Table, ...starts: string[]): Record<string, string> => {
  const row = t.body.find((cells) => starts.every((s, i) => cells[i] === s));
  return Object.fromEntries(t.head.map((h, i) => [h, row?.[i] ?? 'no row']));
};

describe('the report on the sizes', () => {
  it('counts by state and uses those with a size, and gives their cost and width', () => {
    const t = table(tablesOf(), 'Buildings and demolitions with a size');
    expect(rowOf(t, 'buildings', 'delivered', 'other uses only')).toEqual({
      ...{ What: 'buildings', State: 'delivered', Uses: 'other uses only' },
      ...{ Number: '2', 'With a size': '1', Share: '50.0%', 'Cost, $M': '3' },
      ...{ 'Share of cost': '100.0%', 'Sq ft, 1,000s': '10', 'Middle width': expect.any(String) }
    });
    expect(rowOf(t, 'demolitions', 'delivered', 'other uses only').Number).toBe('1');
  });

  it('says what gives the sizes, and why there is none, in plain words', () => {
    const tables = tablesOf();
    const from = table(tables, 'What gives the total');
    expect(rowOf(from, 'buildings', 'delivered', "Planning's figure").Number).toBe('1');
    const none = table(tables, 'Why there is no size');
    expect(rowOf(none, 'no-source')).toMatchObject({
      'What it says': 'no source gives its floor',
      Buildings: '1'
    });
  });

  it('leaves what was given up out of every sum, and says how many', () => {
    const tables = tablesOf();
    const t = table(tables, 'In no total');
    expect(rowOf(t, 'buildings given up').Number).toBe('1');
    const all = table(tables, 'Buildings and demolitions with a size').body;
    expect(all.filter((row) => row[1] === 'ended')).toEqual([]);
  });

  it('adds up square feet by year and use, with the low and high of the sum', () => {
    const t = table(tablesOf(), 'Square feet by year and use, in thousands');
    const built = rowOf(t, '2015', 'built');
    expect(built['All but parking']).toMatch(/^10 \(\d+ to \d+\)$/);
    expect(built.Of).toBe('2');
    expect(built['With no size']).toBe('1');
    expect(rowOf(t, '2012', 'demolished').office).toMatch(/^5 \(/);
    expect(rowOf(t, '2012', 'added').office).toMatch(/^1 \(/);
  });

  it('gives a sum of many a narrower range than its parts', () => {
    const ids = Array.from({ length: 30 }, (_, i) => String(201301010100 + i));
    const from = allSources(
      ids.flatMap((id) => [
        building({ id, lots: `01${id.slice(-3)}01`, project: id }),
        planning(OFFICES, { id: `2012.${id.slice(-4)}`, project: id })
      ]),
      {
        cases: Object.fromEntries(ids.map((id) => [`permit:${id}`, [`case:2012.${id.slice(-4)}`]])),
        rolls: [],
        shapes: []
      }
    );
    const sizes = sizesFrom(from, spreads);
    const totals = [...sizes.things.values()].map((t) => t.total!);
    const { value, low, high } = rangeOfSum(totals, spreads);
    const of = (n: number): string => Math.round(n / 1000).toLocaleString('en-US');
    const cell = rowOf(
      table(tablesOf(from), 'Square feet by year and use, in thousands'),
      '2015',
      'built'
    )['All but parking'];
    expect(cell).toBe(`${of(value)} (${of(low)} to ${of(high)})`);
    const [one] = totals;
    expect((high - low) / value).toBeLessThan((one.high - one.low) / one.squareFeet);
  });

  const YEARS = 'Square feet by year and use, in thousands';

  it("takes a job's sizes of one year to err together", () => {
    const words = [
      ['added', 'office', 40_000],
      ['added', 'retail', 30_000]
    ] as const;
    const uses = { usesBefore: 'office,retail', usesAfter: 'office,retail' };
    const from = allSources([
      alteration({ id: ADDITION, words: words.map((w) => [...w]) }, { ...uses })
    ]);
    const sizes = sizesFrom(from, spreads);
    const amounts = Object.values(sizes.jobs[0].added);
    expect(amounts).toHaveLength(2);
    const { value, low, high } = rangeOfSum([asOne(amounts)], spreads);
    const of = (n: number): string => Math.round(n / 1000).toLocaleString('en-US');
    const cell = rowOf(table(tablesOf(from, sizes), YEARS), '2012', 'added')['All but parking'];
    expect(cell).toBe(`${of(value)} (${of(low)} to ${of(high)})`);
    expect(rangeOfSum(amounts, spreads).low).toBeGreaterThan(low);
  });

  it('counts no job as without a size whose floor is told as moved', () => {
    const from = madeCity();
    const sizes = sizesFrom(from, spreads);
    const [job] = sizes.jobs;
    const [added] = Object.values(job.added);
    job.added = {};
    job.moved = [{ from: 'parking', to: 'office', amount: added }];
    const unsized = (): string | undefined =>
      rowOf(table(tablesOf(from, sizes), YEARS), '2012', 'added')['With no size'];
    expect(unsized()).toBe('1');
    job.flags = ['told-as-moved'];
    expect(unsized()).toBe('no row');
  });

  it('gives the plans with no building, those in doubt or left out, and the lots', () => {
    const city = allSources(
      [building(), planning(OFFICES), planning(OFFICES, { id: '2020.0002', project: 'two' })],
      {}
    );
    for (const p of city.things.history.projects) p.values.state = 'open';
    const sizes = sizesFrom(city, spreads);
    const [plan] = sizes.projects.values();
    sizes.projects.set('three', { ...plan, project: 'three', flags: ['built-on-lot'] });
    const left: ProjectSize = { ...plan, project: 'four', flags: ['later-plan-on-lot'] };
    const t = table(
      tablesOf(city, sizes, [left]),
      'Plans with no building yet, and what stood on the lots'
    );
    expect(t.body).toEqual([
      ['plans', '2', '20'],
      ['of them: a building stands or is built on a lot of it', '1', '10'],
      ['left out, the same floor: a later plan is for a lot of it', '1', '10'],
      ['lots, by the shapes of 2023', '1', '11']
    ]);
  });

  it('prints tables in columns, or as markdown', () => {
    const t = { title: 'T', head: ['A', 'Bb'], body: [['long', '1']], note: 'N' };
    expect(linesOf([t], false)).toEqual(['T', 'A     Bb', 'long  1', 'N', '']);
    expect(linesOf([t], true)).toEqual([
      ...['### T', '', '| A | Bb |', '| --- | --- |', '| long | 1 |', '', 'N', '']
    ]);
  });

  it('has plain words for every name of the form', () => {
    expect(Object.keys(sourceText).sort()).toEqual([...SIZE_SOURCES].sort());
    expect(Object.keys(noneText).sort()).toEqual([...NO_SIZES].sort());
    expect(Object.keys(flagText).sort()).toEqual([...FLAGS].sort());
    expect(Object.keys(projectFlagText).sort()).toEqual([...PROJECT_FLAGS].sort());
    // It is said of words too.
    expect(flagText['use-without-column']).toBe('a figure by use leaves out one of its uses');
  });
});
