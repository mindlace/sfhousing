import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDuck } from '../pipeline/lib/duck';
import { BOXES_ID } from '../pipeline/lib/lidar/artifact';
import { readLock, writeLock, type Lock } from '../pipeline/lib/lock';
import { answersNow } from '../pipeline/lib/outlines/gate';
import { OUTLINES_ID, outlinesFileOf } from '../pipeline/lib/outlines/artifact';
import { ROOF_FITS_ID } from '../pipeline/lib/roofs/artifact';
import { SOLIDS_FILES } from '../pipeline/lib/solids/artifact';
import { formatShapeFile, readShapeFiles, shapeFileName } from '../pipeline/lib/towers/shape';
import {
  compareRuns,
  main,
  prepare,
  run,
  storeName,
  type ProofOpts,
  type RunRecord
} from './kept-proof';

const ROOT = process.cwd();
const MINI = join(ROOT, 'pipeline/test/fixtures/mini');
const PIECES = SOLIDS_FILES.pieces;
const dir = mkdtempSync(join(tmpdir(), 'sfh-kept-proof-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const lines: string[] = [];
const say = (line: string) => void lines.push(line);

/** The mini as a live run finds the city: raw files by their hash, and answers that are those of now. */
function asLive(name: string, raw: string): string {
  const lock = readLock(join(MINI, name));
  for (const { files } of lock.sources)
    for (const f of files) cpSync(join(MINI, 'raw', f.name), join(raw, f.sha256));
  const outlines = lock.sources.find((s) => s.id === OUTLINES_ID);
  if (outlines)
    outlines.upstreamVersion = outlines.upstreamVersion.replace(
      / answers=\S+/,
      ` answers=${answersNow(false).slice(0, 12)}`
    );
  const path = join(dir, name);
  writeLock(path, lock);
  return path;
}

/** Files of models that replace a neighbour, their comparison from before a change. */
function shapes(to: string): string {
  mkdirSync(to);
  const [made] = readShapeFiles(join(MINI, 'towers')).values();
  const old = { ...made.comparison!.hashes, today: '0'.repeat(64) };
  const comparison = { ...made.comparison!, hashes: old };
  const box = (x: number, y: number, z: number) => ({
    solids: [
      { name: 'box', box: [-x, -y, 0, x, y, z] as [number, number, number, number, number, number] }
    ]
  });
  const files = [
    { ...made, replaces: [{ bid: 'b13', alsoOn: ['3512013'] }], comparison },
    {
      ...{ ...made, bid: 'b10', lots: ['3512010', '3512011'], shape: box(5, 10, 24), comparison },
      frame: { ...made.frame, origin: [50787.741, 25124.995] as [number, number] },
      replaces: [{ bid: 'city-0000007', alsoOn: ['3512007'] }]
    },
    {
      ...{ ...made, bid: 'b04', lots: ['0026T001A'], shape: box(2.5, 9, 20), comparison },
      frame: { ...made.frame, origin: [50723.515, 25124.997] as [number, number] },
      replaces: [{ bid: 'b03', alsoOn: ['8711023C'] }]
    }
  ];
  for (const file of files) writeFileSync(join(to, shapeFileName(file)), formatShapeFile(file));
  return to;
}

let o: ProofOpts;
let before: Lock;
beforeAll(async () => {
  const rawDir = join(dir, 'raw');
  mkdirSync(rawDir);
  o = {
    out: join(dir, 'proof'),
    lockPath: asLive('sources.lock.json', rawDir),
    lidarLockPath: asLive('lidar.lock.json', rawDir),
    rawDir,
    shapesDir: shapes(join(dir, 'towers')),
    keptDir: join(dir, 'kept'),
    changes: {
      cut: 'b01',
      join: ['besri', 'broad'],
      removed: 'bpier',
      gone: 'b14',
      added: 'b10',
      moved: 'b04',
      models: 2,
      replacing: 2
    },
    // the mini has no bridge with a model
    bridgeBuildings: [],
    say
  };
  before = readLock(o.lockPath);
  await prepare(o);
}, 120_000);

const runDir = (name: string) => join(o.out, 'runs', name);
const kept = (name: string): string[] =>
  (JSON.parse(readFileSync(join(runDir(name), 'run.json'), 'utf8')) as RunRecord).lines
    .filter((l) => / kept, /.test(l))
    .map((l) => l.replace(/, \d+ checked again$/, ''));

describe('prepare', () => {
  it('changes the outlines by one cut, one join and one removal', async () => {
    const changed = readLock(join(o.out, 'changed.lock.json'));
    const db = await openDuck();
    const areas = async (lock: Lock) =>
      new Map(
        (
          await db.all<{ bid: string; m2: number | null }>(
            `SELECT bid, ST_Area(ST_GeomFromWKB(geom)) AS m2
             FROM read_parquet('${outlinesFileOf(lock, o.rawDir, false)}')`
          )
        ).map((r) => [r.bid, r.m2])
      );
    const [was, now] = [await areas(before), await areas(changed)];
    db.close();
    expect(
      [...now]
        .filter(([bid, m2]) => m2 !== was.get(bid))
        .map(([bid]) => bid)
        .sort()
    ).toEqual(['b01', 'besri', 'bpier', 'broad']);
    expect(now.get('b01')!).toBeCloseTo(was.get('b01')! * 0.8, 0);
    expect(now.get('besri')!).toBeCloseTo(was.get('besri')! + was.get('broad')!, 6);
    expect([now.get('broad'), now.get('bpier')]).toEqual([null, null]);
    const version = (lock: Lock) => lock.sources.find((s) => s.id === OUTLINES_ID)!.upstreamVersion;
    expect(version(changed)).toBe(version(before));
  });

  it('has one model gone, one new and one with a corner moved, and leaves its inputs alone', () => {
    const [base, changed] = ['shapes', 'shapes-changed'].map((s) => readShapeFiles(join(o.out, s)));
    expect([...base.keys()].sort()).toEqual(['b04', 'b14']);
    expect([...changed.keys()].sort()).toEqual(['b04', 'b10']);
    expect(changed.get('b04')!.shape).not.toEqual(base.get('b04')!.shape);
    expect(readLock(o.lockPath)).toEqual(before);
    const [file] = readShapeFiles(o.shapesDir).values();
    expect(file.comparison!.hashes.today).toBe('0'.repeat(64));
    for (const id of ['b01', 'besri', 'broad', 'bpier', 'b14', 'b10', 'b04'])
      expect(lines.join('\n')).toContain(id);
  });
});

describe('the runs', () => {
  beforeAll(async () => {
    const own = join(dir, 'empty');
    expect(await run(o, 'boxes', 'base')).toBe(0);
    expect(await run(o, 'boxes', 'changed')).toBe(0);
    expect(await run(o, 'boxes', 'changed', { kept: own })).toBe(0);
    expect(await run(o, 'boxes', 'changed', { kept: own })).toBe(0);
    expect(await run(o, 'solids', 'base')).toBe(0);
    expect(await run(o, 'solids', 'changed')).toBe(0);
    expect(await run(o, 'solids', 'changed', { code: ROOT })).toBe(0);
  }, 300_000);

  it('make only what changed, and all of it with a folder or code of their own', () => {
    expect(kept('boxes-changed')).toEqual(['boxes: 9 kept, 2 made']);
    expect(kept('boxes-changed-empty-store')).toEqual(['boxes: 0 kept, 11 made']);
    // b04 with its corner moved, and b10; then b01 and besri
    expect(kept('solids-changed')).toContain('solids-models: 0 kept, 2 made');
    expect(kept('solids-changed').at(-1)).toMatch(/^solids: 9 kept, 2 made$/);
    // the four buildings that the models draw or replace are made first
    expect(kept('solids-changed-other-code')).toEqual([
      'solids: 0 kept, 4 made',
      'solids-models: 0 kept, 2 made',
      'solids: 4 kept, 7 made'
    ]);
  });

  it('are named by what the folder of their own held, and the second leaves the first', () => {
    expect(kept('boxes-changed-empty-store')).toEqual(['boxes: 0 kept, 11 made']);
    expect(kept('boxes-changed-filled-store')).toEqual(['boxes: 11 kept, 0 made']);
  });

  it('give the lock of the next step what it is held to', () => {
    const { sources } = readLock(join(o.out, 'changed.lock.json'));
    const ids = sources.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining([BOXES_ID, ROOF_FITS_ID]));
    expect(ids).not.toContain('building-fronts');
    expect(readLock(o.lockPath)).toEqual(before);
  });

  it('are equal, and compare exits 0', async () => {
    lines.splice(0);
    for (const [a, b] of [
      ['boxes-changed', 'boxes-changed-empty-store'],
      ['solids-changed', 'solids-changed-other-code']
    ])
      expect(await main(['compare', runDir(a), runDir(b)], say)).toBe(0);
    expect(lines.filter((l) => l.includes('the same bytes'))).toHaveLength(5);
  });

  it('are told apart from the runs before the change', async () => {
    expect(await main(['compare', runDir('solids-base'), runDir('solids-changed')], say)).toBe(1);
  });

  /** A run like solids-changed with its pieces changed by `select`. */
  async function altered(name: string, select: string): Promise<string> {
    const record = JSON.parse(
      readFileSync(join(runDir('solids-changed'), 'run.json'), 'utf8')
    ) as RunRecord;
    const file = join(dir, `${name}.parquet`);
    const db = await openDuck();
    await db.run(
      `COPY (${select.replace('PIECES', `read_parquet('${record.files[PIECES]}')`)})
       TO '${file}' (FORMAT parquet, COMPRESSION zstd)`
    );
    db.close();
    mkdirSync(runDir(name));
    const to = { ...record, files: { ...record.files, [PIECES]: file } };
    writeFileSync(join(runDir(name), 'run.json'), JSON.stringify(to));
    return runDir(name);
  }
  const ORDER = 'ORDER BY parcel_id NULLS LAST, bid, ordinal';

  it('with one row changed exit 1, and the building, the columns and both values are named', async () => {
    const other = await altered(
      'one-row',
      `SELECT * REPLACE (CASE WHEN bid = 'b02' THEN ground_m + 1 ELSE ground_m END AS ground_m,
         CASE WHEN bid = 'b02' THEN 'x'::BLOB ELSE vertices END AS vertices) FROM PIECES ${ORDER}`
    );
    lines.splice(0);
    expect(await main(['compare', runDir('solids-changed'), other], say)).toBe(1);
    const told = lines.filter((l) => l.includes('b02'));
    expect(told).toHaveLength(2);
    expect(told[0]).toMatch(/b02 3512002 0: ground_m: 20(\.0)? \| 21(\.0)?$/);
    expect(told[1]).toMatch(/b02 3512002 0: vertices: \w{32} \(\d+ B\) \| \w{32} \(1 B\)$/);
    expect(lines.join('\n')).toContain('1 row of 1 building differs');
  });

  it('with a row gone name its building', async () => {
    const other = await altered('gone', `SELECT * FROM PIECES WHERE bid <> 'b02' ${ORDER}`);
    lines.splice(0);
    expect(await main(['compare', runDir('solids-changed'), other], say)).toBe(1);
    expect(lines.join('\n')).toMatch(/b02 3512002 0: only in the first/);
  });

  it('take a column that one of them lacks only when it is named', async () => {
    const other = await altered('no-mesh', `SELECT * EXCLUDE (mesh) FROM PIECES ${ORDER}`);
    const files = await compareRuns(runDir('solids-changed'), other);
    expect(files.find((f) => f.name === PIECES)!.onlyIn).toEqual([['mesh'], []]);
    expect(await main(['compare', runDir('solids-changed'), other], say)).toBe(1);
    lines.splice(0);
    const args = ['compare', runDir('solids-changed'), other, '--without', 'mesh'];
    expect(await main(args, say)).toBe(0);
    expect(lines.join('\n')).toMatch(/every row the same, without mesh/);
  });

  it('with a column of another type exit 1 and name both types, also without mesh', async () => {
    const as = (type: string, rest = '') =>
      `SELECT * ${rest} REPLACE (round(ground_m)::${type} AS ground_m) FROM PIECES ${ORDER}`;
    const whole = await altered('whole', as('INTEGER'));
    const type = /ground_m is INTEGER in the first and DOUBLE in the second/;
    for (const [name, rest, args] of [
      ['double', '', []],
      ['double-no-mesh', 'EXCLUDE (mesh)', ['--without', 'mesh']]
    ] as const) {
      const other = await altered(name, as('DOUBLE', rest));
      lines.splice(0);
      expect(await main(['compare', whole, other, ...args], say)).toBe(1);
      expect(lines.join('\n')).toMatch(type);
    }
  });

  it('with a type whose values cannot be held to the other exit 1 too', async () => {
    const other = await altered(
      'words',
      `SELECT * REPLACE ('x' || ground_m AS ground_m) FROM PIECES ${ORDER}`
    );
    lines.splice(0);
    expect(await main(['compare', runDir('solids-changed'), other], say)).toBe(1);
    expect(lines.join('\n')).toMatch(/ground_m is \w+ in the first and VARCHAR in the second/);
  });

  it('with the columns in another order exit 1 and name the first, also without mesh', async () => {
    const other = await altered(
      'columns',
      `SELECT ground_m, * EXCLUDE (mesh, ground_m) FROM PIECES ${ORDER}`
    );
    lines.splice(0);
    const args = ['compare', runDir('solids-changed'), other, '--without', 'mesh'];
    expect(await main(args, say)).toBe(1);
    expect(lines.join('\n')).toMatch(/columns in another order, from \w+ \| ground_m on/);
  });

  it('with other files than each other are not compared, and the files are named', async () => {
    const less = await altered('less', `SELECT * FROM PIECES ${ORDER}`);
    const path = join(less, 'run.json');
    const record = JSON.parse(readFileSync(path, 'utf8')) as RunRecord;
    delete record.files[SOLIDS_FILES.fronts];
    writeFileSync(path, JSON.stringify(record));
    const named = `${SOLIDS_FILES.fronts} only in the`;
    await expect(main(['compare', runDir('solids-changed'), less], say)).rejects.toThrow(
      `${named} first`
    );
    await expect(main(['compare', less, runDir('solids-changed')], say)).rejects.toThrow(
      `${named} second`
    );
  });

  it('with the same rows in another order exit 1', async () => {
    const other = await altered('order', 'SELECT * FROM PIECES ORDER BY bid DESC, parcel_id');
    lines.splice(0);
    expect(await main(['compare', runDir('solids-changed'), other], say)).toBe(1);
    expect(lines.join('\n')).toContain('in another order');
  });
});

it('calls a folder filled for the step whose results it holds', () => {
  const store = join(dir, 'outline-store');
  expect(storeName(store, 'outlines')).toBe('empty-store');
  mkdirSync(join(store, 'outline-fit/ab'), { recursive: true });
  expect(storeName(store, 'outlines')).toBe('filled-store');
  expect(storeName(store, 'boxes')).toBe('empty-store');
});

it('refuses a call it does not know', async () => {
  // only outlines reads the answers
  const other = ['--out', 'x', '--answers', 'y'];
  expect(await main(['run', 'boxes', 'base', ...other], say)).toBe(2);
  expect(await main(['run', 'roofs', 'base', '--out', 'x'], say)).toBe(2);
  expect(await main(['compare', 'x'], say)).toBe(2);
  expect(await main(['prepare'], say)).toBe(2);
});
