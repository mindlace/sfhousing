import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Duck } from '../lib/duck';
import { FRONTS_ID } from '../lib/fronts/artifact';
import { keptCodeHash } from '../lib/kept-code';
import { BOXES_ID } from '../lib/lidar/artifact';
import { rawPath, readLock, writeLock, type LockFile } from '../lib/lock';
import { ROOF_FITS_ID } from '../lib/roofs/artifact';
import { SOLIDS_FILES, SOLIDS_ID } from '../lib/solids/artifact';
import { TODAY_WORK_CODE } from '../lib/solids/today';
import { comparisonHashes } from '../lib/towers/comparison';
import { MODEL_WORK_CODE, modelTools } from '../lib/towers/made';
import { formatShapeFile, readShapeFiles, shapeFileName } from '../lib/towers/shape';
import { siteOf, todayPieces } from '../lib/towers/site';
import {
  loadSolidsDb,
  solidsCommand,
  solidsWorkCode,
  type SolidsCommandOpts
} from '../steps/solids';
import { solidsReusing } from '../steps/solids-reuse';
import { MINI } from './helpers';

vi.mock('../lib/towers/made', async (original) => {
  const made = await original<typeof import('../lib/towers/made')>();
  return { ...made, modelTools: vi.fn(made.modelTools) };
});

const ROOT = process.cwd();
/** The mini's buildings. */
const N = 13;
const dirs: string[] = [];
const lines: string[] = [];
const say = (line: string) => void lines.push(line);
beforeEach(() => void lines.splice(0));
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A copy of the mini without its solids, nor what else is named, with folders of its own. */
function copyOf(...without: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-solids-reuse-'));
  dirs.push(dir);
  const lockPath = join(dir, 'sources.lock.json');
  cpSync(join(MINI, 'sources.lock.json'), lockPath);
  cpSync(join(MINI, 'raw'), join(dir, 'raw'), { recursive: true });
  drop(lockPath, SOLIDS_ID, ...without);
  return {
    lockPath,
    rawDir: join(dir, 'raw'),
    byName: true,
    repoRoot: ROOT,
    fixture: true,
    keptDir: join(dir, 'kept'),
    indexDir: join(dir, 'index'),
    shapesDir: join(MINI, 'towers'),
    out: say,
    err: say
  };
}
const drop = (lockPath: string, ...ids: string[]) =>
  writeLock(lockPath, {
    sources: readLock(lockPath).sources.filter((s) => !ids.includes(s.id))
  });
const filesOf = (o: { lockPath: string }): LockFile[] =>
  readLock(o.lockPath).sources.find((s) => s.id === SOLIDS_ID)!.files;
/** What each step kept and made, and what the index did, less the checks. */
const work = () =>
  lines
    .splice(0)
    .filter((l) => /^solids(-models)?: /.test(l))
    .map((l) => l.replace(/, \d+ checked again$/, '').replace(/reused \w+$/, 'reused'));
const line = (step: string, kept: number, made: number) => `${step}: ${kept} kept, ${made} made`;
/** A run with every plain shape kept, the one model kept or made. */
const plainKept = (model: 'kept' | 'made') => [
  line('solids', 1, 0),
  model === 'kept' ? line('solids-models', 1, 0) : line('solids-models', 0, 1),
  line('solids', N, 0)
];

describe('a lock that another command changes during a run', () => {
  /** The files of a run of its own, the lock changed by `change` at the first line `at` fits. */
  async function filesWith(o: ReturnType<typeof copyOf>, at: RegExp, change: () => void) {
    let done = false;
    const out = (l: string) => {
      say(l);
      if (done || !at.test(l)) return;
      done = true;
      change();
    };
    expect(await solidsCommand({ ...o, out })).toBe(0);
    expect(done).toBe(true);
    return filesOf(o);
  }

  it('leaves the roof fits those of the start', async () => {
    const still = copyOf();
    expect(await solidsCommand(still)).toBe(0);
    const o = copyOf();
    const changed = await filesWith(o, /^solids-models: /, () => drop(o.lockPath, ROOF_FITS_ID));
    expect(changed).toEqual(filesOf(still));
  });

  it('leaves a run with no roof fits without any, and its tables those of the start', async () => {
    const still = copyOf(ROOF_FITS_ID);
    expect(await solidsCommand(still)).toBe(0);
    const o = copyOf(ROOF_FITS_ID);
    const { sources } = readLock(join(MINI, 'sources.lock.json'));
    // said before the tables are loaded: fits come, and the boxes go
    const changed = await filesWith(o, /^no building-roof-fits/, () =>
      writeLock(o.lockPath, { sources: sources.filter((s) => s.id !== BOXES_ID) })
    );
    expect(changed).toEqual(filesOf(still));
  });
});

