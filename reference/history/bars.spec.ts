import { describe, expect, it } from 'vitest';
import { sweepBars, unsureFromOf, type BarCase } from './bars';

describe('sweepBars', () => {
  it('counts the square feet let in and left out, and chooses the bar where they are nearest', () => {
    const { rows, chosen } = sweepBars([
      { chance: 0.9, right: 'yes', squareFeet: 100 },
      { chance: 0.42, right: 'no', squareFeet: 300 },
      { chance: 0.62, right: 'yes', squareFeet: 300 },
      { chance: 0.1, right: 'unsure', squareFeet: 999 }
    ]);
    expect(rows).toHaveLength(19);
    expect(rows.find((r) => r.bar === 0.4)).toEqual({ bar: 0.4, letIn: 300, leftOut: 0 });
    expect(rows.find((r) => r.bar === 0.65)).toEqual({ bar: 0.65, letIn: 0, leftOut: 300 });
    expect(chosen).toBe(0.6); // the higher of the equal bars
  });

  it('takes sums that differ in their last bit for equal', () => {
    // Let in from 0.05 to 0.4: 0.1 + 0.2, which is 0.30000000000000004. Left out from 0.45: 0.3.
    const { rows, chosen } = sweepBars([
      { chance: 0.4, right: 'no', squareFeet: 0.1 },
      { chance: 0.4, right: 'no', squareFeet: 0.2 },
      { chance: 0.4, right: 'yes', squareFeet: 0.3 }
    ]);
    expect(rows[0].letIn).not.toBe(rows[18].leftOut);
    expect(chosen).toBe(0.95);
  });

  it('chooses none with no case read yes or no', () => {
    expect(sweepBars([{ chance: 0.5, right: 'unsure', squareFeet: 1 }]).chosen).toBeNull();
    expect(sweepBars([]).chosen).toBeNull();
  });
});

describe('sweepBars by the least wrong', () => {
  it('chooses the bar with the least let in and left out in all, the lowest of a tie', () => {
    const cases: BarCase[] = [
      { chance: 0.9, right: 'no', squareFeet: 100 },
      { chance: 0.3, right: 'no', squareFeet: 5 },
      { chance: 0.42, right: 'yes', squareFeet: 60 },
      { chance: 0.62, right: 'yes', squareFeet: 50 }
    ];
    // Wrong in all: 105 to 0.3, 100 to 0.4, 160 to 0.6. The two are nearest from 0.65 to 0.9.
    expect(sweepBars(cases, 'least-wrong').chosen).toBe(0.35);
    expect(sweepBars(cases, 'least-wrong').rows).toEqual(sweepBars(cases).rows);
    expect(sweepBars(cases).chosen).toBe(0.9);
  });

  it('takes totals that differ in their last bit for equal, and chooses none with nothing read', () => {
    const cases: BarCase[] = [
      { chance: 0.4, right: 'no', squareFeet: 0.1 },
      { chance: 0.4, right: 'no', squareFeet: 0.2 },
      { chance: 0.4, right: 'yes', squareFeet: 0.3 }
    ];
    expect(sweepBars(cases, 'least-wrong').chosen).toBe(0.05);
    expect(sweepBars([], 'least-wrong').chosen).toBeNull();
  });
});

describe('unsureFromOf', () => {
  const yes = (chance: number, squareFeet: number): BarCase => ({
    chance,
    right: 'yes',
    squareFeet
  });
  it('is the highest bar with 5% of the yes square feet under it, never above the bar', () => {
    const cases = [yes(0.12, 2), yes(0.22, 3), yes(0.32, 10), yes(0.72, 85)];
    // Under 0.3 lie 5 of 100; under 0.35, 15.
    expect(unsureFromOf(cases, 0.6)).toBe(0.3);
    expect(unsureFromOf(cases, 0.2)).toBe(0.2);
    expect(unsureFromOf(cases, null)).toBeNull();
    expect(unsureFromOf([yes(0.01, 1)], 0.6)).toBe(0);
  });
});
