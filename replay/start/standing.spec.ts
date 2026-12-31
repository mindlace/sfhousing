import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { duringRun } from '../lib/during-run';
import { readStanding, standingRows, type Standing } from './standing';

const REPO = resolve(import.meta.dirname, '../..');
const row: Standing = {
  ...{ lot: '0001001', name: 'A hall', squareFeet: 300_000, stood: true },
  ...{ why: 'opened in 1980', source: 'https://example.org' }
};

describe('the large lots that stood on the day, by hand', () => {
  it('refuses an answer with no source, and takes one that is not known', () => {
    expect(() => standingRows([{ ...row, source: null }])).toThrow('an answer needs a source');
    const unknown = { ...row, stood: null, source: null };
    expect(standingRows([unknown])).toEqual([unknown]);
  });

  it('refuses a lot twice, and a field it does not know', () => {
    expect(() => standingRows([row, row])).toThrow('0001001 is there twice');
    expect(() => standingRows([{ ...row, year: 1980 }])).toThrow();
  });

  it('is not read as an engine runs', () => {
    expect(() => duringRun(() => readStanding(REPO))).toThrow('standing-2005.json');
  });
});
