import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeData } from '../lib/files';
import type { CityState } from '../lib/form';
import { run, startProblems, startRows } from './start';

const state = (homes: number): CityState => ({
  day: '2005-01-01',
  rollYear: 2007,
  lots: [
    {
      lot: '0001001',
      centre: null,
      outline: true,
      onRoll: true,
      use: null,
      homes: { value: homes, from: 'undone' },
      stories: null,
      floorAreaSqft: null,
      yearBuilt: null,
      lotAreaSqft: null,
      heightLimitFt: null,
      zoning: null
    }
  ],
  underWay: [],
  counts: {
    buildingsUnderWay: 0,
    notIssued: 0,
    carriedBack: 0,
    carriedBackHomes: 0,
    fromPlanning: 0,
    noSize: 0,
    quiet: 0,
    lotsNotOnRoll: 0
  }
});

const differs = ['replay/data/start: differs from its inputs; run npx tsx replay/cli.ts start'];

describe("the start state's check", () => {
  let root: string;
  const build = () => ({ state: state(1), inputs: { lots: 'a' } });
  const written = (homes: number, inputs: unknown = { lots: 'a' }) =>
    writeData(join(root, 'replay/data/start'), startRows(state(homes)), inputs);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'replay-start-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('finds nothing wrong with the files its inputs give', () => {
    written(1);
    expect(startProblems(root, build)).toEqual([]);
  });

  it('says when a row or an input has changed', () => {
    written(2);
    expect(startProblems(root, build)).toEqual(differs);
    written(1, { lots: 'b' });
    expect(startProblems(root, build)).toEqual(differs);
    written(1);
    writeFileSync(join(root, 'replay/data/start/lots.ndjson.br'), 'not brotli');
    expect(startProblems(root, build)).toEqual(differs);
  });

  it('says when nothing is written', () => {
    expect(startProblems(root, build)).toEqual([
      'replay/data/start: nothing written; run npx tsx replay/cli.ts start'
    ]);
  });

  it('refuses a year the record cannot start', async () => {
    const said: string[] = [];
    const io = { out: () => {}, err: (line: string) => said.push(line) };
    for (const args of [['--year', '2004'], ['--year', '2026'], ['--year'], ['2007']]) {
      expect(await run(args, io)).toBe(2);
    }
    expect(said[0]).toBe('usage: npx tsx replay/cli.ts start [--year 2005..2025]');
  });
});
