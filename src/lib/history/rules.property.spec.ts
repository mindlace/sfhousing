import { describe, expect, it } from 'vitest';
import {
  CASES,
  ORDERS,
  SEED,
  checkCase,
  generator,
  makeCase,
  ordersOf
} from './fixtures/random-lots';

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
});
