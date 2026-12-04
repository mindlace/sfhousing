// The render-time remaps of the public-money texts that hashed files keep (rule 38).
import { describe, expect, it } from 'vitest';
import { COVERAGE_OFF_SHORT_SENTENCE4 } from './money-copy';

describe('COVERAGE_OFF_SHORT_SENTENCE4', () => {
  it('word for word', () => {
    expect(COVERAGE_OFF_SHORT_SENTENCE4).toBe(
      'Switching a source off takes it out of every offer. City money that runs short makes ' +
        'projects wait for more. State and federal money is won in rounds; a project that loses ' +
        'applies to the next.'
    );
  });
});
