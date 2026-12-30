// The assayer's Node worker on the mini fixture: the process and its frames, then each ask.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GRID_SIZE } from '../../src/lib/data/mesh-grid';
import { ringArea } from '../../src/lib/solids/rings';
import { startWorker, workerArgs, type Worker } from '../../scripts/assay-load';
import { answer, type Ask, type Checked, type WorkerOptions } from '../assayer/asks';
import { readShape, shapesIn } from '../assayer/buildings';
import { checkShape } from '../assayer/check';
import type { Measured } from '../assayer/score-file';
import type { ReviewHeld } from '../assayer/review';
import { readFrames, writeFrame } from '../assayer/worker';
import { openDuck, type Duck } from '../lib/duck';
import { entryHash } from '../lib/lidar/artifact';
import { pointsHash } from '../lib/towers/scores';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  toFrame,
  type Point2,
  type ShapeFile
} from '../lib/towers/shape';
import { siteOf, surveyLock, type TowerSite } from '../lib/towers/site';
import { volume } from '../lib/towers/surface';
import { LIDAR_ID } from '../sources/lidar';
import { openCity, smallFits } from '../steps/towers-building';
import { MINI } from './helpers';

/** Thrown in place of joining a shape, when set. */
const broken = vi.hoisted(() => ({ by: undefined as Error | undefined }));
vi.mock('../lib/towers/join', async (original) => {
  const join = await original<typeof import('../lib/towers/join')>();
  return {
    ...join,
    shapeMesh: async (file: ShapeFile) => {
      if (broken.by) throw broken.by;
      return join.shapeMesh(file);
    }
  };
});

const folders: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-shapes-'));
  folders.push(dir);
  return dir;
};

const NAME = '3512014_b14.json';
const options: WorkerOptions = {
  lockPath: join(MINI, 'sources.lock.json'),
  rawDir: join(MINI, 'raw'),
  byName: true,
  cityDir: join(folder(), 'city'),
  repoRoot: process.cwd()
};
const workers: Worker[] = [];
/** Processes that a test's failure would leave. */
const left: number[] = [];
/** A worker on the mini fixture; `setup` is a module's text it runs first. */
function start(setup?: string, more: Partial<WorkerOptions> = {}): Worker {
  const nodeArgs = setup ? ['--import', `data:text/javascript,${encodeURIComponent(setup)}`] : [];
  const worker = startWorker({ ...options, ...more }, { nodeArgs });
  workers.push(worker);
  return worker;
}
/** Text of a module that has `body` run in each `find`, as it reads the shape files' names. */
const inFind = (body: string): string => `
  import fs from 'node:fs';
  import { syncBuiltinESMExports } from 'node:module';
  const { readdirSync } = fs;
  fs.readdirSync = (...args) => {
    if (String(args[0]).includes('sfh-shapes-')) { ${body} }
    return readdirSync(...args);
  };
  syncBuiltinESMExports();`;

