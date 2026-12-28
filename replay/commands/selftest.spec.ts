import { describe, expect, it } from 'vitest';
import { building, CONTEXT, historyOf } from '../test/make';
import { checkLine, selftests } from './selftest';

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
