import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import { readSizesTable } from './rules';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sizes-rules-'));
  mkdirSync(join(root, 'reference/rules'), { recursive: true });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const table = {
  version: 1,
  model: 'jev-1.14.0',
  guide: 'What the state holds.',
  questions: { same_work: { type: 'noul', instructions: 'Is it the same work?' } },
  bars: { same_work: 0.7, other: null }
};
const write = (text: string) => writeFileSync(join(root, 'reference/rules/sizes-rooms.json'), text);

describe('readSizesTable', () => {
  it('reads the table of a question set', () => {
    write(JSON.stringify(table));
    expect(readSizesTable(root, 'rooms')).toEqual(table);
  });

  it('fails naming the file when it is absent, not JSON or not in the form', () => {
    const named = 'reference/rules/sizes-rooms.json';
    expect(() => readSizesTable(root, 'rooms')).toThrow(CannotRun);
    expect(() => readSizesTable(root, 'rooms')).toThrow(named);
    write('{');
    expect(() => readSizesTable(root, 'rooms')).toThrow(`${named}: not JSON`);
    write(JSON.stringify({ ...table, model: 'jev-1.15.0' }));
    expect(() => readSizesTable(root, 'rooms')).toThrow(`${named}: model`);
    write(JSON.stringify({ ...table, extra: 1 }));
    expect(() => readSizesTable(root, 'rooms')).toThrow(named);
  });
});
