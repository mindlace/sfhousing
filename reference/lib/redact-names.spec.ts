import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CannotRun } from './cannot-run';
import { commit, sourceClaim, type Claim } from './claim';
import { ListedNames, PRIVATE_NAMES_PATH, readPrivateNames, type NameEntry } from './redact-names';

const sha = (t: string): string => createHash('sha256').update(t).digest('hex');
const claim = (
  id: string,
  description: string | undefined,
  type: 'permit' | 'case' = 'permit'
): Claim =>
  commit([
    sourceClaim({
      row: { source: 'fake', file: 'f'.repeat(64), row: 0, key: id },
      tag: 'use',
      about: { type, id },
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

/** One source's claims through a list of these entries. */
const redact = (given: Claim[], cut: Claim[], entries = [entry]) =>
  new ListedNames(entries).redact(given, cut);

describe('the listed names', () => {
  it('replaces each listed span and counts them', () => {
    const r = redact([claim('P1', GIVEN)], [claim('P1', CUT)]);
    expect(r.claims[0].values.description).toBe('call [phone]. signed [name] and [name].');
    expect(r.count).toBe(2);
  });

  it('leaves a permit that is not listed, and a claim with no description', () => {
    const r = redact(
      [claim('P1', GIVEN), claim('P2', GIVEN), claim('P1', undefined)],
      [claim('P1', CUT), claim('P2', CUT), claim('P1', undefined)]
    );
    expect(r.claims[1].values.description).toBe(CUT);
    expect(r.claims[2].values).toEqual({});
  });

  it('takes an entry of a case for that case, and for no permit of the same number', () => {
    const { permit: _, ...places } = entry;
    const list = new ListedNames([{ case: 'P1', ...places }]);
    const r = list.redact(
      [claim('P1', GIVEN, 'case'), claim('P1', GIVEN)],
      [claim('P1', CUT, 'case'), claim('P1', CUT)]
    );
    expect(r.claims.map((c) => c.values.description)).toEqual([
      'call [phone]. signed [name] and [name].',
      CUT
    ]);
    expect(() => list.end()).not.toThrow();
  });

  it('takes one entry in every source that holds its text', () => {
    const list = new ListedNames([entry]);
    for (let source = 0; source < 2; source++)
      expect(list.redact([claim('P1', GIVEN)], [claim('P1', CUT)]).count).toBe(2);
    expect(() => list.end()).not.toThrow();
  });

  it('stops on a listed permit whose text is not the listed one, and names the permit', () => {
    const run = () => redact([claim('P1', `${GIVEN} more`)], [claim('P1', `${CUT} more`)]);
    expect(run).toThrow(CannotRun);
    expect(run).toThrow(/permit P1/);
    expect(run).not.toThrow(/pat|sam/);
  });

  it('stops when the contact rules give another text than the spans were cut from', () => {
    const run = () => redact([claim('P1', GIVEN)], [claim('P1', GIVEN)]);
    expect(run).toThrow(/permit P1/);
  });

  it('stops at the end on an entry that no source met', () => {
    const list = new ListedNames([entry]);
    list.redact([claim('P2', GIVEN)], [claim('P2', CUT)]);
    expect(() => list.end()).toThrow(/permit P1/);
  });
});

describe('the list of private names', () => {
  /** A repo root whose list holds these entries. */
  const withEntries = (entries: object[]): string => {
    const root = mkdtempSync(join(tmpdir(), 'names-'));
    temps.push(root);
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    writeFileSync(join(root, PRIVATE_NAMES_PATH), JSON.stringify({ entries }));
    return root;
  };
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('takes an entry of a permit or of a case, and stops on one of both or of neither', () => {
    const { permit, ...places } = entry;
    const good = [entry, { case: '2099-000001PRJ', ...places }];
    expect(readPrivateNames(withEntries(good))).toEqual(good);
    expect(() => readPrivateNames(withEntries([{ permit, case: 'C1', ...places }]))).toThrow(
      CannotRun
    );
    expect(() => readPrivateNames(withEntries([places]))).toThrow(CannotRun);
  });
});
