import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NO_START } from '../engines';
import { writeData } from '../lib/files';
import type { CityState, Thing, UnderWay } from '../lib/form';
import { building, historyOf } from '../test/make';
import { run, startProblems, startRows, underWayLines } from './start';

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
      floorUse: null,
      floor: null,
      yearBuilt: null,
      lotAreaSqft: null,
      heightLimitFt: null,
      zoning: null,
      lastSale: null
    }
  ],
  underWay: [],
  jobsUnderWay: [],
  office: NO_START.office,
  counts: NO_START.counts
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

describe('what became of the projects under way', () => {
  const planned = (id: string, homes: number | null): Thing =>
    building({ id, homes, kind: 'planning-case', events: { filed: '2004-01-01' } });
  const caseOnly = (id: string, homes: number | null, quiet: boolean): UnderWay => ({
    project: { id, things: [planned(id, homes)] },
    quiet,
    sizes: [],
    plan: null
  });
  const built = (id: string, homes: number) =>
    building({ id, homes, events: { authorised: '2006-01-01' } });

  it('is told by what the start knows of them, and counts buildings that name no lot', () => {
    const [placed, unplaced] = [
      { ...built('permit:a', 4), lots: ['0001001'] },
      built('permit:b', 7)
    ];
    const underWay: UnderWay[] = [
      caseOnly('case:quiet', 9, true),
      caseOnly('case:homes', 9, false),
      caseOnly('case:other', 9, false),
      caseOnly('case:zero', 0, false),
      caseOnly('case:none', null, false),
      {
        project: { id: 'p', things: [placed, unplaced] },
        quiet: false,
        sizes: [
          { building: 'permit:a', homes: { value: 4, from: 'recorded' }, floor: null },
          { building: 'permit:b', homes: { value: 7, from: 'recorded' }, floor: null }
        ],
        plan: null
      }
    ];
    const history = historyOf([], {
      projects: [
        { id: 'one', things: [planned('case:homes', 9), built('permit:c', 30)] },
        { id: 'two', things: [planned('case:zero', 0), built('permit:d', 50), built('e', 1)] },
        { id: 'three', things: [planned('case:quiet', 9), built('permit:f', 0)] }
      ]
    });
    expect(underWayLines({ ...state(1), underWay }, history)).toEqual([
      'projects with only a Planning case, and how many hold a building with homes in the history:',
      '  no event in five years: 0 of 1',
      '  homes on a case: 1 of 2, with 30 homes',
      '  0 homes on its cases: 1 of 1, with 51 homes',
      '  no count of homes: 0 of 1',
      'buildings under way that name no lot 1, with 7 homes'
    ]);
  });
});
