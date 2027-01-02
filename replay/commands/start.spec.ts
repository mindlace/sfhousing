import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NO_START } from '../engines';
import { writeData } from '../lib/files';
import { noOffice, type CityState, type Thing, type UnderWay } from '../lib/form';
import { readStart } from '../start/state';
import { building, historyOf } from '../test/make';
import {
  floorLines,
  officeLines,
  rangeLine,
  run,
  startInputs,
  startProblems,
  startRows,
  underWayLines
} from './start';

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

  it('writes all of the state, and reads it back', () => {
    const whole: CityState = {
      ...state(1),
      jobsUnderWay: [
        {
          job: {
            ...{ id: 'permit:1', project: null, lots: ['0001001'], events: [], uses: ['office'] },
            ...{ adds: true, changes: false, moved: [] },
            added: { office: { squareFeet: 900, low: 800, high: 1000 } }
          },
          floor: 'recorded'
        }
      ],
      office: { ...noOffice('2005-01-01'), largeSqft: 385_861 }
    };
    writeData(join(root, 'replay/data/start'), startRows(whole), {});
    expect(readStart(root, 2005)).toEqual(whole);
  });

  it('is made from the later roll and what stood by hand', () => {
    const { lots, standing } = startInputs(resolve(import.meta.dirname, '../..'), state(1));
    expect(lots.map(({ path }) => path)).toContain('replay/data/lots/roll-2015.ndjson.br');
    expect(standing.map(({ path }) => path)).toEqual(['replay/hand/standing-2005.json']);
  });

  it('is made from the floor, the office files and its own code too', () => {
    const { floor, office, code } = startInputs(resolve(import.meta.dirname, '../..'), state(1));
    expect(floor).toMatch(/^[0-9a-f]{16}$/);
    expect(office.map(({ path }) => path).sort()).toEqual([
      'reference/hand/office-allocations.json',
      'reference/hand/offices-lost.json',
      'replay/hand/office-approvals-2005.json',
      'replay/hand/office-finished.json'
    ]);
    const paths = code.map(({ path }) => path);
    expect(paths).toEqual(
      expect.arrayContaining(['replay/start/state.ts', 'replay/record/office.ts'])
    );
    expect(paths.filter((path) => !path.startsWith('replay/'))).toEqual([]);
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

it('says how much floor is given and how much is held back', () => {
  const { floor } = NO_START.counts;
  const lines = floorLines({ ...floor, recorded: 3, heldBack: 4, none: 5, jobsHeldBack: 6 });
  expect(lines.slice(0, 1)).toEqual([
    'buildings under way with their floor 3, known only later and held back 4, not known 5'
  ]);
  expect(floorLines({ ...floor, lotsByShape: 7, lotsEstimated: 8 }).at(-1)).toBe(
    'lots with the floor of a shape 7, with an estimate 8'
  );
  expect(lines[2]).toBe('jobs under way with a size 0, known only later and held back 6');
});

it('says how much of the floor that is carried back its range holds, and what it would be', () => {
  const off = (ratio: number, weight: number) => ({ ratio, weight });
  const of = { shape: [off(1, 6)], demolition: [off(1, 1), off(9, 1)], estimate: [off(0.1, 2)] };
  expect(rangeLine(of)).toBe(
    'floor carried back is 0.6208 to 1.798 of what is known for 70.0% of it (shapes 100.0%, ' +
      'demolitions 50.0%, estimates 0.0%); its 10th and 90th centiles are now 0.1 and 1'
  );
});

it('says what the office balance is', () => {
  const approved = [{ id: 'office:1', netSqft: 60_000, part: 'large' as const, project: null }];
  const office = { ...noOffice('2005-01-01'), smallSqft: 3, largeSqft: 4, lostSqft: 5, approved };
  expect(officeLines(office)).toEqual([
    'office balance small 3, large 4, lost and not yet back 5',
    'office approvals held and not built 1, of 60000 square feet'
  ]);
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
