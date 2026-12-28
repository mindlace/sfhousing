import { describe, expect, it } from 'vitest';
import { allLines } from '../measures';
import { AFFORDABLE_GROUPS } from '../measures/affordable';
import { irregularityOf } from '../measures/irregularity';
import type { Runs } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { recordYearsGuess } from './years';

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
