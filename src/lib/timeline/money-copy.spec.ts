// The render-time remaps of the public-money texts that hashed files keep (rule 38).
import { describe, expect, it } from 'vitest';
import { COVERAGE_OFF_SHORT_SENTENCE4 } from './money-copy';

describe('COVERAGE_OFF_SHORT_SENTENCE4', () => {
  it('word for word', () => {
    expect(COVERAGE_OFF_SHORT_SENTENCE4).toBe(
      'Switching a source off takes it out of every offer, so projects go ahead on the rest, at ' +
        'lower odds. A source that runs short makes projects wait for its next money; once it ' +
        'has had its last money, it closes, as if switched off.'
    );
  });
});
