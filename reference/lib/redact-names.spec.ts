import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CannotRun } from './cannot-run';
import { commit, sourceClaim, type Claim } from './claim';
import { redactListed, type NameEntry } from './redact-names';

const sha = (t: string): string => createHash('sha256').update(t).digest('hex');
const claim = (permit: string, description: string | undefined): Claim =>
  commit([
    sourceClaim({
      row: { source: 'fake', file: 'f'.repeat(64), row: 0, key: permit },
      tag: 'use',
      about: { type: 'permit', id: permit },
      event: 'status',
      day: null,
      field: null,
      measure: 'permit-desk',
      values: description === undefined ? {} : { description }
    })
  ])[0];

// Made-up names. The second text is the first as a contact rule left it.
const GIVEN = 'call 555-0142. signed pat example and sam sample.';
const CUT = 'call [phone]. signed pat example and sam sample.';
const spansOf = (text: string, ...words: string[]): [number, number][] =>
  words.map((w) => [text.indexOf(w), text.indexOf(w) + w.length]);
const entry: NameEntry = {
  permit: 'P1',
  sha256: sha(GIVEN),
  cut: sha(CUT),
  spans: spansOf(CUT, 'pat example', 'sam sample')
};

describe('the listed names', () => {
  it('replaces each listed span and counts them', () => {
    const r = redactListed([claim('P1', GIVEN)], [claim('P1', CUT)], [entry]);
    expect(r.claims[0].values.description).toBe('call [phone]. signed [name] and [name].');
    expect(r.count).toBe(2);
  });

  it('leaves a permit that is not listed, and a claim with no description', () => {
    const r = redactListed(
      [claim('P1', GIVEN), claim('P2', GIVEN), claim('P1', undefined)],
      [claim('P1', CUT), claim('P2', CUT), claim('P1', undefined)],
      [entry]
    );
    expect(r.claims[1].values.description).toBe(CUT);
    expect(r.claims[2].values).toEqual({});
  });

  it('stops on a listed permit whose text is not the listed one, and names the permit', () => {
    const run = () =>
      redactListed([claim('P1', `${GIVEN} more`)], [claim('P1', `${CUT} more`)], [entry]);
    expect(run).toThrow(CannotRun);
    expect(run).toThrow(/permit P1/);
    expect(run).not.toThrow(/pat|sam/);
  });

  it('stops when the contact rules give another text than the spans were cut from', () => {
    const run = () => redactListed([claim('P1', GIVEN)], [claim('P1', GIVEN)], [entry]);
    expect(run).toThrow(/permit P1/);
  });

  it('stops on an entry that meets no description', () => {
    const run = () => redactListed([claim('P2', GIVEN)], [claim('P2', CUT)], [entry]);
    expect(run).toThrow(/permit P1/);
  });
});
