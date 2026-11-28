import { describe, expect, it } from 'vitest';
import { ELECTION_DAYS, EARLIEST } from './funding-sources';

describe('earliest starts', () => {
  it('ELECTION_DAYS lists no day yet, at tier 4 labelled invented', () => {
    expect(ELECTION_DAYS.value).toEqual([]);
    expect(ELECTION_DAYS.provenance).toMatchObject({
      tier: 4,
      label: 'Election days: none listed yet (invented)'
    });
    expect(EARLIEST).toEqual({});
  });
});
