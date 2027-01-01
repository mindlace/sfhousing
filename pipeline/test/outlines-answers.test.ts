import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MultiPoly } from '../geom';
import {
  answerKey,
  ANSWERS_TSV,
  answersHash,
  formatAnswers,
  parseAnswers,
  seenHash,
  type OutlineAnswer,
  type SourceOutline
} from '../lib/outlines/answers';

const a: OutlineAnswer = {
  overture: ['o1', 'o2'],
  city: ['201006.0000001', '201006.0000002'],
  choice: 'city',
  better: '',
  sure: 'high',
  reason: 'Yellow follows the "shared" wall; cyan is shifted',
  date: '2026-12-29',
  reader: 'r1',
  seen: 'a'.repeat(64),
  piece: '',
  to: ''
};
const b: OutlineAnswer = { ...a, overture: ['o3'], choice: 'neither', better: 'overture' };
const roofLeft: OutlineAnswer = {
  ...a,
  overture: ['o1'],
  city: [],
  choice: 'part',
  piece: '-122.41,37.79,31',
  to: 'o9'
};

const box = (x: number, y: number): MultiPoly => [
  [
    [
      [x, y],
      [x + 0.0001, y],
      [x + 0.0001, y + 0.0001]
    ]
  ]
];
const o1: SourceOutline = { id: 'o1', shape: box(-122.41, 37.79) };
const o2: SourceOutline = { id: 'o2', shape: box(-122.42, 37.79) };
const c1: SourceOutline = { id: '201006.0000001', shape: box(-122.41, 37.78) };
const moved = (o: SourceOutline, by: number): SourceOutline => ({
  ...o,
  shape: o.shape.map((poly) => poly.map((ring) => ring.map(([x, y]) => [x + by, y])))
});

/** One answer as the table holds it, whatever its fields say. */
const tsvOf = (answer: object): string => formatAnswers([answer as OutlineAnswer]);

describe('the table of answers', () => {
  it('reads back what it writes, sorted by key', () => {
    expect(parseAnswers(formatAnswers([b, a]))).toEqual([a, b]);
  });

  it('keeps tabs and line ends of a reason out of the table', () => {
    const reason = ' Two\troofs,\r\none\nyard ';
    expect(parseAnswers(formatAnswers([{ ...a, reason }]))).toEqual([
      { ...a, reason: 'Two roofs, one yard' }
    ]);
  });

  it.each([
    ['a choice it does not know', { choice: 'maybe' }],
    ['neither without the better one', { choice: 'neither', better: '' }],
    ['a better one without neither', { better: 'city' }],
    ['add with an Overture building', { choice: 'add', overture: ['x'] }],
    ['city for a building only the City has', { choice: 'city', overture: [] }],
    ['city with no City piece', { choice: 'city', city: [] }],
    ['the City the better with no City piece', { choice: 'neither', better: 'city', city: [] }],
    ['no outline at all', { choice: 'add', overture: [], city: [] }],
    ['join with one City piece', { choice: 'join', city: ['201006.0000001'] }],
    ['the same outline twice', { overture: ['o1', 'o1'] }],
    ['a sure it does not know', { sure: 'very' }],
    ['a date that is no day', { date: '29 December' }],
    ['a day that does not exist', { date: '2026-13-45' }],
    ['a day past the end of its month', { date: '2026-02-30' }],
    ['no reader', { reader: '' }],
    ['a seen that is no hash', { seen: 'abc' }],
    ['part with no building named', { ...roofLeft, choice: 'part', to: '' }],
    ['a building named without part', { ...roofLeft, choice: 'own' }],
    ['own with no piece', { ...roofLeft, choice: 'own', piece: '', to: '' }],
    ['a piece with another choice', { ...roofLeft, choice: 'drop', to: '' }],
    ['a piece that is no place', { ...roofLeft, piece: 'here' }],
    ['a piece of two outlines', { ...roofLeft, overture: ['o1'], city: ['201006.0000001'] }]
  ])('refuses %s, naming the line', (_, change) => {
    expect(() => parseAnswers(tsvOf({ ...a, ...change }))).toThrow(/^answers.tsv line 2: /);
  });

  it('refuses a line with a cell too few and another header', () => {
    const tsv = formatAnswers([a]);
    expect(() => parseAnswers(tsv.replace(/\t\n$/, '\n'))).toThrow(/^answers.tsv line 2: /);
    expect(() => parseAnswers(tsv.replace('overture', 'ours'))).toThrow(/^answers.tsv line 1: /);
  });

  it('takes an answer about an outline with no City one', () => {
    const alone = (['overture', 'drop', 'gone', 'unclear', 'neither'] as const).map(
      (choice, i): OutlineAnswer => ({
        ...a,
        overture: [`o${i}`],
        city: [],
        choice,
        better: choice === 'neither' ? 'overture' : ''
      })
    );
    expect(parseAnswers(formatAnswers(alone))).toEqual(alone);
  });

  it('takes answers for two pieces of one outline', () => {
    const two = [roofLeft, { ...roofLeft, piece: '-122.410001,37.790001,31' }];
    expect(parseAnswers(formatAnswers(two))).toHaveLength(2);
  });

  it('refuses two answers for the same outlines', () => {
    expect(() => parseAnswers(formatAnswers([a, a]))).toThrow(/line 3: .* answered on line 2/);
  });
});

it('gives one key for the same outlines in any order, and one a source', () => {
  expect(answerKey(['o2', 'o1'], ['c1'])).toBe(answerKey(['o1', 'o2'], ['c1']));
  expect(answerKey(['x'], [])).not.toBe(answerKey([], ['x']));
  expect(answerKey(['x'], [], '1,2,3')).not.toBe(answerKey(['x'], []));
});

it('hashes the outlines as published, whatever their order', () => {
  expect(seenHash([o1, o2], [c1])).toBe(seenHash([o2, o1], [c1]));
  expect(seenHash([o1], [c1])).not.toBe(seenHash([c1], [o1]));
  expect(seenHash([moved(o1, 1e-6)], [c1])).not.toBe(seenHash([o1], [c1]));
  expect(seenHash([moved(o1, 1e-9)], [c1])).toBe(seenHash([o1], [c1]));
});

it('hashes the table', () => {
  expect(answersHash(formatAnswers([a]), '')).toMatch(/^[0-9a-f]{64}$/);
  expect(answersHash(formatAnswers([a]), '')).not.toBe(answersHash(formatAnswers([b]), ''));
});

it('reads the committed answers, which are as it writes them', () => {
  expect(existsSync(ANSWERS_TSV.live)).toBe(true);
  const tsv = readFileSync(ANSWERS_TSV.live, 'utf8');
  const answers = parseAnswers(tsv);
  expect(answers.length).toBeGreaterThan(3000);
  expect(formatAnswers(answers) === tsv).toBe(true);
});
