import { describe, expect, it } from 'vitest';
import { drawnLines } from '../guesses/years';
import { floorOf } from '../lib/floor';
import type { ReplayedHistory, Thing } from '../lib/form';
import { measure } from '../measures';
import { SEEDS } from '../run/runner';
import type { Runs } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { approval } from '../test/work';
import type { Check } from './selftest-shared';
import { workChecks, workSelftests } from './selftest-work';

const YEARS = Array.from({ length: 21 }, (_, i) => 2005 + i);

/** A building of offices, shops and industrial space, authorised and finished in one year. */
const working = (year: number, office: number, retail: number, industrial: number): Thing =>
  building({
    events: { authorised: `${year}-02-01`, completed: `${year}-11-01` },
    floor: floorOf({ office, retail, industrial })
  });

/**
 * A record on which every fault shows: a stretch of much, one of little and one between, buildings
 * of uneven size, homes over a shop, a building that ended and an approval given back.
 */
const telling = historyOf(
  YEARS.flatMap((year, i) => {
    const much = [10, 1, 5][Math.floor(i / 7)];
    return [
      ...Array.from({ length: 10 }, (_, j) =>
        working(year, 2 ** j * 100 * much, 2 ** j * 30 * much, 2 ** j * 5 * much)
      ),
      building({
        homes: 5,
        events: { authorised: `${year}-02-01`, completed: `${year}-11-01` },
        floor: floorOf({ housing: 4000, retail: 60 * much })
      }),
      building({
        events: { authorised: `${year}-03-01`, ended: `${year}-09-01` },
        floor: floorOf({ office: 100 })
      })
    ];
  }),
  {
    officeApprovals: YEARS.map((year) =>
      approval({ when: `${year}-05-01`, givenBack: `${year + 1}-05-01` })
    )
  }
);

/** A record on which none can: each year has one building, of the same floor in each use. */
const flat = historyOf(YEARS.map((year) => working(year, 1000, 1000, 1000)));

const recordYears = (record: ReplayedHistory): Runs => ({
  id: 'record-years',
  cells: drawnLines(record, CONTEXT, SEEDS).cells,
  cannotSay: []
});
const truthOf = (record: ReplayedHistory) => measure(record, CONTEXT, ['work']);
const checksOf = (record: ReplayedHistory) =>
  workSelftests(record, CONTEXT, [recordYears(record)], truthOf(record));
const outcomes = (checks: Check[]) => Object.fromEntries(checks.map((c) => [c.name, c.passed]));

describe('the self-test of work space', () => {
  const truth = truthOf(telling);
  const drawn = recordYears(telling);
  const told = workSelftests(telling, CONTEXT, [drawn], truth);

  it('passes each engine on a record that shows its fault', () => {
    expect(outcomes(told)).toEqual({
      record: true,
      'shuffled-years': true,
      independent: true,
      'average-year': true,
      'uses-exchanged': true,
      'even-floors': true,
      'all-finished': true
    });
  });

  it('fails each engine whose fault the record cannot show', () => {
    expect(outcomes(checksOf(flat))).toEqual({
      record: true,
      'shuffled-years': false,
      independent: true,
      'average-year': false,
      'uses-exchanged': false,
      'even-floors': false,
      'all-finished': false
    });
  });

  it('fails independent projects on a record with no buildings', () => {
    const none = historyOf([]);
    expect(workChecks(none, CONTEXT, [], truthOf(none)).independent().passed).toBe(false);
  });

  it('fails the record when its score is not exact', () => {
    expect(workChecks(telling, CONTEXT, [], truthOf(flat)).record().passed).toBe(false);
  });

  it('fails the finished buildings where a cell of the record has no figure of theirs', () => {
    // Its low is 0, so nothing else tells of it.
    const more = { line: 'work/office-given-back', cell: 'none such', value: 1, low: 0, high: 1 };
    const withMore = [...truth, { ...more, n: 1 }];
    const got = workChecks(telling, CONTEXT, [], withMore)['all-finished']();
    expect(got.passed).toBe(false);
    expect(got.says).toContain('work/office-given-back 0 in 5 of 6 cells');
  });

  it('fails the years in the wrong order where their buildings are not as large', () => {
    // The year 2016 moves to 2025, so what its projects authorise in 2017 is past the last day.
    const project = [
      building({
        events: { authorised: '2016-05-01', completed: '2016-11-01' },
        floor: floorOf({ office: 900 })
      }),
      ...Array.from({ length: 20 }, () =>
        building({
          events: { authorised: '2017-05-01', completed: '2017-11-01' },
          floor: floorOf({ office: 600_000 })
        })
      )
    ];
    const late = {
      ...telling,
      projects: [...telling.projects, { id: 'project:late', things: project }]
    };
    const got = workChecks(late, CONTEXT, [], truthOf(late))['shuffled-years']();
    expect(got.passed).toBe(false);
    expect(got.says).toMatch(/^work\/authorised-all [0-9] of 21 inside; .*, outside; /);
    expect(got.says).toMatch(/largest difference 0\.0[3-9]\d*, limit 0\.03$/);
  });

  it('fails the average year where it beats a guess on a flow by year', () => {
    const cells = new Map(
      YEARS.map((year) => [`work/authorised-all|${year}`, Array<number>(10).fill(1e9)])
    );
    const guesses = [drawn, { id: 'pace-model', cells, cannotSay: [] }];
    const got = workChecks(telling, CONTEXT, guesses, truth)['average-year']();
    expect(got.passed).toBe(false);
    expect(got.says).toMatch(/than pace-model better on work\/authorised-all/);
  });

  it('says what each line gave', () => {
    const says = told.map((c) => c.says);
    expect(says[0]).toMatch(/^\d+ of \d+ cells scored, 0 not exact and inside$/);
    expect(says[2]).toContain('not judged: work/irregular-all-authorised variance-ratio');
    expect(says[4]).toContain('worse on work/completed-industrial');
    expect(says[4]).toMatch(/work\/authorised-all exact; work\/mixed-buildings exact$/);
    expect(says[6]).toMatch(/work\/office-given-back 0 in 5 of 5 cells, outside in \d of \d whose/);
  });
});
