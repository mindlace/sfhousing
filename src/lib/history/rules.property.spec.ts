import { describe, expect, it } from 'vitest';
import { dayOfText } from './days';
import { building, demolition, historyFile } from './fixtures/build-file';
import { oracleStory } from './fixtures/oracle';
import {
  CASES,
  ORDERS,
  SEED,
  bareReason,
  checkCase,
  gapStartOf,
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

  it('allows a bare lot only from the day its building ended on another lot', () => {
    const file = historyFile(
      [
        building('g', ['A', 'B'], { workBegan: '2015-01-01', delivered: '2024-01-01' }),
        demolition('d1', ['B'], { issued: '2024-06-01', completed: '2025-01-01' })
      ],
      [{ id: 'A', tile: true }, { id: 'B' }]
    );
    const h = planHistory(file);
    const story = oracleStory(file);
    const t = dayOfText('2026-01-01');
    const ended = dayOfText('2025-01-01');
    expect(gapStartOf(h, 'A', t)).toBe(ended);
    expect(bareReason(story, 'A', t, ended)).toBe('its building ended on another lot');
    // A gap that began later, on another day, is not this case: the check still reports it.
    expect(bareReason(story, 'A', t, dayOfText('2025-06-01'))).toBeNull();
  });
});
