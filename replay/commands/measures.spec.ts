import { describe, expect, it, vi } from 'vitest';
import type { Line } from '../lib/form';
import { allLines, FAMILIES } from '../measures';
import type { MeasuredLine } from '../measures/unit';
import { run, tables } from './measures';

// The record itself takes the shared cache.
vi.mock('../record/sites', async () => {
  const { building, CONTEXT, historyOf } = await import('../test/make');
  const history = historyOf([building({ homes: 3, events: { authorised: '2005-03-01' } })]);
  return { theRecord: () => ({ history, context: CONTEXT, key: 'a-record' }) };
});

const line = (
  id: string,
  family: Line['family'],
  title = 'Homes authorised',
  unit?: MeasuredLine['unit']
): MeasuredLine => ({
  id,
  family,
  title,
  unit,
  yearly: true,
  manyRecords: false,
  needs: []
});

const KEY = [
  '  n: what is behind a figure. With no size: counted in n; what is not known is left out of the',
  '  figure and allowed for in the high (of a share or a ratio, in the range). Estimated: sized as',
  '  others with about as many homes.'
];

describe('the tables of measures', () => {
  it('prints each family, line and cell with its range, and a dash for no value', () => {
    expect(
      tables(
        [line('pace/x', 'pace'), line('size/y', 'size')],
        [
          { line: 'pace/x', cell: '2005', value: 10, low: 8, high: 12, n: 3 },
          { line: 'size/y', cell: '1', value: 1 / 3, low: null, high: null, n: 0 }
        ]
      )
    ).toEqual([
      '== pace',
      'pace/x  Homes authorised',
      '  2005              10      8 to 12       n 3',
      '== size',
      'size/y  Homes authorised',
      '  1              0.333      - to -        n 0'
    ]);
  });

  it('shows square feet in thousands and how many things had no size', () => {
    const sized = { line: 'work/x', low: 2_718_408, high: 3_713_832 };
    expect(
      tables(
        // The unit is the line's own, whatever its title says.
        [line('work/x', 'work', 'Offices authorised, by year', 'square feet')],
        [
          { ...sized, cell: '2020', value: 3_022_108, n: 142, unsized: 10, estimated: 21 },
          { ...sized, cell: '2021', value: 4248, n: 3, unsized: 0, estimated: 0 }
        ]
      )
    ).toEqual([
      '== work',
      ...KEY,
      'work/x  Offices authorised, by year',
      '  2020           3022k  2718k to 3714k    n 142, 10 with no size, 21 estimated',
      '  2021            4.2k  2718k to 3714k    n 3'
    ]);
  });

  it('keeps the columns apart under a long cell', () => {
    const share = { line: 'work/y', value: 0.25, low: 0.2, high: 0.3, n: 9 };
    const rows = tables(
      [line('work/y', 'work', 'Share of buildings')],
      [
        { ...share, cell: '100,000-499,999' },
        { ...share, cell: '500,000+' }
      ]
    );
    expect(rows.slice(-2)).toEqual([
      '  100,000-499,999    0.25    0.2 to 0.3      n 9',
      '  500,000+           0.25    0.2 to 0.3      n 9'
    ]);
  });

  it('counts as square feet the lines that are, and no other', () => {
    const inThousands = allLines().filter((l) => {
      const reading = { line: l.id, cell: '2005', value: 5000, low: 5000, high: 5000, n: 1 };
      return tables([l], [reading]).at(-1)!.includes(' 5k ');
    });
    const flow = /^work\/((authorised|completed|added|demolished|into|out-of)-|office-approved$)/;
    const between = ['work/office-to-homes', 'work/parking-to-homes'];
    expect(inThousands.map((l) => l.id)).toEqual(
      allLines().flatMap((l) => (flow.test(l.id) || between.includes(l.id) ? l.id : []))
    );
    expect(inThousands.length).toBeGreaterThan(50);
  });

  it('shows small square feet in thousands, to one decimal and never as none', () => {
    const [small, tiny] = [292, 30].map((value) => ({
      ...{ line: 'work/x', cell: '2005', value, low: 0, high: 99_960, n: 1 }
    }));
    const rows = tables([line('work/x', 'work', 'Offices', 'square feet')], [small, tiny]);
    expect(rows.at(-2)).toMatch(/ 0\.3k +0k to 100k /);
    expect(rows.at(-1)).toMatch(/ <0\.1k /);
  });

  it('has no title over 100 characters', () => {
    const rows = tables(allLines(), []);
    expect(rows.filter((row) => row.length > 100)).toEqual([]);
    expect(rows.join(' ').replace(/ +/g, ' ')).toContain(
      'Square feet of institutional space added to standing buildings, a year, by group of years'
    );
  });
});

describe('measures', () => {
  async function ran(...args: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await run(args, { out: (l) => out.push(l), err: (l) => err.push(l) });
    return { code, out, err: err.join('\n') };
  }

  it('prints one family alone', async () => {
    const others = vi.spyOn(FAMILIES.pace, 'read');
    const one = await ran('--family', 'work');
    // It measures no other family.
    expect(others).not.toHaveBeenCalled();
    expect(one.code).toBe(0);
    expect(one.out.filter((row) => row.startsWith('== '))).toEqual(['== work']);
    const all = await ran();
    const from = all.out.indexOf('== work');
    expect(all.out.filter((row) => row.startsWith('== ')).length).toBe(9);
    expect(one.out).toEqual(all.out.slice(from));
  });

  it('could not run for a family it does not have', async () => {
    for (const args of [['work'], ['--family'], ['--family', 'floor'], ['--family', 'work', 'x']]) {
      const got = await ran(...args);
      expect(got.code).toBe(2);
      expect(got.err).toContain('measures [--family pace | ');
      expect(got.out).toEqual([]);
    }
  });
});
