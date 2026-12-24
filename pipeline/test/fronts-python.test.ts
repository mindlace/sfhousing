import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FRONT_TYPES } from '../fronts-config';
import type { RunResult } from '../lib/exec';
import type { House } from '../lib/fronts/houses';
import {
  FRONTS_MODEL_PROJECT,
  FRONTS_MODEL_VENV,
  frontsRun,
  guessFields,
  guessTypes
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

describe('guessTypes', () => {
  it('gives the model the houses and the types they teach, and reads its likelihoods', async () => {
    const { seen, run } = model([
      { types },
      { bid: 'b1', heldOut: false, p: sure('MB') },
      { bid: 'b2', heldOut: true, p: sure('GB') }
    ]);
    const got = await guessTypes([unread, read], work, { run });
    expect(seen.args.slice(0, 4)).toEqual(['python', '-m', 'fronts_model', 'types']);
    expect(seen.csv).toBe(
      HEADER +
        'b1,0001,10,20,,7.6,0.5,,,7,8,0.25,100,,,,,,,,,,,,,,\n' +
        'b2,0026T,10,20,1912,7.6,0.5,SRES,1,7,8,0.25,100,CR,,2,gable,angled,1,,upper,porch,' +
        'straight,,n,y,mid\n'
    );
    expect(got.types).toEqual(types);
    expect([...got.unread]).toEqual([['b1', Float64Array.from(sure('MB'))]]);
    expect([...got.heldOut]).toEqual([['b2', Float64Array.from(sure('GB'))]]);
  });

  it('refuses an answer in another order of types, or that lacks a house', async () => {
    const row = { bid: 'b1', heldOut: false, p: sure('MB') };
    await expect(
      guessTypes([unread], work, model([{ types: [...types].reverse() }, row]))
    ).rejects.toThrow('FRONT_TYPES');
    await expect(guessTypes([unread, read], work, model([{ types }, row]))).rejects.toThrow(
      '1 of 2 houses'
    );
  });

  it("throws with the model's own words when it fails", async () => {
    const run = async (): Promise<RunResult> => ({ code: 1, stdout: '', stderr: 'no such file' });
    await expect(guessTypes([unread], work, { run })).rejects.toThrow('no such file');
  });
});

describe('guessFields', () => {
  it('gives the model the type of every house, and reads its guesses', async () => {
    const guess = { bid: 'b1', floors: [['2', 0.7], ['3', 0.3]], tone: [['light', 1]] }; // prettier-ignore
    const { seen, run } = model([guess, { ...guess, bid: 'b2' }]);
    const got = await guessFields(
      [unread, read],
      new Map([
        ['b1', 'MB'],
        ['b2', 'CR']
      ]),
      work,
      { run }
    );
    expect(seen.args[3]).toBe('fields');
    const rows = seen.csv.trimEnd().split('\n');
    expect(rows.slice(1).map((r) => r.split(',').slice(13, 15))).toEqual([
      ['', 'MB'],
      ['CR', 'CR']
    ]);
    expect([...got.keys()]).toEqual(['b1', 'b2']);
    expect(got.get('b1')).toEqual({ floors: guess.floors, tone: guess.tone });
  });

  it('throws for a house with no type', async () => {
    await expect(guessFields([unread], new Map(), work, model([]))).rejects.toThrow(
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
