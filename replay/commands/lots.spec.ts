import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeData } from '../lib/files';
import { lotsInputs, lotsProblems } from './lots';

let root: string;

/** The files outside replay/lots that the rows are made from. */
const OTHER = [
  'replay/record/read.ts',
  'replay/commands/lots.ts',
  'replay/lib/form.ts',
  'replay/lib/days.ts',
  'replay/lib/order.ts',
  'reference/lib/csv.ts'
];

const write = (path: string, text: string) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};
const history = (things: string, projects = 'p') => {
  write(
    'reference/data/history/things/manifest.json',
    JSON.stringify({ form: 1, quality: 1, key: things })
  );
  write(
    'reference/data/history/projects/manifest.json',
    JSON.stringify({ form: 1, quality: 1, key: projects })
  );
};
const locked = (id: string, sha256 = 'a') => ({ id, files: [{ sha256 }] });
const locks = (sha256: string) => {
  write(
    'replay/sources.lock.json',
    JSON.stringify({ sources: [locked('replay-assessor-roll', sha256)] })
  );
  write(
    'pipeline/sources.lock.json',
    JSON.stringify({
      sources: ['datasf-parcel-attrs', 'datasf-height-bulk', 'datasf-parcels'].map((id) =>
        locked(id)
      )
    })
  );
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'replay-lots-'));
  history('t');
  locks('a');
  for (const file of ['replay/lots/facts.ts', ...OTHER]) write(file, 'export {};');
  writeData(join(root, 'replay/data/lots'), { lots: [] }, lotsInputs(root));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the lots' check", () => {
  it('finds the committed lots current', () => {
    expect(lotsProblems(resolve(import.meta.dirname, '../..'))).toEqual([]);
  });

  it('finds nothing wrong with files made from what is there', () => {
    expect(lotsProblems(root)).toEqual([]);
    write('replay/lots/facts.spec.ts', 'a spec makes no row');
    expect(lotsProblems(root)).toEqual([]);
  });

  it('says when the history has changed', () => {
    for (const keys of [
      ['u', 'p'],
      ['t', 'q']
    ]) {
      history(keys[0], keys[1]);
      expect(lotsProblems(root)).toEqual([
        'replay/data/lots: made from another history; run npx tsx replay/cli.ts lots'
      ]);
    }
  });

  it('says when a source or the code has changed', () => {
    const changed = [
      'replay/data/lots: made from other sources or code; run npx tsx replay/cli.ts lots'
    ];
    locks('b');
    expect(lotsProblems(root)).toEqual(changed);
    locks('a');
    write('replay/lots/facts.ts', 'export const a = 1;');
    expect(lotsProblems(root)).toEqual(changed);
  });

  it('says when other code the rows are made from has changed', () => {
    for (const file of OTHER) {
      write(file, 'export const a = 1;');
      expect(lotsProblems(root)).toEqual([
        'replay/data/lots: made from other sources or code; run npx tsx replay/cli.ts lots'
      ]);
      write(file, 'export {};');
    }
  });

  it('says when a file is not as written', () => {
    write('replay/data/lots/lots.ndjson.br', 'not brotli');
    expect(lotsProblems(root)).toHaveLength(1);
  });
});
