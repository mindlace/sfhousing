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

  it('takes what yes and no mean of a yes-or-no question, and not yes alone', () => {
    const asks = (criteria: object) => {
      const same_work = { ...table.questions.same_work, criteria };
      write(JSON.stringify({ ...table, questions: { same_work } }));
      return () => readSizesTable(root, 'rooms').questions.same_work.criteria;
    };
    const both = { true: 'It is.', false: 'It is other work.' };
    expect(asks(both)()).toEqual(both);
    expect(asks({ false: both.false })()).toEqual({ false: both.false });
    expect(asks({ true: both.true })).toThrow('questions.same_work.criteria.false');
  });

  it('holds a choice to 1 to 255 options and a score to 2 to 10 levels', () => {
    const asks = (question: object) => {
      write(JSON.stringify({ ...table, questions: { q: question } }));
      return () => readSizesTable(root, 'rooms');
    };
    const choice = (n: number) => ({
      type: 'choice',
      instructions: 'Which?',
      criteria: Object.fromEntries(Array.from({ length: n }, (_, i) => [`o${i}`, 'one']))
    });
    const score = (n: number) => ({
      type: 'score',
      instructions: 'How far?',
      criteria: Array<string>(n).fill('one')
    });
    for (const q of [choice(1), choice(255), score(2), score(10)]) expect(asks(q)).not.toThrow();
    for (const q of [choice(0), choice(256), score(1), score(11)])
      expect(asks(q)).toThrow(CannotRun);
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