describe('a model that failed', () => {
  let db: Duck;
  beforeAll(async () => {
    db = await loadSolidsDb(copyOf());
  });
  afterAll(() => db?.close());

  it('is not indexed with its run, which says why, and the next run makes it', async () => {
    // no roof fits either: the plain shape's are cut too
    const o = copyOf(FRONTS_ID, ROOF_FITS_ID);
    const shapesDir = join(o.rawDir, '..', 'towers');
    const b14 = [...readShapeFiles(join(MINI, 'towers')).values()][0];
    const site = await siteOf(db, 'b10');
    const file = {
      ...b14,
      bid: 'b10',
      // on two lots, so that it is cut
      lots: ['3512010', '3512011'],
      frame: { ...b14.frame, origin: site.origin },
      shape: { solids: [{ name: 'box', box: [-5, -10, 0, 5, 10, 24] }] }
    } as typeof b14;
    const hashes = comparisonHashes(o, file, site, await todayPieces(db, o, ['b10']));
    file.comparison = { ...b14.comparison!, hashes };
    mkdirSync(shapesDir);
    writeFileSync(join(shapesDir, shapeFileName(file)), formatShapeFile(file));

    const cutter = () => {
      throw new Error('the cut has no inside');
    };
    expect(await solidsReusing({ ...o, shapesDir, cutter })).toBe(0);
    const name = shapeFileName(file);
    expect(lines).toContain(`${name}: not drawn: failed: the cut has no inside`);
    expect(lines).toContain(
      `solids: not indexed: 1 model failed, and the next run makes it again: ${name}`
    );
    work();
    expect(await solidsReusing({ ...o, shapesDir })).toBe(0);
    expect(lines).toContain('solids.buildings.modelled 1');
    expect(work()).toContain(line('solids-models', 0, 1));
    // and that one is a run to reuse
    expect(await solidsReusing({ ...o, shapesDir })).toBe(0);
    expect(work()).toEqual(['solids: reused']);
  });
});

describe('what makes everything again', () => {
  it('--force does, past the index and past what is kept', async () => {
    const o = copyOf();
    expect(await solidsReusing(o)).toBe(0);
    const first = filesOf(o);
    work();
    expect(await solidsReusing(o)).toBe(0);
    expect(work()).toEqual(['solids: reused']);
    expect(await solidsReusing({ ...o, force: true })).toBe(0);
    expect(work()).toEqual([
      line('solids', 0, 1),
      line('solids-models', 0, 1),
      line('solids', 0, N)
    ]);
    expect(filesOf(o)).toEqual(first);
  });

  it('the code of a work makes its own results again, and not the other’s', async () => {
    const o: SolidsCommandOpts = copyOf();
    const run = async (today: string, models: string) => {
      expect(await solidsCommand({ ...o, code: { today, models } })).toBe(0);
      return work();
    };
    await run('a', 'b');
    expect(await run('a', 'b')).toEqual(plainKept('kept'));
    expect(await run('a', 'c')).toEqual(plainKept('made'));
    expect(await run('d', 'c')).toEqual([
      line('solids', 0, 1),
      line('solids-models', 1, 0),
      line('solids', 1, N - 1)
    ]);
  });

  it('a run with no code given takes each work’s own', async () => {
    const code = {
      today: keptCodeHash(ROOT, TODAY_WORK_CODE),
      models: keptCodeHash(ROOT, MODEL_WORK_CODE)
    };
    expect(code.today).not.toBe(code.models);
    expect(solidsWorkCode(ROOT)).toEqual(code);
    const o = copyOf();
    expect(await solidsCommand({ ...o, code })).toBe(0);
    work();
    expect(await solidsCommand(o)).toBe(0);
    expect(work()).toEqual(plainKept('kept'));
  });

  it('another projection makes the models again, and no plain shape', async () => {
    const o = copyOf();
    expect(await solidsCommand(o)).toBe(0);
    work();
    const real = await modelTools();
    vi.mocked(modelTools).mockResolvedValueOnce({ ...real, projects: `${real.projects}x` });
    expect(await solidsCommand(o)).toBe(0);
    expect(work()).toEqual(plainKept('made'));
  });
});

it('gives the houses the same fronts from what is kept', async () => {
  const o = copyOf();
  expect(await solidsCommand(o)).toBe(0);
  const count = lines.find((l) => /^solids\.fronts \d/.test(l));
  expect(count).toBe('solids.fronts 7');
  work();
  rmSync(join(o.rawDir, 'building-solids'), { recursive: true });
  expect(await solidsCommand(o)).toBe(0);
  expect(lines).toContain(count);
  expect(work()).toEqual(plainKept('kept'));
  const committed = readLock(join(MINI, 'sources.lock.json')).sources.find(
    (s) => s.id === SOLIDS_ID
  )!;
  for (const name of [SOLIDS_FILES.buildings, SOLIDS_FILES.pieces, SOLIDS_FILES.fronts]) {
    const bytes = (files: LockFile[], rawDir: string) =>
      readFileSync(
        rawPath(
          rawDir,
          files.find((f) => f.name === name)!,
          true
        )
      );
    expect(
      bytes(filesOf(o), o.rawDir).equals(bytes(committed.files, join(MINI, 'raw'))),
      name
    ).toBe(true);
  }
});
