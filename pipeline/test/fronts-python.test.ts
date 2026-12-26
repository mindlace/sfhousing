import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FRONT_TYPES } from '../fronts-config';
import { which, type RunResult } from '../lib/exec';
import type { House } from '../lib/fronts/houses';
import {
  FRONTS_MODEL_PROJECT,
  FRONTS_MODEL_VENV,
  fitFields,
  fitTypes,
  frontsRun,
  guessFields,
  guessTypes,
  modelProblem
} from '../lib/fronts/python';

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'sfh-fronts-python-'));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

const unread: House = {
  bid: 'b1',
  lot: '0001001',
  block: '0001',
  year: null,
  useCode: null,
  units: null,
  widthM: 7.6,
  setbackM: 0.5,
  areaM2: 100,
  roofM: 7,
  topM: 8,
  streetRoofM: 7.5,
  pitchedShare: 0.25,
  x: 10,
  y: 20,
  reading: null
};
const read: House = {
  ...unread,
  bid: 'b2',
  lot: '0026T001A',
  block: '0026T',
  year: 1912,
  useCode: 'SRES',
  units: 1,
  reading: {
    lot: '0026T001A',
    cnn: '1',
    type: 'GB',
    floors: 2,
    roof: 'gable',
    bay: 'angled',
    bays: 1,
    doorSide: null,
    doorLevel: 'upper',
    entry: 'porch',
    stair: 'straight',
    garage: null,
    shop: false,
    overhang: true,
    tone: 'mid',
    note: 'Craftsman, "shingles"'
  }
};

/** Stands in for the model: keeps the CSV it was given and writes `answer`. */
function model(answer: object[]) {
  const seen = { args: [] as string[], csv: '' };
  const run = async (args: string[]): Promise<RunResult> => {
    seen.args = args;
    seen.csv = readFileSync(args[args.indexOf('--houses') + 1], 'utf8');
    writeFileSync(
      args[args.indexOf('--out') + 1],
      answer.map((row) => JSON.stringify(row) + '\n').join('')
    );
    return { code: 0, stdout: '', stderr: '' };
  };
  return { seen, run };
}

const HEADER =
  'bid,block,x,y,year,width,setback,use,units,roof,top,pitched,area,read,type,floors,roofEdge,' +
  'bay,bays,doorSide,doorLevel,entry,stair,garage,shop,overhang,tone\n';
const types = [...FRONT_TYPES, 'OT'];
const sure = (type: string): number[] => types.map((t) => (t === type ? 1 : 0));

const asked = (houses: House[]) => ({ houses, model: '/m.json', work });

describe('guessTypes', () => {
  it('gives the model the houses and the types they teach, and reads its likelihoods', async () => {
    const { seen, run } = model([
      { types },
      { bid: 'b1', p: sure('MB') },
      { bid: 'b2', p: sure('GB') }
    ]);
    const got = await guessTypes(asked([unread, read]), { run });
    expect(seen.args.slice(0, 6)).toEqual(
      ['python', '-m', 'fronts_model', 'types', '--model', '/m.json'] // prettier-ignore
    );
    expect(seen.csv).toBe(
      HEADER +
        'b1,0001,10,20,,7.6,0.5,,,7,8,0.25,100,,,,,,,,,,,,,,\n' +
        'b2,0026T,10,20,1912,7.6,0.5,SRES,1,7,8,0.25,100,CR,,2,gable,angled,1,,upper,porch,' +
        'straight,,n,y,mid\n'
    );
    expect([...got]).toEqual([
      ['b1', Float64Array.from(sure('MB'))],
      ['b2', Float64Array.from(sure('GB'))]
    ]);
  });

  it('refuses an answer in another order of types, or that lacks a house', async () => {
    const row = { bid: 'b1', p: sure('MB') };
    await expect(
      guessTypes(asked([unread]), model([{ types: [...types].reverse() }, row]))
    ).rejects.toThrow('FRONT_TYPES');
    await expect(guessTypes(asked([unread, read]), model([{ types }, row]))).rejects.toThrow(
      '1 of 2 houses'
    );
  });

  it("throws with the model's own words when it fails", async () => {
    const run = async (): Promise<RunResult> => ({ code: 1, stdout: '', stderr: 'no such file' });
    await expect(guessTypes(asked([unread]), { run })).rejects.toThrow('no such file');
  });
});

