import { describe, expect, it } from 'vitest';
import { dayOfText } from './days';
import { building, demolition, historyFile } from './fixtures/build-file';
import { oracleStory, tileStands } from './fixtures/oracle';
import {
  type Case,
  CASES,
  ORDERS,
  SEED,
  checkCase,
  generator,
  makeCase,
  ordersOf
} from './fixtures/random-lots';
import { planHistory } from './lots';

// A seeded property test: thousands of lots with random events, checked on every day where
// something changes and the days beside it, against the plan's own invariants and against an
// independent reading of the rules (fixtures/oracle.ts). Fixed seed, no clock. A failure prints
// the input.

describe('the rules on random lots', () => {
  it(`holds on ${CASES} seeded lots, by the plan's invariants and the rules read apart`, () => {
    const rnd = generator(SEED);
    for (let i = 0; i < CASES; i++) {
      const input = makeCase(rnd);
      const failed = checkCase(input);
      expect(failed, `case ${i}: ${failed.join('; ')}\ninput: ${JSON.stringify(input)}`).toEqual(
        []
      );
    }
  });

  it('reaches every order the review names', () => {
    const rnd = generator(SEED);
    const counts = new Map<string, number>(ORDERS.map((o) => [o, 0]));
    for (let i = 0; i < CASES; i++)
      for (const o of ordersOf(makeCase(rnd))) counts.set(o, (counts.get(o) ?? 0) + 1);
    expect([...counts].filter(([, n]) => n === 0).map(([o]) => o)).toEqual([]);
  });

  it('stands the tile building where its building ended on another lot (R72)', () => {
    const file = historyFile(
      [
        building('g', ['A', 'B'], { workBegan: '2015-01-01', delivered: '2024-01-01' }),
        demolition('d1', ['B'], { issued: '2024-06-01', completed: '2025-01-01' })
      ],
      [{ id: 'A', tile: true }, { id: 'B' }]
    );
    const story = oracleStory(file);
    const t = dayOfText('2026-01-01');
    expect(tileStands(story, 'A', t)).toBe(true);
    expect(
      planHistory(file)
        .lots.get('A')!
        .hide.every((e) => e.until !== undefined && e.until <= t)
    ).toBe(true);
  });

  it('shows the tile building after an unfinished flat building leaves a lot that would be bare (R65)', () => {
    // Found at 20,000 lots, seed 20261217, case 9578: b2 (no shape) begins, then leaves unfinished
    // at b1's arrival; b1 shares the lot, so nothing else is drawn before the demolition d3.
    const input: Case = {
      things: [
        building('b0', ['A'], {
          homes: 10,
          stories: 9,
          authorised: '2014-04-27',
          delivered: '2017-11-11'
        }),
        building('b1', ['A'], {
          homes: 10,
          stories: 15,
          issued: '2018-06-23',
          workBegan: '2020-07-19',
          delivered: '2020-03-29',
          documents: [{ stated: 'ground-broken', by: { day: '2017-04-14' } }]
        }),
        building('b2', ['A'], {
          homes: 10,
          stories: 1,
          filed: '2012-02-26',
          issued: '2013-10-28',
          authorised: '2017-05-20',
          workBegan: '2020-03-14'
        }),
        demolition('d3', ['A'], { completed: '2021-04-18' })
      ],
      lotSpecs: [{ id: 'A', tile: true }],
      facts: [],
      noShape: ['b2'],
      byLot: [],
      outlives: {},
      staysDrawn: []
    };
    expect(checkCase(input)).toEqual([]);
    const lot = planHistory(historyFile(input.things, input.lotSpecs, [], ['b2'])).lots.get('A')!;
    // b2's arrival no longer ends b0, which has a shape (R65, fix round 1): b0 stands until d3.
    expect(lot.hide[0].until).toBe(dayOfText('2021-04-18'));
  });
});
