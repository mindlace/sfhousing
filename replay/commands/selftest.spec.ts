import { describe, expect, it } from 'vitest';
import type { Reading } from '../lib/form';
import { scoreRuns } from '../score/score';
import { building, CONTEXT, historyOf } from '../test/make';
import { checkLine, selftests, sizesNear } from './selftest';

describe('selftest', () => {
  // One building: there is no other order to put its years in.
  const checks = selftests(
    historyOf([building({ homes: 3, events: { authorised: '2005-03-01' } })]),
    CONTEXT
  );

  it('says which check failed on a record that cannot show the fault', () => {
    expect(checks.map((c) => [c.name, c.passed])).toEqual([
      ['record', true],
      ['shuffled-years', false],
      ['independent', true],
      ['average-year', null]
    ]);
  });

  it('prints one line a check', () => {
    expect(checks.map(checkLine).map((l) => l.split(':')[0])).toEqual([
      'pass   record',
      'FAIL   shuffled-years',
      'pass   independent',
      'waits  average-year'
    ]);
    expect(checkLine(checks[3])).toBe('waits  average-year: waits for the guesses');
  });
});

describe('the sizes of the years in the wrong order', () => {
  /** `size/buildings` of one history with these shares, on a record of two halves. */
  const sizes = (...shares: number[]) => {
    const cells = ['1', '2-4'].slice(0, shares.length);
    const record = ['1', '2-4'].map((cell): Reading => ({
      line: 'size/buildings',
      cell,
      value: 0.5,
      low: 0.5,
      high: 0.5,
      n: 2
    }));
    const runs = {
      id: 'engine',
      cells: new Map(cells.map((cell, i) => [`size/buildings|${cell}`, [shares[i]]])),
      cannotSay: []
    };
    return sizesNear(scoreRuns(record, runs, []).find((s) => s.line.id === 'size/buildings')!);
  };

  it("pass within 0.01 of the record's, though outside its points", () => {
    const got = sizes(0.509, 0.491);
    expect(got.passed).toBe(true);
    expect(got.largest).toBeCloseTo(0.009, 10);
  });

  it('fail with one share 0.02 off', () => {
    const got = sizes(0.5, 0.48);
    expect(got.passed).toBe(false);
    expect(got.largest).toBeCloseTo(0.02, 10);
  });

  it('fail with a share the history does not give', () => {
    expect(sizes(0.5).passed).toBe(false);
  });
});
