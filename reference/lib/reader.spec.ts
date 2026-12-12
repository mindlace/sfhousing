import { describe, expect, it } from 'vitest';
import { fixtureInput, handInput } from '../test/fixture';
import { CannotRun } from './cannot-run';
import { entryOf } from './reader';

describe('entryOf', () => {
  it('returns the lock entry of an input that has one', () => {
    const input = fixtureInput('datasf-permits-newcon', [{ name: 'p.json', body: '[]' }]);
    expect(entryOf(input)).toBe(input.entry);
  });

  it('throws CannotRun naming the source when the input has no lock entry', () => {
    const input = handInput('datasf-permits-newcon');
    expect(() => entryOf(input)).toThrow(CannotRun);
    expect(() => entryOf(input)).toThrow('datasf-permits-newcon: no lock entry');
  });
});
