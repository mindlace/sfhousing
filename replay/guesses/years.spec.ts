import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exactly, floorOf } from '../lib/floor';
import { seeded } from '../lib/random';
import { allLines, measure } from '../measures';
import { AFFORDABLE_GROUPS } from '../measures/affordable';
import { irregularityOf } from '../measures/irregularity';
import type { Runs } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { theRecord } from '../record/sites';
import { job } from '../test/work';
import { drawnLines, recordYearsGuess, yearDraws } from './years';

const YEARS = Array.from({ length: 21 }, (_, i) => 2005 + i);
const SEEDS = [1, 2, 3, 4, 5];

/**
 * Year `i` authorises `i + 1` buildings of one home, completed two years on. From 2015 work on each
 * begins in its year.
 */
const record = historyOf(
  YEARS.flatMap((year, i) =>
    Array.from({ length: i + 1 }, () =>
      building({
        homes: 1,
        events: {
          authorised: `${year}-03-01`,
          ...(year >= 2015 && { 'work-began': `${year}-04-01` }),
          ...(year + 2 <= 2025 && { completed: `${year + 2}-05-01` })
        }
      })
    )
  )
);
const runs = recordYearsGuess(record, CONTEXT, SEEDS);

const valuesOf = (got: Runs, line: string, run: number, years = YEARS) =>
  years.map((year) => got.cells.get(`${line}|${year}`)![run]!);

describe('the record’s own years', () => {
  it('gives only values the record has, on yearly lines', () => {
    const had = YEARS.map((_, i) => i + 1);
    SEEDS.forEach((_, run) => {
      for (const value of valuesOf(runs, 'pace/homes-authorised', run))
        expect(had).toContain(value);
    });
    expect(valuesOf(runs, 'pace/homes-authorised', 0)).not.toEqual(had);
  });

  it('draws the same year for every line of one run', () => {
    SEEDS.forEach((_, run) => {
      const drawn = valuesOf(runs, 'pace/homes-authorised', run);
      expect(valuesOf(runs, 'pace/buildings-authorised', run)).toEqual(drawn);
      expect(valuesOf(runs, 'kinds/new-homes', run)).toEqual(drawn);
    });
  });

  it('draws again among a line’s own years when the year drawn is before them', () => {
    const years = YEARS.slice(10);
    const had = years.map((year) => year - 2004);
    SEEDS.forEach((_, run) => {
      const begun = valuesOf(runs, 'pace/homes-work-began', run, years);
      for (const value of begun) expect(had).toContain(value);
      expect(valuesOf(runs, 'pace/buildings-work-began', run, years)).toEqual(begun);
      // A year drawn that has work begun is the line's year too.
      const authorised = valuesOf(runs, 'pace/homes-authorised', run, years);
      authorised.forEach((value, i) => {
        if (value >= 11) expect(begun[i]).toBe(value);
      });
    });
    expect(runs.cells.has('pace/homes-work-began|2014')).toBe(false);
  });

  it('reads irregularity from the drawn series, with the drawn years’ own squares', () => {
    SEEDS.forEach((_, run) => {
      const series = valuesOf(runs, 'pace/homes-completed', run);
      // Every building is of one home, so a year's squares are its homes.
      const squares = series.reduce((a, b) => a + b, 0) / series.length;
      const want = irregularityOf(series, squares);
      const got = (cell: string) => runs.cells.get(`irregularity/homes-completed|${cell}`)![run];
      expect(got('variance-ratio')).toBeCloseTo(want.varianceRatio!, 10);
      expect(got('year-on-year')).toBeCloseTo(want.yearOnYear!, 10);
      expect(got('follows-last')).toBeCloseTo(want.followsLast!, 10);
    });
  });

  it('measures other lines on moved projects, which cannot say when work began', () => {
    expect(runs.cells.has('size/buildings|1')).toBe(true);
    const began = [...runs.cells.keys()].filter((key) => key.startsWith('time/'));
    expect(began.filter((key) => key.includes('work-began'))).toEqual([]);
    expect(runs.cannotSay).toEqual([]);
  });

  it('gives the same runs for the same seeds', () => {
    expect(recordYearsGuess(record, CONTEXT, SEEDS)).toEqual(runs);
    expect(runs.id).toBe('record-years');
  });
});

