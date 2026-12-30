import { describe, expect, it } from 'vitest';
import { closure } from '../lib/imports';
import { repoRoot } from '../test/fixture';
import { blindKnown, readBlind, type BlindReading } from './blind';
import { SIZES_ENTRIES } from './key';
import { ADDITION, BARE, BUILDING, madeCity } from './step-fixture';
import { spreads } from './sources-fixture';
import { sizesFrom } from './step';

const shown = sizesFrom(madeCity(), spreads);
const amount = (squareFeet: number) => ({
  squareFeet,
  low: 0.9 * squareFeet,
  high: 1.1 * squareFeet
});
const reading = (id: string, o: Partial<BlindReading>): BlindReading => ({
  ...{ id, sized: true, total: null, added: [], removed: [], moved: [] },
  ...{ documents: [], why: 'made', drawn: { of: 'job', quarter: 1 }, ...o }
});
const ofBuilding = (id: string, squareFeet: number) =>
  reading(id, { total: amount(squareFeet), drawn: { of: 'building', quarter: 1 } });
const office = (squareFeet: number) => [{ use: 'office' as const, ...amount(squareFeet) }];
const JOB = `permit:${ADDITION}`;
const resultOf = (read: BlindReading, sizes = shown) => blindKnown(read, sizes).result;

describe('a blind reading', () => {
  it('of a building is held to the low and high of its whole', () => {
    expect(blindKnown(ofBuilding(BUILDING, 10_500), shown)).toMatchObject({
      result: 'inside',
      parts: [{ name: 'whole', read: 10_500, made: { squareFeet: 10_000 } }]
    });
    expect(resultOf(ofBuilding(BUILDING, 90_000))).toBe('outside');
    expect(resultOf(ofBuilding(BARE, 900))).toBe('no-size');
  });

  it('of a job is held in each part that either side has, and is as good as its worst', () => {
    const moved = [{ from: 'parking' as const, to: 'office' as const, ...amount(300) }];
    expect(blindKnown(reading(JOB, { added: office(750) }), shown)).toMatchObject({
      result: 'inside',
      parts: [{ name: 'added', read: 750, made: { squareFeet: 700 } }]
    });
    expect(resultOf(reading(JOB, { added: office(750), moved }))).toBe('no-size');
    expect(resultOf(reading(JOB, { added: office(9_000), moved }))).toBe('outside');
    expect(resultOf(reading(JOB, {}))).toBe('outside');
  });

  it('of a job with no floor holds where none is made, and not where a size is lacking', () => {
    const sizes = sizesFrom(madeCity(), spreads);
    const [job] = sizes.jobs;
    job.added = {};
    job.notCounted = 'no-change';
    expect(resultOf(reading(JOB, {}), sizes)).toBe('inside');
    delete job.notCounted;
    job.none = 'no-source';
    expect(resultOf(reading(JOB, {}), sizes)).toBe('none-read');
  });

  it('that could not size it is held to nothing', () => {
    expect(resultOf(reading(JOB, { sized: false }))).toBe('not-read');
  });
});

it('is in no key: the sizes do not rest on it', () => {
  expect(closure(repoRoot, SIZES_ENTRIES)).not.toContain('reference/sizes/blind.ts');
});

it('holds 80 readings, ten from each quarter of the cost of buildings and of jobs', () => {
  const all = readBlind(repoRoot);
  const drawn = Map.groupBy(all, (r) => `${r.drawn.of} ${r.drawn.quarter}`);
  expect(all).toHaveLength(80);
  expect([...drawn.values()].map((of) => of.length)).toEqual(Array(8).fill(10));
  expect(all.filter((r) => r.sized)).toHaveLength(72);
});