let db: Duck;
let site: TowerSite;
beforeAll(async () => {
  db = await openCity({ ...options, fixture: true }, options.cityDir);
  site = await siteOf(db, 'b14');
});
afterAll(() => {
  db.close();
  for (const { child } of workers) child.kill('SIGKILL');
  for (const pid of left) process.kill(pid, 'SIGKILL');
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const lives = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** b14's file: a box at its middle, turned a little against the grid. */
const boxFile = (over: Partial<ShapeFile> = {}): ShapeFile => ({
  format: 'sfh-shape/2',
  bid: 'b14',
  lots: ['3512014'],
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: site.origin, angle: 12.3 },
  pastFootprintM: 0,
  shape: { solids: [{ name: 'box', box: [-3, -3, 0, 3, 3, 20] }] },
  ...over
});
const checkOf = (towersDir: string, file: ShapeFile): Ask => ({
  kind: 'check',
  towersDir,
  name: NAME,
  text: formatShapeFile(file)
});
const cornersIn = (data: Buffer): number[] =>
  Array.from({ length: data.length / 8 }, (_, i) => data.readDoubleLE(8 * i));

describe('frames', () => {
  it('come back whole however the bytes are parted, and one cut off is an error', async () => {
    const stream = new PassThrough();
    await writeFrame(stream, { id: 1, word: 'Märkte' }, Buffer.from([1, 2, 3]));
    await writeFrame(stream, { id: 2 });
    stream.end();
    const bytes = Buffer.concat(await stream.toArray());
    const read = async (parts: Buffer[]) => {
      const frames: unknown[] = [];
      for await (const { message, data } of readFrames(parts)) frames.push([message, [...data]]);
      return frames;
    };
    const both = [
      [{ id: 1, word: 'Märkte' }, [1, 2, 3]],
      [{ id: 2 }, []]
    ];
    expect(await read([bytes])).toEqual(both);
    expect(await read([...bytes].map((byte) => Buffer.from([byte])))).toEqual(both);
    await expect(read([bytes.subarray(0, -1)])).rejects.toThrow(/in the middle of a frame/);
  });
});

describe('the process', () => {
  it('answers in order, on one process', async () => {
    // `find` and `check` each read the names once, and say which process does
    const worker = start(inFind(`console.log('read by', process.pid);`));
    const towersDir = folder();
    writeFileSync(join(towersDir, NAME), formatShapeFile(boxFile()));
    const replies = await Promise.all([
      worker.ask({ kind: 'find', towersDir, building: '3512014' }),
      worker.ask({ kind: 'site', bid: 'b14', replaces: [] }),
      worker.ask(checkOf(towersDir, boxFile()))
    ]);
    expect(replies.map((r) => r.id)).toEqual([1, 2, 3]);
    const [found, place, checked] = replies.map((r) => r.answer);
    expect(found).toEqual({ bid: 'b14', lots: ['3512014'], topM: 60, name: NAME });
    expect(place).toEqual(JSON.parse(JSON.stringify(site)));
    expect(checked).toMatchObject({ ok: true, triangles: 12, joined: 12, frame: boxFile().frame });
    expect((checked as Checked).lines.at(-1)).toBe('check: ok');
    expect(replies[2].data).toHaveLength((12 + 12) * 9 * 8);
    for (const { rssBytes } of replies) expect(rssBytes).toBeGreaterThan(50e6);
    expect(worker.child.exitCode).toBeNull();
    expect(await worker.end()).toBe(0);
    const readers = [...worker.said().matchAll(/read by (\d+)/g)].map(([, pid]) => Number(pid));
    expect(readers).toEqual([worker.child.pid, worker.child.pid]);
  });

  it('runs when it is started through a link', () => {
    const linked = join(folder(), 'code');
    symlinkSync(process.cwd(), linked);
    const script = join(linked, 'pipeline/assayer/worker.ts');
    const { status, stderr } = spawnSync(process.execPath, ['--import', 'tsx', script], {
      encoding: 'utf8'
    });
    expect(stderr).toMatch(/usage: worker\.ts/);
    expect(status).toBe(1);
  });

  it('refuses in words and goes on', async () => {
    const worker = start();
    const find = (building: string) => worker.ask({ kind: 'find', towersDir: folder(), building });
    const lost = await find('nowhere');
    expect(lost.refused).toEqual({ message: 'no building or lot nowhere', code: 2 });
    expect(lost.rssBytes).toBeGreaterThan(0);
    // an error nobody foresaw is a refusal too
    const { refused } = await worker.ask({ kind: 'site', bid: 'b14', replaces: ['gone'] });
    expect(refused).toMatchObject({ code: 1, message: expect.stringMatching(/replaces gone/) });
    expect((await find('b14')).answer).toMatchObject({ bid: 'b14', name: null });
  });

  it('keeps standard output for frames', async () => {
    const worker = start(
      inFind(`console.log('said in an ask'); process.stdout.write('and written\\n');`)
    );
    const { answer } = await worker.ask({ kind: 'find', towersDir: folder(), building: 'b14' });
    expect(answer).toMatchObject({ bid: 'b14' });
    expect(await worker.end()).toBe(0);
    expect(worker.said()).toMatch(/said in an ask\nand written/);
  });

  it('ends when its input ends', async () => {
    expect(await start().end()).toBe(0);
  });

  it('ends in the middle of an ask when its server is killed', async () => {
    // the worker says when its loop begins, and holds the server's standard error until it ends
    const setup = inFind(`fs.writeSync(2, 'loops ' + process.pid + '\\n'); for (;;);`);
    const nodeArgs = ['--import', `data:text/javascript,${encodeURIComponent(setup)}`];
    const asked = new PassThrough();
    await writeFrame(asked, {
      id: 1,
      ask: { kind: 'find', towersDir: folder(), building: 'b14' }
    });
    const server = spawn(
      process.execPath,
      [
        '-e',
        `const [frame, ...args] = process.argv.slice(1);
        const { spawn } = require('node:child_process');
        const stdio = ['pipe', 'ignore', 'inherit'];
        spawn(process.execPath, args, { stdio }).stdin.write(Buffer.from(frame, 'base64'));`,
        '--',
        (asked.read() as Buffer).toString('base64'),
        ...workerArgs(options, nodeArgs)
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );
    const ended = new Promise((done) => server.stderr.on('close', done));
    const looping = await new Promise<number>((done) => {
      let said = '';
      server.stderr.setEncoding('utf8').on('data', (text: string) => {
        const pid = /loops (\d+)\n/.exec((said += text))?.[1];
        if (pid) done(Number(pid));
      });
    });
    left.push(looping);
    const worksOn = looping !== server.pid && lives(looping);
    server.kill('SIGKILL');
    await ended;
    // its files close a moment before it is gone
    while (lives(looping)) await new Promise(setImmediate);
    left.pop();
    expect(worksOn).toBe(true);
  });

  it('ends in the middle of an ask when its server was gone before it began', async () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    const worker = start(inFind(`for (;;);`), { startedBy: gone });
    worker.ask({ kind: 'find', towersDir: folder(), building: 'b14' }).catch(() => {});
    await worker.exited;
    expect(worker.child.signalCode).toBe('SIGKILL');
  });

  it('answers after a trap of the mesh library, then ends with 70', async () => {
    const worker = start(
      inFind(`throw new WebAssembly.RuntimeError('memory access out of bounds');`)
    );
    const { refused } = await worker.ask({ kind: 'find', towersDir: folder(), building: 'b14' });
    expect(refused).toEqual({
      message: 'the mesh library stopped: memory access out of bounds',
      code: 1
    });
    expect(await worker.exited).toBe(70);
  });
});

describe('check', () => {
  const check = async (towersDir: string, file: ShapeFile) => {
    const { answer: checked, data } = await answer(options, db, checkOf(towersDir, file));
    return { ...(checked as Checked), data: data! };
  };

  it('gives the finished pieces, not the shape', async () => {
    const { ok, triangles, joined, frame, replaces, data } = await check(folder(), boxFile());
    expect({ ok, frame, replaces }).toEqual({ ok: true, frame: boxFile().frame, replaces: [] });
    expect(data.length).toBe((triangles + joined) * 9 * 8);
    const numbers = cornersIn(data).slice(0, triangles * 9);
    const corners = Array.from({ length: numbers.length / 3 }, (_, i) =>
      numbers.slice(3 * i, 3 * i + 3)
    );
    expect(corners.length).toBeGreaterThanOrEqual(36);
    const turn = (12.3 * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const places = corners.map(
      ([x, y]) =>
        `(${site.origin[0] + x * cos - y * sin}::DOUBLE, ${site.origin[1] + x * sin + y * cos}::DOUBLE)`
    );
    const plain = await openDuck();
    const metres = await plain.all<{ x: number; y: number }>(`
      SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (
        SELECT ST_Transform(ST_Point(a, b), 'EPSG:7131', 'EPSG:3857', always_xy := true) AS p
        FROM (VALUES ${places.join()}) t(a, b))`);
    plain.close();
    const halfWorld = 20037508.342789244;
    const steps = metres.flatMap(({ x, y }) =>
      [halfWorld + x, halfWorld - y].map((m) => (m / (2 * halfWorld)) * GRID_SIZE)
    );
    const off = (v: number) => Math.abs(v - Math.round(v));
    expect(Math.max(...steps.map(off))).toBeLessThan(0.001);
    expect(Math.max(...corners.map(([, , z]) => off(z * 10)))).toBeLessThan(1e-9);
    // rounded, not moved: the box is still where it was
    for (const [x, y, z] of corners) {
      expect(Math.abs(Math.abs(x) - 3)).toBeLessThan(0.2);
      expect(Math.abs(Math.abs(y) - 3)).toBeLessThan(0.2);
      expect([0, 20]).toContain(z);
    }
  });

  it('gives the shape whole after its pieces, with no corner where two lots meet', async () => {
    const { origin } = await siteOf(db, 'b10');
    // the lots meet along x 0
    const file = boxFile({
      bid: 'b10',
      lots: ['3512010', '3512011'],
      frame: { crs: 'EPSG:7131', origin, angle: 0 },
      shape: { solids: [{ name: 'box', box: [-5, -10, 0, 5, 10, 24] }] }
    });
    const ask = { ...checkOf(folder(), file), name: '3512010_b10.json' } as Ask;
    const { answer: checked, data } = await answer(options, db, ask);
    const { ok, triangles, joined } = checked as Checked;
    expect({ ok, joined }).toEqual({ ok: true, joined: 12 });
    expect(triangles).toBeGreaterThan(12);
    const numbers = cornersIn(data!);
    expect(numbers).toHaveLength((triangles + joined) * 9);
    const isX = (_: number, i: number) => i % 3 === 0;
    const [ofPieces, ofWhole] = [numbers.slice(0, triangles * 9), numbers.slice(triangles * 9)];
    expect(ofPieces.filter(isX).some((x) => Math.abs(x) < 0.2)).toBe(true);
    expect(new Set(ofWhole.filter(isX))).toEqual(new Set([-5, 5]));
  });

  it('gives no pieces of a shape a fault stopped', async () => {
    const solids: ShapeFile['shape']['solids'] = [
      { name: 'box', box: [-3, -3, 0, 3, 3, 20] },
      { name: 'wing', box: [0, 0, 0, 1, 40, 5] }
    ];
    const checked = await check(folder(), boxFile({ shape: { solids } }));
    expect(checked).toMatchObject({ ok: false, triangles: 0, joined: 0, frame: boxFile().frame });
    expect(checked.lines.at(-1)).toBe('check: 1 fault(s)');
    expect(checked.data).toHaveLength(0);
  });

  it('names a file that is not JSON as a fault', async () => {
    const ask = { kind: 'check', towersDir: folder(), name: NAME, text: '{' } as const;
    const { answer: checked, data } = await answer(options, db, ask);
    expect(checked).toEqual({
      ok: false,
      lines: [expect.stringMatching(/^ {2}FAULT 3512014_b14\.json: /)],
      frame: null,
      replaces: [],
      triangles: 0,
      joined: 0,
      shared: [],
      unread: []
    });
    expect(data).toBeUndefined();
  });

  it('names every problem of a file that is JSON and no shape', async () => {
    const text = formatShapeFile({
      ...boxFile(),
      sources: 3,
      guesses: 7
    } as unknown as ShapeFile);
    const ask = { kind: 'check', towersDir: folder(), name: NAME, text } as const;
    const { lines } = (await answer(options, db, ask)).answer as Checked;
    expect(lines[0]).toBe(`${NAME}:`);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines.slice(1)) expect(line).toMatch(/^ {2}FAULT \S/);
  });

  it('sees a file that starts to replace the building, and one that stops', async () => {
    const towersDir = folder();
    writeFileSync(join(towersDir, NAME), formatShapeFile(boxFile()));
    const other = join(towersDir, '3512013_b13.json');
    const b13 = { ...boxFile(), bid: 'b13', lots: ['3512013'] };
    writeFileSync(other, formatShapeFile(b13));
    expect((await check(towersDir, boxFile())).ok).toBe(true);
    const replaces = [{ bid: 'b14', alsoOn: ['3512014'] }];
    writeFileSync(other, formatShapeFile({ ...b13, replaces }));
    expect((await check(towersDir, boxFile())).lines).toContain(
      `  FAULT 3512013_b13.json: it replaces b14, which ${NAME} draws`
    );
    rmSync(other);
    expect((await check(towersDir, boxFile())).ok).toBe(true);
  });

  it('goes by the text it is given, not by the file in the folder', async () => {
    const towersDir = folder();
    writeFileSync(join(towersDir, NAME), formatShapeFile(boxFile()));
    const b13 = { ...boxFile(), bid: 'b13', lots: ['3512013'] };
    writeFileSync(join(towersDir, '3512013_b13.json'), formatShapeFile(b13));
    const checked = await check(towersDir, boxFile({ replaces: [{ bid: 'b13' }] }));
    expect(checked.replaces).toEqual(['b13']);
    expect(checked.lines).toContain(
      `  FAULT ${NAME}: it replaces b13, which 3512013_b13.json draws`
    );
  });

  it.each([
    new WebAssembly.RuntimeError('unreachable'),
    new RangeError('Invalid typed array length: 9'),
    new Error('std::bad_alloc'),
    new Error('Out of Memory Error: could not allocate block of size 256.0 KiB')
  ])('throws on what is no fault of the shape: %s', async (error) => {
    try {
      broken.by = error;
      await expect(checkShape(db, boxFile(), site, [])).rejects.toBe(error);
    } finally {
      broken.by = undefined;
    }
  });

  it('throws a database out of memory on while it cuts the shape by lot', async () => {
    const error = new Error('Out of Memory Error: failed to allocate data of size 16.0 KiB');
    const full = { ...db, all: () => Promise.reject(error) } as unknown as Duck;
    await expect(checkShape(full, boxFile(), site, [])).rejects.toBe(error);
  });

  it('takes any other error for a fault', async () => {
    try {
      broken.by = new Error('the solids do not join: NotManifold');
      expect(await checkShape(db, boxFile(), site, [])).toEqual({
        ok: false,
        lines: ['  FAULT the solids do not join: NotManifold', 'check: 1 fault(s)'],
        pieces: null,
        mesh: null
      });
    } finally {
      broken.by = undefined;
    }
  });
});

describe('a shape file that is none', () => {
  it('is refused by its name, and keeps nobody waiting', () => {
    const towersDir = folder();
    writeFileSync(join(towersDir, NAME), formatShapeFile(boxFile()));
    execFileSync('mkfifo', [join(towersDir, '0000001_zz.json')]);
    symlinkSync('/dev/zero', join(towersDir, '0000002_zero.json'));
    writeFileSync(join(towersDir, '0000003_large.json'), '');
    truncateSync(join(towersDir, '0000003_large.json'), 16_000_000);
    const why = (name: string) => () => readShape(towersDir, name);
    expect(why('0000001_zz.json')).toThrow('0000001_zz.json: no shape file: it is no regular file');
    expect(why('0000002_zero.json')).toThrow('0000002_zero.json: no shape file: it is no regular');
    expect(why('0000003_large.json')).toThrow('0000003_large.json: no shape file: it has 16 MB');
    expect([...shapesIn(towersDir).files.keys()]).toEqual(['b14']);
  });
});

describe('a shape that is off as a whole', () => {
  const linesOf = async (file: ShapeFile): Promise<string[]> => {
    const { answer: checked } = await answer(options, db, checkOf(folder(), file));
    return (checked as Checked).lines;
  };
  const solids = [
    { name: 'low', box: [-3, -3, 0, 3, 3, 10] as [number, number, number, number, number, number] },
    {
      name: 'high',
      box: [-2, -2, 10, 2, 2, 20] as [number, number, number, number, number, number]
    }
  ];

  it("is told that its frame's origin is likely wrong, and which would fit", async () => {
    const [east, north] = site.origin;
    const off = boxFile({
      shape: { solids },
      frame: { crs: 'EPSG:7131', origin: [east + 90, north - 40], angle: 12.3 }
    });
    const lines = await linesOf(off);
    const [first] = lines.filter((line) => line.includes('FAULT'));
    const said = /the frame's origin is likely wrong: .* origin \[([\d.]+), ([\d.]+)\]/.exec(first);
    expect(said, lines.join('\n')).not.toBeNull();
    const origin: Point2 = [Number(said![1]), Number(said![2])];
    // it is the footprint's middle that the shape is laid on
    expect(Math.hypot(origin[0] - east, origin[1] - north)).toBeLessThan(6);
    const fits = await linesOf(boxFile({ shape: { solids }, frame: { ...off.frame, origin } }));
    expect(fits.at(-1)).toBe('check: ok');
  });

  it('is not told so when one part is off, or none', async () => {
    const [low, high] = solids;
    const one = { ...high, box: [60, 60, 0, 64, 64, 20] as typeof high.box };
    for (const parts of [solids, [low, one]])
      expect((await linesOf(boxFile({ shape: { solids: parts } }))).join('\n')).not.toMatch(
        /origin/
      );
  });
});

it('checks the rest of a shape that replaces a building which is not there', async () => {
  const wide = boxFile({
    replaces: [{ bid: 'gone' }],
    shape: { solids: [{ name: 'box', box: [-3, -3, 0, 40, 3, 20] }] }
  });
  const { answer: given } = await answer(options, db, checkOf(folder(), wide));
  const { ok, lines } = given as Checked;
  expect(ok).toBe(false);
  const faults = lines.filter((line) => line.includes('FAULT')).join('\n');
  expect(faults).toMatch(/`replaces` names gone, and the data has no building of that id/);
  expect(faults).toMatch(/box: \d+ corner\(s\) outside the building's space/);
});

it('keeps the roof fits it draws today from in use, and makes them again when they went', async () => {
  const cityDir = folder();
  const fits = (await smallFits(options, cityDir))!;
  const ask: Ask = {
    kind: 'meshes',
    name: null,
    text: null,
    bid: 'b14',
    frame: { crs: 'EPSG:7131', origin: site.origin, angle: 0 },
    want: ['today']
  };
  const today = async () =>
    (await answer({ ...options, cityDir, roofFitsFile: fits }, db, ask)).data;
  const first = await today();
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  utimesSync(fits, old, old);
  expect(await today()).toEqual(first);
  expect(statSync(fits).mtimeMs).toBeGreaterThan(old.getTime() + 1000);
  rmSync(fits);
  expect(await today()).toEqual(first);
  expect(existsSync(fits)).toBe(true);
});

describe('what else replaces a building', () => {
  it('reads a file again only when its size or time moved, and keeps no shape', () => {
    const towersDir = folder();
    const path = join(towersDir, NAME);
    writeFileSync(path, formatShapeFile(boxFile()));
    const [first, again] = [shapesIn(towersDir).files, shapesIn(towersDir).files];
    expect(again.get('b14')).toBe(first.get('b14'));
    expect(JSON.stringify(first.get('b14'))).not.toContain('solids');
    writeFileSync(path, formatShapeFile(boxFile({ replaces: [{ bid: 'b13' }] })));
    expect(shapesIn(towersDir).files.get('b14')!.replaces).toEqual([{ bid: 'b13' }]);
    // a file being written is passed over until it is whole
    writeFileSync(path, '{');
    expect([...shapesIn(towersDir).files.keys()]).toEqual([]);
  });
});

describe('the other asks', () => {
  const ask = async <T>(asked: Ask): Promise<T> => (await answer(options, db, asked)).answer as T;

  it('gives the lots of the building with its site', async () => {
    const { lots } = await ask<TowerSite>({ kind: 'site', bid: 'b10', replaces: [] });
    expect(lots.map((lot) => lot.id)).toEqual(['3512010', '3512011']);
    const near = ([x, y]: Point2) => Math.hypot(x - site.origin[0], y - site.origin[1]) < 1000;
    for (const { rings } of lots)
      expect(rings.flat().length > 2 && rings.flat().every(near)).toBe(true);
  });

  it('gives where the building stands and what stands about it', async () => {
    const at = await ask<TowerSite>({ kind: 'site', bid: 'b14', replaces: [] });
    expect(at.groundM).toBe(29.59);
    expect(at.shift[0]).toBe(0.899);
    expect(at.neighbours.length).toBeGreaterThan(0);
    expect(at.neighbours.map((n) => n.bid)).not.toContain('b14');
    expect(at.neighbours.every((n) => n.topM > 0 && n.rings.length > 0)).toBe(true);
  });

  it('counts the ground of a building the file replaces as its own, not as a neighbour', async () => {
    const before = await ask<TowerSite>({ kind: 'site', bid: 'b14', replaces: [] });
    const [{ bid, rings }, ...others] = before.neighbours;
    const after = await ask<TowerSite>({ kind: 'site', bid: 'b14', replaces: [bid] });
    expect(after.neighbours.map((n) => n.bid)).toEqual(others.map((n) => n.bid));
    const area = (of: Point2[][]) =>
      Math.abs(of.reduce((sum, ring) => sum + ringArea(ring as [number, number][]), 0));
    expect(area(after.footprint)).toBeCloseTo(area(before.footprint) + area(rings), 0);

    // a post at a corner of the neighbour
    const frame = { crs: 'EPSG:7131', origin: rings[0][0], angle: 0 } as const;
    const post = boxFile({
      frame,
      shape: { solids: [{ name: 'post', box: [-0.2, -0.2, 0, 0.2, 0.2, 5] }] }
    });
    const linesOf = async (file: ShapeFile) =>
      ((await answer(options, db, checkOf(folder(), file))).answer as Checked).lines.join('\n');
    expect(await linesOf(post)).toMatch(/past the footprint/);
    expect(await linesOf({ ...post, replaces: [{ bid }] })).not.toMatch(/past the footprint/);
  });

  it("gives today's mesh in the frame it is asked in, wound outward", async () => {
    const { data } = await answer(options, db, {
      ...{ kind: 'meshes', name: null, text: null, bid: 'b14', frame: boxFile().frame },
      want: ['today']
    });
    const positions = Float64Array.from(cornersIn(data!));
    const heights = positions.filter((_, i) => i % 3 === 2);
    // about the frame's origin, from the ground to today's height
    expect([Math.min(...heights), Math.max(...heights)]).toEqual([0, 60]);
    const off = positions.map((v, i) => (i % 3 === 2 ? 0 : Math.abs(v)));
    expect(Math.max(...off)).toBeLessThan(20);
    const indices = Uint32Array.from({ length: positions.length / 3 }, (_, i) => i);
    expect(volume({ positions, indices, groups: new Uint32Array() })).toBeGreaterThan(1000);
  });

  it("gives today's mesh and the file's, one after another", async () => {
    const [towersDir, text] = [folder(), formatShapeFile(boxFile())];
    const { frame } = boxFile();
    const both = await answer(options, db, {
      ...{ kind: 'meshes', name: NAME, text, bid: 'b14', frame },
      want: ['today', 'model']
    });
    expect(both.answer).toEqual({ corners: [104 * 3, 12 * 3] });
    expect(both.data).toHaveLength((104 + 12) * 9 * 8);
    const model = cornersIn(both.data!.subarray(104 * 9 * 8));
    expect([...new Set(model.map(Math.abs))].sort((a, b) => a - b)).toEqual([0, 3, 20]);
    const today = await answer(options, db, {
      ...{ kind: 'meshes', name: null, text: null, bid: 'b14', frame },
      want: ['today']
    });
    expect(today.data).toEqual(both.data!.subarray(0, 104 * 9 * 8));
    expect(readdirSync(towersDir)).toEqual([]);
    await expect(
      answer(options, db, {
        ...{ kind: 'meshes', name: null, text: null, bid: 'b14', frame },
        want: ['model']
      })
    ).rejects.toMatchObject({ code: 2, message: 'b14 has no shape file: run scripts/assay new' });
  });

  it('writes a new file from what the points say, and never over one', async () => {
    const towersDir = folder();
    const draft = {
      angle: 5,
      topM: 58.4,
      bounds: [-6, -7, 6, 7] as [number, number, number, number]
    };
    const asked: Ask = { kind: 'new', towersDir, bid: 'b14', draft };
    const path = join(towersDir, NAME);
    expect(await ask(asked)).toEqual({ path });
    const file = parseShapeFile(readFileSync(path, 'utf8'), NAME);
    expect(file.frame).toEqual({ crs: 'EPSG:7131', origin: site.origin, angle: 5 });
    await expect(ask(asked)).rejects.toMatchObject({ code: 2, message: `${path} exists` });
    await expect(ask({ ...asked, bid: 'bpier' })).rejects.toThrow('bpier stands on no lot');
  });

  it('lists a lot, and what is still to model with the files it cannot read', async () => {
    const towersDir = folder();
    writeFileSync(join(towersDir, NAME), '{');
    const list = (building: string | null, json = false) =>
      ask<{ lines: string[]; notes: string[] }>({ kind: 'list', towersDir, building, json });
    expect(await list('b14')).toEqual({
      lines: [`b14  60.0 m  lots 3512014  ${NAME}`],
      notes: []
    });
    const { lines, notes } = await list(null);
    expect(lines).toEqual([expect.stringMatching(/^bpier /), '1 to model']);
    expect(notes).toEqual([expect.stringMatching(/^not read: 3512014_b14\.json: /)]);
    expect(JSON.parse((await list(null, true)).lines[0])).toHaveLength(1);
    await expect(list('nowhere')).rejects.toMatchObject({ code: 2 });
  });

  it('holds a score back while two files draw the building, and says why one is stale', async () => {
    const towersDir = folder();
    const text = formatShapeFile(boxFile());
    writeFileSync(join(towersDir, NAME), text);
    const hold = (stale: boolean) =>
      ask<{ why: string | null }>({ kind: 'score-hold', towersDir, name: NAME, text, stale });
    expect(await hold(true)).toEqual({ why: 'not scored' });
    expect(await hold(false)).toEqual({ why: null });
    const b13 = { ...boxFile(), bid: 'b13', lots: ['3512013'] };
    const replaces = [{ bid: 'b14', alsoOn: ['3512014'] }];
    writeFileSync(join(towersDir, '3512013_b13.json'), formatShapeFile({ ...b13, replaces }));
    const refusal = {
      code: 1,
      message: `3512013_b13.json: it replaces b14, which ${NAME} draws: no score`
    };
    await expect(hold(false)).rejects.toMatchObject(refusal);
    const other = formatShapeFile({ ...b13, replaces });
    await expect(
      ask({ kind: 'score-hold', towersDir, name: '3512013_b13.json', text: other, stale: false })
    ).rejects.toMatchObject(refusal);
  });

  it('writes what was measured, unless it is a dry run or the file has changed', async () => {
    const towersDir = folder();
    const path = join(towersDir, NAME);
    const text = formatShapeFile(boxFile());
    writeFileSync(path, text);
    const measured: Measured = {
      points: 5000,
      pastSupportM: null,
      pastSilentShare: null,
      versions: {
        today: { wallM: 1, roofM: 1, triangles: 12 },
        model: { wallM: 0.3, roofM: 0.3, triangles: 12 }
      }
    };
    const write = (dryRun: boolean) =>
      ask({ kind: 'score-write', towersDir, name: NAME, text, measured, dryRun });
    const line = { line: expect.stringMatching(/^3512014_b14\.json: .*draws the model: /) };
    expect(await write(true)).toEqual(line);
    expect(readFileSync(path, 'utf8')).toBe(text);
    expect(await write(false)).toEqual(line);
    const scored = readFileSync(path, 'utf8');
    expect(parseShapeFile(scored, NAME).scores!.points).toBe(5000);
    const hold = { kind: 'score-hold', towersDir, name: NAME, text: scored, stale: true } as const;
    expect(await ask(hold)).toEqual({ why: null });
    await expect(write(false)).rejects.toMatchObject({
      code: 1,
      message: `${NAME}: changed while it was scored, so nothing is written`
    });
    expect(readFileSync(path, 'utf8')).toBe(scored);
  });
});

describe('a review', () => {
  const ask = async <T>(asked: Ask): Promise<{ answer: T; data?: Buffer }> =>
    (await answer(options, db, asked)) as { answer: T; data?: Buffer };
  const held = (over: Partial<ShapeFile> = {}) =>
    ask<ReviewHeld>({
      kind: 'review-hold',
      towersDir: folder(),
      name: NAME,
      text: formatShapeFile(boxFile(over))
    });

  it('has a hash each for the shape, for what stands outside and for the points', async () => {
    const outside = [{ part: 'the canopy', why: 'over the street' }];
    const guesses = [{ what: 'a roof', why: 'no point there' }];
    const { answer: before } = await held({ guesses });
    const { answer: after } = await held({ guesses, outside });
    expect(after.hashes.shape).toBe(before.hashes.shape);
    expect(after.hashes.outside).not.toBe(before.hashes.outside);
    const survey = surveyLock(options)!.sources.find((source) => source.id === LIDAR_ID)!;
    const points = pointsHash({ lidar: entryHash(survey), ...site });
    expect([before.hashes.points, after.hashes.points]).toEqual([points, points]);
    expect(before).toMatchObject({ outside: [], guesses, sources: ['LiDAR'] });
    expect(before.name).toBeUndefined();
    const { answer: named } = await held({ name: { text: 'Four Winds Hall', source: 'a plan' } });
    expect(named.name).toBe('Four Winds Hall');
    expect(after.outside).toEqual(outside);
  });

  it("puts a neighbour's shape into the frame of the file, over its ground", async () => {
    const towersDir = folder();
    const beside = await siteOf(db, 'b13');
    const over = {
      bid: 'b13',
      lots: ['3512013'],
      frame: { crs: 'EPSG:7131', origin: beside.origin, angle: 40 } as const
    };
    writeFileSync(join(towersDir, '3512013_b13.json'), formatShapeFile(boxFile(over)));
    // another agent is in the middle of writing this one
    writeFileSync(join(towersDir, '3512010_b10.json'), '{');
    const { answer: given, data } = await ask<{ corners: number[] }>({
      kind: 'review-beside',
      towersDir,
      name: NAME,
      text: formatShapeFile(boxFile()),
      names: ['3512013_b13.json', '3512010_b10.json']
    });
    expect(given.corners).toEqual([36, 0]);
    const corners = cornersIn(data!);
    const [xs, ys, zs] = [0, 1, 2].map((k) => corners.filter((_, i) => i % 3 === k));
    const middle = (of: number[]) => of.reduce((sum, v) => sum + v, 0) / of.length;
    const there = toFrame(boxFile().frame, beside.origin);
    const bounds = (of: number[]) => (Math.min(...of) + Math.max(...of)) / 2;
    expect(bounds(xs)).toBeCloseTo(there[0], 2);
    expect(bounds(ys)).toBeCloseTo(there[1], 2);
    expect(Math.min(...zs)).toBeCloseTo(beside.groundM - site.groundM, 2);
    expect(middle(zs)).toBeGreaterThan(5);
  });
});

describe('the scores', () => {
  const MEASURED: Measured = {
    points: 5000,
    pastSupportM: null,
    pastSilentShare: null,
    versions: {
      today: { wallM: 1, roofM: 1, triangles: 12 },
      model: { wallM: 0.3, roofM: 0.3, triangles: 12 }
    }
  };
  /** The line that is said of a file with those measures, and the file as it is written. */
  async function scored(over: Partial<ShapeFile> = {}, measured: Partial<Measured> = {}) {
    const [towersDir, text] = [folder(), formatShapeFile(boxFile(over))];
    writeFileSync(join(towersDir, NAME), text);
    const ask: Ask = {
      ...{ kind: 'score-write', towersDir, name: NAME, text, dryRun: false },
      measured: { ...MEASURED, ...measured }
    };
    const read = () => readFileSync(join(towersDir, NAME), 'utf8');
    try {
      const { line } = (await answer(options, db, ask)).answer as { line: string };
      return { line, file: parseShapeFile(read(), NAME) };
    } catch (error) {
      expect(read()).toBe(text);
      throw error;
    }
  }
  const box = (sides: [number, number, number, number, number, number], name = 'box') => ({
    name,
    box: sides
  });

  it('are written with their hashes and the measured distance past the footprint', async () => {
    const canopy = box([0, 0, 0, 1, 13, 9], 'canopy');
    const { line, file } = await scored(
      { shape: { solids: [box([-3, -3, 0, 3, 3, 20]), canopy] } },
      { pastSupportM: 0.4, pastSilentShare: 0.25 }
    );
    const { scores, pastFootprintM, ...rest } = file;
    expect(pastFootprintM).toBeGreaterThan(1);
    expect(Math.round(pastFootprintM * 10) / 10).toBe(pastFootprintM);
    expect(scores).toEqual({
      hashes: {
        shape: shapeHash({ ...rest, pastFootprintM }),
        today: expect.stringMatching(/^[0-9a-f]{64}$/),
        points: expect.stringMatching(/^[0-9a-f]{64}$/)
      },
      points: 5000,
      ...MEASURED.versions,
      pastFootprintM,
      pastSupportM: 0.4,
      pastSilentShare: 0.25
    });
    expect(line).toMatch(/0\.4 m from a point, 25% of them with none within 1 m/);
    expect(line).toMatch(/draws the model: /);
  });

  it('do not say that a shape is drawn whose walls no point supports', async () => {
    const measured = { pastSupportM: 1.4, pastSilentShare: 0.9 };
    const { line } = await scored({}, measured);
    expect(line).not.toMatch(/draws the model/);
    expect(line).toMatch(
      /draws today's shape: support: its walls past the footprint are 1\.4 m from a point, 1 m at most$/
    );
    const landmark = await scored({ accepted: 'owner, 2026-12-22' }, measured);
    expect(landmark.line).toMatch(/draws the model: a landmark accepted/);
  });

  it('of a building too low for a wall error go by its roofs', async () => {
    const { today, model } = MEASURED.versions;
    const versions = { today: { ...today, wallM: null }, model: { ...model, wallM: null } };
    const { line, file } = await scored({}, { versions });
    expect(line).toMatch(/today none \/ 1\.000, model none \/ 0\.300.*draws the model/);
    expect(file.scores!.model.wallM).toBeNull();
  });

  it('are none where no point measured a roof, and the file stays as it was', async () => {
    const today = { ...MEASURED.versions.today, roofM: null };
    const versions = { ...MEASURED.versions, today };
    await expect(scored({}, { versions })).rejects.toMatchObject({
      code: 1,
      message: `${NAME}: no point measures today's roofs: no score`
    });
  });

  it('are given to a part a few centimetres over the 8 m, as the check does, and to none further', async () => {
    const wing = (length: number): Partial<ShapeFile> => {
      const part = box([0, 0, 0, 1, length, 5], 'wing');
      return {
        shape: { solids: [box([-3, -3, 0, 3, 3, 20]), part] },
        outside: [{ part: part.name, why: 'the map is wrong' }]
      };
    };
    const check = async (over: Partial<ShapeFile>) =>
      (await answer(options, db, checkOf(folder(), boxFile(over)))).answer as Checked;
    expect((await check(wing(40))).ok).toBe(false);
    await expect(scored(wing(40))).rejects.toMatchObject({
      code: 1,
      message: expect.stringMatching(
        /^3512014_b14\.json: [\d.]+ m past its lots and footprint, 8 m at most: no score$/
      )
    });
    const at = await check(wing(23.38));
    expect(at.lines.join('\n')).toMatch(/stands 8\.0\d m past the building's space/);
    expect(at.ok).toBe(true);
    expect((await scored(wing(23.38))).line).toMatch(/draws the model/);
  });

  it("count a replaced building's pieces in today's shape and its hash", async () => {
    const [{ bid }] = site.neighbours;
    const todayWith = async (replaces: ShapeFile['replaces']) => {
      const file = boxFile({ replaces });
      const { data } = await answer(options, db, {
        ...{ kind: 'meshes', name: NAME, text: formatShapeFile(file), bid: 'b14' },
        ...{ frame: file.frame, want: ['today'] }
      });
      return { data: data!, hash: (await scored({ replaces })).file.scores!.hashes.today };
    };
    const [alone, both] = [await todayWith(undefined), await todayWith([{ bid }])];
    expect(both.data.length).toBeGreaterThan(alone.data.length);
    expect(both.data.subarray(0, alone.data.length)).toEqual(alone.data);
    expect(both.hash).not.toBe(alone.hash);
  });
});

describe('the city', () => {
  it('is made by a command that prints only its path, and found by the next', () => {
    const cityDir = folder();
    const run = () => {
      const script = resolve('pipeline/assayer/city.ts');
      const args = ['--import', 'tsx', script, '--options'];
      return execFileSync(process.execPath, [...args, JSON.stringify({ ...options, cityDir })], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      });
    };
    const path = run();
    expect(path).toMatch(/city-[0-9a-f]{16}\.duckdb\n$/);
    expect(existsSync(path.trim())).toBe(true);
    expect(run()).toBe(path);
    expect(readdirSync(cityDir).sort()).toEqual([
      expect.stringMatching(/^city-[0-9a-f]{16}\.duckdb$/),
      expect.stringMatching(/^fits-[0-9a-f]{16}\.parquet$/)
    ]);
  });
});
