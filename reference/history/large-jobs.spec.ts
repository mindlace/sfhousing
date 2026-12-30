import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LARGE_JOBS_PATH, readLargeJobs } from './large-jobs';

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const reading = (o: object = {}) => ({
  list: 'largest',
  rank: 1,
  project: 'permit:1',
  permits: ['200001011111', '200001012222'],
  counted: '200001011111',
  oneWork: 'yes',
  countedRight: 'no',
  right: '200001012222',
  isChange: 'unsure',
  uses: 'no',
  usesRight: 'after: office',
  squareFeet: 'yes',
  squareFeetRight: null,
  done: 'yes',
  why: 'The permit states it.',
  documents: [],
  ...o
});

function read(...jobs: object[]) {
  const root = mkdtempSync(join(tmpdir(), 'large-jobs-'));
  roots.push(root);
  mkdirSync(dirname(join(root, LARGE_JOBS_PATH)), { recursive: true });
  writeFileSync(join(root, LARGE_JOBS_PATH), JSON.stringify({ jobs }));
  return readLargeJobs(root);
}

describe('readLargeJobs', () => {
  it('reads the jobs of both lists, a rank once in each', () => {
    const jobs = [reading(), reading({ list: 'costliest' })];
    expect(read(...jobs)).toEqual(jobs);
    expect(() => read(reading(), reading())).toThrow(/largest 1 is read twice/);
  });

  it('refuses a counted or a right permit that is not one permit of the job', () => {
    expect(() => read(reading({ counted: '200001013333' }))).toThrow(
      /counted: not a permit of the job/
    );
    // A permit that is right may be one the job lacks.
    expect(read(reading({ right: '200001013333' }))).toHaveLength(1);
  });

  it('refuses an answer that is not yes, no or unsure', () => {
    expect(() => read(reading({ uses: 'partly' }))).toThrow(/jobs.0.uses/);
  });
});