describe('fitTypes', () => {
  it('asks for a model, and reads the likelihoods of the read houses alone', async () => {
    const answer = [{ types }, { bid: 'b2', p: sure('GB') }];
    const { seen, run } = model(answer);
    const got = await fitTypes(asked([unread, read]), { run });
    expect(seen.args.slice(3, 6)).toEqual(['fit-types', '--model', '/m.json']);
    expect(seen.csv.trimEnd().split('\n')).toHaveLength(3);
    expect([...got.keys()]).toEqual(['b2']);
    await expect(fitTypes(asked([unread, read]), model([{ types }]))).rejects.toThrow(
      '0 of 1 houses'
    );
  });
});

describe('modelProblem', () => {
  it('is what the model says of its file, or nothing', async () => {
    const seen: string[][] = [];
    const says = (code: number, stderr: string) => async (args: string[]) => {
      seen.push(args);
      return { code, stdout: '', stderr };
    };
    expect(await modelProblem('/m.json', { run: says(0, '') })).toBeNull();
    expect(await modelProblem('/m.json', { run: says(1, 'other features\n') })).toBe(
      'other features'
    );
    expect(seen[0]).toEqual(['python', '-m', 'fronts_model', 'check', '--model', '/m.json']);
  });
});

describe('guessFields', () => {
  const typed = new Map([
    ['b1', 'MB'],
    ['b2', 'CR']
  ]);
  const typesIn = (csv: string) =>
    csv.trimEnd().split('\n').slice(1).map((r) => r.split(',').slice(13, 15)); // prettier-ignore

  it('gives the model the type of every house, and reads its guesses', async () => {
    const guess = { bid: 'b1', floors: [['2', 0.7], ['3', 0.3]], tone: [['light', 1]] }; // prettier-ignore
    const { seen, run } = model([guess, { ...guess, bid: 'b2' }]);
    const got = await guessFields(asked([unread, read]), typed, { run });
    expect(seen.args[3]).toBe('fields');
    expect(typesIn(seen.csv)).toEqual([
      ['', 'MB'],
      ['CR', 'CR']
    ]);
    expect([...got.keys()]).toEqual(['b1', 'b2']);
    expect(got.get('b1')).toEqual({ floors: guess.floors, tone: guess.tone });
  });

  it('is fitted to the same houses and types', async () => {
    const { seen, run } = model([]);
    await fitFields(asked([unread, read]), typed, { run });
    expect(seen.args.slice(3, 6)).toEqual(['fit-fields', '--model', '/m.json']);
    expect(typesIn(seen.csv)).toEqual([
      ['', 'MB'],
      ['CR', 'CR']
    ]);
  });

  it('throws for a house with no type', async () => {
    await expect(guessFields(asked([unread]), new Map(), model([]))).rejects.toThrow(
      'b1 has no type'
    );
  });
});

describe('frontsRun', () => {
  it('runs the frozen project on one thread, its venv under pipeline/.cache, no bytecode', async () => {
    const calls: unknown[][] = [];
    const run = async (...call: unknown[]): Promise<RunResult> => {
      calls.push(call);
      return { code: 0, stdout: '', stderr: '' };
    };
    await frontsRun(['python', '-c', 'pass'], { run });
    expect(FRONTS_MODEL_PROJECT).toMatch(/pipeline\/fronts-model$/);
    expect(FRONTS_MODEL_VENV).toMatch(/pipeline\/\.cache\/fronts-venv$/);
    expect(calls).toEqual([
      [
        'uv',
        ['run', '--project', FRONTS_MODEL_PROJECT, '--frozen', 'python', '-c', 'pass'],
        {
          env: {
            UV_PROJECT_ENVIRONMENT: FRONTS_MODEL_VENV,
            PYTHONDONTWRITEBYTECODE: '1',
            PYTHONPATH: FRONTS_MODEL_PROJECT,
            OMP_NUM_THREADS: '1'
          }
        }
      ]
    ]);
  });
});

const hasUv = !!(await which('uv'));
if (!hasUv) console.log('[tools] uv not found: skipping the guess model tests');

describe.skipIf(!hasUv)('the guess model [tools]', () => {
  // a fresh checkout builds the environment here, under the hook's timeout
  beforeAll(async () => {
    const r = await frontsRun(['python', '-c', 'import fronts_model.model']);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(0);
  });

  it('passes its pytest suite', async () => {
    const tests = join(FRONTS_MODEL_PROJECT, 'tests');
    const r = await frontsRun(['pytest', '-q', '-p', 'no:cacheprovider', tests]);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout).toMatch(/\d+ passed/);
  });
});