/**
 * Year `i` completes a building of 1 home, one of `i + 2` and one of 10 + `i` homes, all of them
 * affordable.
 */
const sized = historyOf(
  YEARS.slice(0, 19).flatMap((year, i) => {
    const events = { authorised: `${year}-03-01`, completed: `${year + 2}-05-01` };
    const affordable = 10 + i;
    return [
      building({ homes: 1, events }),
      building({ homes: i + 2, events }),
      building({
        homes: affordable,
        events,
        figures: [{ name: 'affordable-homes', value: affordable, when: `${year}-03-01` }]
      })
    ];
  })
);

describe('irregularity of buildings of different sizes', () => {
  const got = recordYearsGuess(sized, CONTEXT, SEEDS);
  // A year of the record is known by its total, and so are its buildings.
  const squaresOf = {
    'irregularity/': (total: number) => {
      const i = (total - 13) / 2;
      return total === 0 ? 0 : 1 + (i + 2) ** 2 + (10 + i) ** 2;
    },
    'affordable/mostly-irregularity-': (total: number) => total ** 2,
    'affordable/rest-irregularity-': (total: number) => (total === 0 ? 0 : 1 + (total - 1) ** 2)
  };
  const homesOfLine = {
    'irregularity/': 'pace/',
    'affordable/mostly-irregularity-': 'affordable/mostly-',
    'affordable/rest-irregularity-': 'affordable/rest-'
  };

  it.each(Object.keys(squaresOf) as (keyof typeof squaresOf)[])(
    'divides by the squared sizes of the drawn years’ buildings: %s',
    (prefix) => {
      SEEDS.forEach((_, run) => {
        const series = valuesOf(got, `${homesOfLine[prefix]}homes-completed`, run);
        const squares = series.map(squaresOf[prefix]).reduce((a, b) => a + b, 0) / series.length;
        const want = irregularityOf(series, squares).varianceRatio!;
        expect(got.cells.get(`${prefix}homes-completed|variance-ratio`)![run]).toBeCloseTo(
          want,
          10
        );
      });
    }
  );

  it('names series after lines the measures have', () => {
    const lines = new Set(allLines().map((l) => l.id));
    for (const { homes, irregularity } of AFFORDABLE_GROUPS)
      for (const step of ['authorised', 'completed']) {
        expect(lines).toContain(`${homes}homes-${step}`);
        expect(lines).toContain(`${irregularity}homes-${step}`);
      }
  });
});

/**
 * Year `i` authorises, and completes two years on, an office of `1000 (i + 1)` square feet, one of
 * 500, and a hotel of `100 (i + 1)`; and an office of `10 (i + 1)` is made homes.
 */
const working = historyOf(
  YEARS.flatMap((year, i) => {
    const events = { authorised: `${year}-03-01`, completed: `${year + 2}-05-01` };
    return [
      building({ events, floor: floorOf({ office: 1000 * (i + 1) }) }),
      building({ events, floor: floorOf({ office: 500 }) }),
      building({ events, floor: floorOf({ hotel: 100 * (i + 1) }) })
    ];
  }),
  {
    jobs: YEARS.map((year, i) =>
      job({
        events: { completed: `${year}-06-01` },
        moved: [{ from: 'office', to: 'housing', size: exactly(10 * (i + 1)) }]
      })
    )
  }
);

