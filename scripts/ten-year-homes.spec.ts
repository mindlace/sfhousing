// The first ten years' affordable completions (closing design, Measurements): the tiers below
// market and the funded homes read from a hand-made view at the end of model month 120.
import { describe, expect, it } from 'vitest';
import { tenYearHomes, type TenYearHomes } from './ten-year-homes';

type View = Parameters<typeof tenYearHomes>[0];

/**
 * A view of a dataset dated 30 November 2026: 130 calendar months from November 2026, the dataset
 * date's own month (as `monthsOf` starts a real view), filled through entry `through`, its tier
 * and money rows by hand. Model month 120 ends on 29 November 2036, in entry 120.
 */
function view(through: number, money: boolean): View {
  const months = Array.from({ length: 130 }, (_, i) => Date.UTC(2026, 10 + i, 1) / 86_400_000);
  const zero = { veryLow: 0, low: 0, moderate: 0, aboveModerate: 0, unrecorded: 0 };
  const tiers = months.slice(0, through + 1).map(() => ({ ...zero }));
  const funded = months.slice(0, through + 1).map(() => 0);
  if (through >= 119) {
    // Entry 119, October 2036, is a month early: a reader of it gets these.
    tiers[119] = { veryLow: 7, low: 8, moderate: 9, aboveModerate: 98, unrecorded: 1 };
    funded[119] = 25;
  }
  if (through >= 120) {
    tiers[120] = { veryLow: 10, low: 20, moderate: 5, aboveModerate: 99, unrecorded: 1 };
    funded[120] = 30;
  }
  return {
    months,
    filledThrough: through,
    tiers,
    money: money ? { fundedHomes: funded } : null
  };
}

describe('tenYearHomes', () => {
  it('reads the tiers below market and the funded homes at the end of month 120', () => {
    // Entry 120 is November 2036, which holds the end of model month 120; it ends on 30 November.
    const read: TenYearHomes = tenYearHomes(view(129, true), 'v-test', 'today');
    expect(read).toEqual({
      datasetVersion: 'v-test',
      outlook: 'today',
      month: Date.UTC(2036, 10, 30) / 86_400_000,
      completed: { veryLow: 10, low: 20, moderate: 5 },
      fundedHomes: 30
    });
  });

  it('reads fundedHomes null for a view with no money', () => {
    expect(tenYearHomes(view(129, false), 'v-test', 'today').fundedHomes).toBeNull();
  });

  it('throws when the view is not filled through month 120', () => {
    expect(() => tenYearHomes(view(119, true), 'v-test', 'today')).toThrow(
      'the view is filled through entry 119, not entry 120 (model month 120)'
    );
  });
});