describe('work space in the record’s own years', () => {
  const got = recordYearsGuess(working, CONTEXT, SEEDS);
  /** The place in the record, 0 for 2005, of the year each run draws for each year. */
  const drawn = SEEDS.map((seed) => {
    const drawnOf = yearDraws(YEARS, YEARS, seeded(seed));
    return (year: number) => drawnOf(year, YEARS) - 2005;
  });
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;

  it('takes the value of the year drawn, by year', () => {
    SEEDS.forEach((_, run) => {
      expect(valuesOf(got, 'work/authorised-office', run)).toEqual(
        YEARS.map((year) => 1000 * (drawn[run](year) + 1) + 500)
      );
      expect(valuesOf(got, 'work/completed-all', run)).toEqual(
        YEARS.map((year) => {
          const at = drawn[run](year) - 2;
          return at < 0 ? 0 : 1100 * (at + 1) + 500;
        })
      );
    });
  });

  it('gives a group the mean of the years it drew', () => {
    const groups: [string, number[]][] = [
      ['2005 to 2009', YEARS.slice(0, 5)],
      ['2010 to 2014', YEARS.slice(5, 10)],
      ['2015 to 2019', YEARS.slice(10, 15)],
      ['2020 to 2025', YEARS.slice(15)]
    ];
    SEEDS.forEach((_, run) => {
      const at = (line: string, cell: string) => got.cells.get(`${line}|${cell}`)![run];
      for (const [cell, years] of groups) {
        const places = years.map(drawn[run]);
        expect(at('work/authorised-hotel', cell)).toBeCloseTo(
          mean(places.map((i) => 100 * (i + 1))),
          8
        );
        // What was authorised near the end of the record is completed after it, in no year.
        expect(at('work/completed-hotel', cell)).toBeCloseTo(
          mean(places.map((i) => (i < 2 ? 0 : 100 * (i - 1)))),
          8
        );
        expect(at('work/office-to-homes', cell)).toBeCloseTo(
          mean(places.map((i) => 10 * (i + 1))),
          8
        );
      }
    });
  });

  it('reads irregularity from the drawn years, with their own squared sizes', () => {
    SEEDS.forEach((_, run) => {
      const places = YEARS.map(drawn[run]);
      const office = places.map((i) => 1000 * (i + 1));
      const cases = [
        ['office', (i: number) => office[i] ** 2 + 500 ** 2],
        ['all', (i: number) => office[i] ** 2 + 500 ** 2 + (100 * (places[i] + 1)) ** 2]
      ] as const;
      for (const [use, squares] of cases) {
        const want = irregularityOf(
          valuesOf(got, `work/authorised-${use}`, run),
          mean(places.map((_, i) => squares(i)))
        );
        const at = (cell: string) =>
          got.cells.get(`work/irregular-${use}-authorised|${cell}`)![run];
        expect(at('variance-ratio')).toBeCloseTo(want.varianceRatio!, 10);
        expect(at('year-on-year')).toBeCloseTo(want.yearOnYear!, 10);
        expect(at('follows-last')).toBeCloseTo(want.followsLast!, 10);
      }
    });
  });

  it('measures its other lines on moved projects', () => {
    const cells = [...got.cells.keys()];
    expect(cells).toContain('work/largest-share|10%');
    expect(cells.filter((key) => key.startsWith('work/time-') && key.includes('began'))).toEqual(
      []
    );
  });
});

describe('the committed record', () => {
  const { history, context } = theRecord(resolve(import.meta.dirname, '../..'));

  it('draws each line of homes the same whether or not the record says floor', () => {
    const seeds = Array.from({ length: 100 }, (_, i) => i + 1);
    // Every line of work space needs floor, so without it only the others are left.
    const without = { ...history, cannotSay: [...history.cannotSay, 'floor-area' as const] };
    const was = drawnLines(without, context, seeds).cells;
    const is = drawnLines(history, context, seeds).cells;
    expect([...was.keys()].filter((key) => key.startsWith('work/'))).toEqual([]);
    expect(was.size).toBeGreaterThan(300);
    expect([...is].filter(([key]) => !key.startsWith('work/'))).toEqual([...was]);
  }, 60_000);

  it('has every line of work space by year in all the years, so none draws again', () => {
    const work = new Set(allLines().flatMap((l) => (l.family === 'work' && l.yearly ? l.id : [])));
    const held = measure(history, { ...context, ranges: false }).filter(
      (r) => work.has(r.line) && r.value !== null
    );
    expect(held).toHaveLength(work.size * 21);
  }, 60_000);
});
