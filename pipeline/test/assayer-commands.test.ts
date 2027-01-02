// `scripts/assay` as a modeling agent runs it: the program that cargo builds, its server and the
// real Node worker, in a copy of this tree whose locks are the mini fixture's. The survey is made
// here, about two of the fixture's buildings.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { filesUnder, INPUTS_FILE } from '../assayer/inputs';
import { copyFiles } from '../lib/copy-file';
import type { Duck } from '../lib/duck';
import { which } from '../lib/exec';
import { readLock } from '../lib/lock';
import type { Described } from '../lib/towers/items/types';
import { shapeMesh } from '../lib/towers/join';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { siteOf, type TowerSite } from '../lib/towers/site';
import { openCity } from '../steps/towers-building';
import { MINI } from './helpers';

const cargo = await which('cargo');
if (!cargo) console.warn('skipped: the assayer needs Rust, and there is no cargo here');

const GOLDEN = 'rust/golden/ept-box';
const NAME = '3512014_b14.json';
const TOWERS = 'pipeline/towers';
const RUST = resolve('rust');
/** The box about b14's middle that the survey has its points on. */
const HALF_M = 3;
const TOP_M = 20;

/** What `review.json` holds. */
interface Packet {
  bid: string;
  patches: Record<string, unknown>[];
  shared: Record<string, unknown>[];
}

interface Said {
  code: number | null;
  out: string;
  err: string;
}

/** Points on a box's walls and roof, every 0.25 m, in the building's own metres. */
function pointsOnBox([halfX, halfY]: [number, number], top: number): number[][] {
  const steps = (half: number) => Array.from({ length: 8 * half + 1 }, (_, i) => i / 4 - half);
  const [xs, ys] = [steps(halfX), steps(halfY)];
  const points = xs.flatMap((x) => ys.map((y) => [x, y, top]));
  for (let z = 0; z < top; z += 0.25) {
    for (const x of xs) points.push([x, -halfY, z], [x, halfY, z]);
    for (const y of ys) points.push([-halfX, y, z], [halfX, y, z]);
  }
  return points;
}

/** The points as LAS 1.2: a header of 227 bytes and 20 bytes a point, in millimetres. */
function las(points: number[][]): Buffer {
  const offset = points[0].map(Math.floor);
  const bytes = Buffer.alloc(227 + 20 * points.length);
  bytes.write('LASF', 0, 'latin1');
  bytes.writeUInt8(1, 24);
  bytes.writeUInt8(2, 25);
  bytes.writeUInt16LE(227, 94);
  bytes.writeUInt32LE(227, 96);
  bytes.writeUInt16LE(20, 105);
  bytes.writeUInt32LE(points.length, 107);
  bytes.writeUInt32LE(points.length, 111);
  for (const k of [0, 1, 2]) {
    bytes.writeDoubleLE(0.001, 131 + 8 * k);
    bytes.writeDoubleLE(offset[k], 155 + 8 * k);
    const along = points.map((point) => point[k]);
    const ends = along.reduce(
      ([low, high], v) => [Math.min(low, v), Math.max(high, v)],
      [Infinity, -Infinity]
    );
    bytes.writeDoubleLE(ends[1], 179 + 16 * k);
    bytes.writeDoubleLE(ends[0], 187 + 16 * k);
  }
  points.forEach((point, i) => {
    const at = 227 + 20 * i;
    point.forEach((v, k) => bytes.writeInt32LE(Math.round((v - offset[k]) * 1000), at + 4 * k));
    // the first of one return, class 1
    bytes.writeUInt8(0b1001, at + 14);
    bytes.writeUInt8(1, at + 15);
  });
  return bytes;
}

/** Where the survey has points given in the building's metres. */
async function surveyed(db: Duck, site: TowerSite, points: number[][]): Promise<number[][]> {
  const { origin, shift, groundM } = site;
  const list = points
    .map(([x, y], i) => `(${i}, ${x + origin[0] + shift[0]}, ${y + origin[1] + shift[1]})`)
    .join();
  const rows = await db.all<{ x: number; y: number }>(`
    SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (
      SELECT i, ST_Transform(ST_Point(x, y), 'EPSG:7131', 'EPSG:3857', always_xy := true) AS p
      FROM (VALUES ${list}) v(i, x, y)) ORDER BY i`);
  return rows.map(({ x, y }, i) => [x, y, points[i][2] + groundM]);
}

/** A grey picture of 2 by 2 pixels. */
function greyTile(): Buffer {
  const chunk = (name: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
    const [long, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    long.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([long, body, sum]);
  };
  const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  const row = [0, ...Array<number>(6).fill(120)];
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.from([...row, ...row]))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/**
 * The City's photos about a place in EPSG:3857, as the machine's store keeps them, so that none is
 * asked for: grey ones of 2023, and of 2025 the word that there is none.
 */
function storePhotos(cache: string, [x, y]: number[]): void {
  const half = 20037508.342789244;
  const tileM = (2 * half) / 2 ** 19;
  const [column, row] = [(x + half) / tileM, (half - y) / tileM].map(Math.floor);
  for (const [year, tile] of [
    ['2023', greyTile()],
    ['2025', Buffer.alloc(0)]
  ] as const)
    for (let dx = -4; dx <= 4; dx++) {
      const folder = join(cache, `imagery/sf-rgb-${year}/19/${column + dx}`);
      mkdirSync(folder, { recursive: true });
      for (let dy = -4; dy <= 4; dy++) writeFileSync(join(folder, `${row + dy}.png`), tile);
    }
}

describe.skipIf(!cargo)('scripts/assay', () => {
  // a socket's path has to be short
  let root: string;
  let tree: string;
  let env: NodeJS.ProcessEnv;
  let site: TowerSite;
  /** b10's, on two lots that meet along x 0. */
  let wide: TowerSite;
  /** b01's, where the survey has no point. */
  let far: TowerSite;

  /** A worktree of this code on the fixture's data. */
  function copyTree(to: string): void {
    const listed = readFileSync(INPUTS_FILE, 'utf8').split('\n').filter(Boolean);
    const more = [INPUTS_FILE, 'pipeline/assayer/prepare.ts', 'pipeline/assayer/inputs.ts'];
    const paths = [...listed, ...more, 'pipeline/lib', 'scripts/assay', '.nvmrc', 'tsconfig.json'];
    const files = filesUnder('.', paths).filter((file) => !file.startsWith('rust/target/'));
    copyFiles('.', to, [...new Set(files)]);
    symlinkSync(resolve('node_modules'), join(to, 'node_modules'));
    for (const lock of ['sources.lock.json', 'lidar.lock.json'])
      cpSync(join(MINI, lock), join(to, 'pipeline', lock));
    // the mini's outlines were chosen by its own answers and moves
    for (const table of ['answers.tsv', 'moves.tsv'])
      cpSync(join(MINI, 'outlines', table), join(to, 'pipeline/outlines', table));
    mkdirSync(join(to, TOWERS), { recursive: true });
  }

  const assay = (words: string[], from = tree, input = ''): Promise<Said> =>
    new Promise((done, failed) => {
      const child = spawn(join(from, 'scripts/assay'), words, { cwd: from, env });
      const said = { out: '', err: '' };
      child.stdout.on('data', (part) => (said.out += part));
      child.stderr.on('data', (part) => (said.err += part));
      child.on('error', failed);
      child.on('close', (code) => done({ code, ...said }));
      // a program that reads nothing may be gone before it is written
      child.stdin.on('error', () => {}).end(input);
    });

  /** b14's file, by default the box that the points are on. */
  const fileOf = (solids: ShapeSolid[], over: Partial<ShapeFile> = {}): ShapeFile => ({
    format: 'sfh-shape/2',
    bid: 'b14',
    lots: ['3512014'],
    sources: ['LiDAR'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: site.origin, angle: 0 },
    shape: { solids },
    ...over
  });
  const box = (name: string, sides: [number, number, number, number, number, number]) => ({
    name,
    box: sides
  });
  const SOUND = box('box', [-HALF_M, -HALF_M, 0, HALF_M, HALF_M, TOP_M]);
  const write = (file: ShapeFile, name = NAME, in_ = tree): void =>
    writeFileSync(join(in_, TOWERS, name), formatShapeFile(file));
  const read = (): string => readFileSync(join(tree, TOWERS, NAME), 'utf8');

  beforeAll(async () => {
    root = realpathSync(mkdtempSync('/tmp/assay-'));
    tree = join(root, 'tree');
    copyTree(tree);
    const cache = join(root, 'cache');

    // the locks name each raw file by its hash
    mkdirSync(join(cache, 'raw'), { recursive: true });
    for (const lock of ['sources.lock.json', 'lidar.lock.json'])
      for (const { files } of readLock(join(MINI, lock)).sources)
        for (const { name, sha256 } of files)
          if (existsSync(join(MINI, 'raw', name)))
            cpSync(join(MINI, 'raw', name), join(cache, 'raw', sha256));

    const mini = {
      lockPath: join(MINI, 'sources.lock.json'),
      rawDir: join(MINI, 'raw'),
      byName: true,
      repoRoot: process.cwd(),
      fixture: true
    };
    const db = await openCity(mini, join(root, 'city'));
    try {
      site = await siteOf(db, 'b14');
      const survey = join(cache, 'ept');
      for (const folder of ['h', 'n']) mkdirSync(join(survey, folder), { recursive: true });
      cpSync(join(GOLDEN, 'ept.json'), join(survey, 'ept.json'));
      storePhotos(cache, (await surveyed(db, site, [[0, 0, 0]]))[0]);
      wide = await siteOf(db, 'b10');
      far = await siteOf(db, 'b01');
      const points = [
        ...(await surveyed(db, site, pointsOnBox([HALF_M, HALF_M], TOP_M))),
        ...(await surveyed(db, wide, pointsOnBox([5, 10], 24)))
      ];
      writeFileSync(join(survey, 'n/0-0-0-0.laz'), las(points));
      writeFileSync(join(survey, 'h/0-0-0-0.json'), `{"0-0-0-0": ${points.length}}`);
    } finally {
      db.close();
    }

    // Builds in this tree's own target/, where most of it is built already, and leaves the program
    // where scripts/assay looks for it. The code is the same: the copy has this tree's rust/.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'cargo'),
      `#!/bin/sh
set -eu
cd '${RUST}'
'${cargo}' build --locked -p assay
mkdir -p "$7/release"
cp target/debug/assay "$7/release/assay"
`
    );
    chmodSync(join(bin, 'cargo'), 0o755);
    env = {
      ...process.env,
      PATH: [bin, dirname(cargo!), process.env.PATH].join(delimiter),
      SFH_CACHE_DIR: cache,
      // so that no review asks Jev
      TYPESAFE_API_KEY: undefined
    };
    const built = await assay(['status']);
    expect(built, built.err).toMatchObject({ code: 0, out: 'no server is running\n' });
  }, 600_000);

  afterAll(async () => {
    if (!root) return;
    if (env) await assay(['stop']);
    rmSync(root, { recursive: true, force: true });
  });

  it('tries a sound shape and one with a wall outside', async () => {
    write(fileOf([SOUND]));
    const sound = await assay(['try', '3512014']);
    // the first client has the server's code copied, and says so
    expect(sound.err).toMatch(/^(copying the assayer's code.*\n)?$/);
    expect(sound.code, sound.out).toBe(0);
    const lines = sound.out.trimEnd().split('\n');
    const sheet = join(tree, 'pipeline/.cache/towers/b14/sheet.png');
    expect(lines.at(-1)).toBe(`sheet: ${sheet}`);
    expect(lines.indexOf('check: ok')).toBeGreaterThan(-1);
    expect(sound.out).toMatch(/^wall 0\.0\d m .*, roof 0\.0\d m/m);
    expect(readFileSync(sheet).subarray(1, 4).toString()).toBe('PNG');

    // far past b14's lot, whose sides are a few metres from the box
    write(fileOf([SOUND, box('wing', [0, 0, 0, 40, 2, 9])]));
    const wrong = await assay(['try', 'b14']);
    expect(wrong.code).toBe(1);
    expect(wrong.out).toMatch(/^ {2}FAULT /);
    expect(wrong.out).toMatch(/nothing is measured/);
    expect(wrong.out).toContain(sheet);
  });

  it('measures a shape over two lots by its pieces, as they are drawn on the map', async () => {
    const name = '3512010_b10.json';
    const over: Partial<ShapeFile> = {
      bid: 'b10',
      lots: ['3512010', '3512011'],
      frame: { crs: 'EPSG:7131', origin: wide.origin, angle: 0 }
    };
    write(fileOf([box('box', [-5, -10, 0, 5, 10, 24])], over), name);
    try {
      const { code, out } = await assay(['try', 'b10']);
      expect(code, out).toBe(0);
      const [shape, check, errors, sides] = out.split('\n');
      expect(shape).toBe('closed, 12 triangles of at most 25000');
      expect(check).toBe('check: ok');
      expect([errors, sides]).toEqual([
        'wall 0.04 m (median 0.04), roof 0.01 m (median 0.00), on 26,745 points',
        'walls by side, m (+ the points stand outside): +x +0.04, -x +0.04, +y +0.05, -y +0.00'
      ]);
    } finally {
      rmSync(join(tree, TOWERS, name));
    }
  });

  it('tells the ground that a neighbour is drawn on too, and no fault goes by it', async () => {
    const beside = '3512013_b13.json';
    write(fileOf([SOUND]));
    const alone = await assay(['try', 'b14']);
    const over = { bid: 'b13', lots: ['3512013'] };
    write(fileOf([box('house', [2, -3, 0, 9, 3, 8])], over), beside);
    try {
      const both = await assay(['try', 'b14']);
      expect(both.code, both.err).toBe(0);
      expect(both.out).toMatch(
        /^SHARED GROUND 6\.0 m2, 1\.0 m wide on average, with b13 \(3512013_b13\.json\): x 2\.0 to 3\.0, y -3\.0 to 3\.0; both stand there from z 0\.0 to 7\.4$/m
      );
      const rest = both.out.split('\n').filter((line) => !line.includes('SHARED GROUND'));
      expect(rest.join('\n')).toBe(alone.out);
      // another agent is in the middle of writing it
      writeFileSync(join(tree, TOWERS, beside), '{ "format": ');
      const half = await assay(['try', 'b14']);
      expect(half.code).toBe(0);
      expect(half.out).toMatch(/^ {2}not held to 3512013_b13\.json, a neighbour's, /m);
    } finally {
      rmSync(join(tree, TOWERS, beside));
    }
  });

  it('tells what is wrong with a file cut off in the middle', async () => {
    const whole = formatShapeFile(fileOf([SOUND]));
    writeFileSync(join(tree, TOWERS, NAME), whole.slice(0, whole.length / 2));
    const cut = await assay(['try', 'b14']);
    expect(cut.code).toBe(1);
    expect(cut.out.match(/FAULT/g)).toHaveLength(1);
    expect(cut.out).toContain(NAME);
    writeFileSync(join(tree, TOWERS, NAME), whole);
    expect((await assay(['try', 'b14'])).code).toBe(0);
  });

  it('answers two worktrees with the same tools from one server, each its own file', async () => {
    const other = join(root, 'other');
    copyTree(other);
    write(fileOf([SOUND]));
    write(fileOf([box('box', [-HALF_M, -HALF_M, 0, HALF_M, HALF_M, TOP_M - 6])]), NAME, other);
    const [own, low] = await Promise.all([assay(['try', 'b14']), assay(['try', 'b14'], other)]);
    expect(own.out).not.toMatch(/MISSING/);
    expect(low.out).toMatch(/MISSING .*survey top 20\.0, model top 14\.0/);
    expect(low.out).toContain(join(other, 'pipeline/.cache/towers/b14/sheet.png'));
    const status = await assay(['status']);
    expect(status.out.trimEnd().split('\n')).toHaveLength(1);
  });

  it('starts a file, and never writes over one', async () => {
    rmSync(join(tree, TOWERS, NAME), { force: true });
    const path = join(tree, TOWERS, NAME);
    const made = await assay(['new', 'b14']);
    expect(made.err).toBe('');
    expect(made.code).toBe(0);
    const [first, space] = made.out.split('\n');
    expect(first).toBe(path);
    expect(space).toMatch(
      /^space: x -?[\d.]+ to [\d.]+, y -?[\d.]+ to [\d.]+ \(its lots and footprint plus 2 m\)$/
    );
    const before = read();
    const file = parseShapeFile(before, NAME);
    expect(file.frame.origin.map((v) => Math.round(v))).toEqual(site.origin.map(Math.round));
    const again = await assay(['new', 'b14']);
    expect(again).toMatchObject({ code: 2, err: `${path} exists\n` });
    expect(read()).toBe(before);
  });

  it('looks at a shape beside the plain one, and answers questions', async () => {
    write(fileOf([SOUND]));
    const look = await assay(['look', 'b14', '3d', '--plain', '--work', 'pictures']);
    expect(look).toMatchObject({ code: 0, out: `3d: ${join(tree, 'pictures/3d.png')}\n` });
    const words = ['ask', 'b14', 'near', '3', '-3', '3', '3', '--z', '2', '18'];
    const near = await assay(words);
    expect(near.code, near.err).toBe(0);
    const { count, offset } = JSON.parse(near.out);
    expect(count).toBeGreaterThan(1000);
    expect(Math.abs(offset.median)).toBeLessThan(0.02);
    expect((await assay(['walls', 'b14', '2', '18'])).code).toBe(0);
    expect((await assay(['profile', 'b14'])).out).toMatch(/top 20\.0 m/);

    // each job leaves a line in the log that says where its time went
    const [version] = (await assay(['status'])).out.split(' ');
    const log = readFileSync(join(root, 'cache/assayer', version, 'server.log'), 'utf8');
    const stages = ['line', 'worker wait', 'worker', 'points', 'measuring', 'drawing'];
    const spent = stages.map((stage) => `${stage} \\d+\\.\\d\\d`).join(', ');
    for (const command of ['look', 'ask', 'walls', 'profile'])
      expect(log).toMatch(
        new RegExp(`^job ${command} b14: code 0, \\d+\\.\\d\\d s: ${spent}$`, 'm')
      );
  });

  it('answers a list of questions from its standard input, and refuses too long a one whole', async () => {
    write(fileOf([SOUND]));
    const list = ['# where is the roof', '', 'height 0 0', 'height 0 nowhere', 'height 1 1', ''];
    const { code, out } = await assay(['ask', 'b14', '-'], tree, list.join('\n'));
    expect(code).toBe(2);
    const answers = out
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(answers).toEqual([
      expect.objectContaining({ highest: 20 }),
      { asked: 'height 0 nowhere', error: 'height wants 2 numbers (x y), not nowhere' },
      expect.objectContaining({ highest: 20 })
    ]);
    const long = await assay(['ask', 'b14', '-'], tree, 'height 0 0\n'.repeat(201));
    expect(long).toMatchObject({ code: 2, out: '' });
    expect(long.err).toMatch(/201 questions, and a call takes 200 at most/);
    expect((await assay(['ask', 'b14', '-'])).err).toMatch(/no question/);
  });

  /** What the call says of b14's file when that is written as `edited` before it has a slot. */
  async function saidOfEdited(words: string[], edited: string): Promise<Said> {
    // no job gets a slot while another holds this file: the call waits, with its file read
    const gather = join(root, 'cache/assayer/slots/gather');
    const hold = `open(my $f, '>>', $ARGV[0]) or die; flock($f, 2) or die;
      $| = 1; print "held"; <STDIN>;`;
    const holder = spawn('perl', ['-e', hold, gather], { stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      await once(holder.stdout, 'data');
      const call = assay(words);
      // each look is a call of its own, and a call that ended early ends the looking
      let ended = false;
      void call.then(() => (ended = true));
      while (!ended && !/ 1 waiting /.test((await assay(['status'])).out));
      expect(ended).toBe(false);
      writeFileSync(join(tree, TOWERS, NAME), edited);
      holder.stdin.end();
      return await call;
    } finally {
      holder.kill();
    }
  }

  /** Four fins on the wall at x 3, a metre apart. */
  const FINS = [-2, -1, 0, 1].map((y, i) => box(`fin ${i + 1}`, [2.9, y, 1, 3.3, y + 0.25, 18]));

  /** Has the file reviewed and judged, with the packet in a folder of its own. */
  const judge = async (...more: string[]): Promise<void> => {
    await assay(['review', 'b14', '--work', 'folded']);
    const words = ['verdict', 'b14', 'draw', '--why', 'made', '--work', 'folded', ...more];
    const { code, err } = await assay(words);
    expect(code, err).toBe(0);
  };

  it('folds a file: version 3, the same solids, its review and its comparison in date', async () => {
    write(fileOf([FINS[0], SOUND, ...FINS.slice(1)]));
    await judge();
    expect((await assay(['score', 'b14'])).code).toBe(0);
    const before = parseShapeFile(read(), NAME);
    expect(await assay(['fold', '3512014'])).toEqual({
      code: 0,
      out: `${NAME}: 5 solids, now 2 entries\n`,
      err: ''
    });
    const file = parseShapeFile(read(), NAME);
    expect(file.format).toBe('sfh-shape/3');
    expect(file.described!.solids).toEqual([
      { ...FINS[0], repeat: { y: { step: 1, count: 4 } } },
      SOUND
    ]);
    const boxes = (of: ShapeFile) =>
      of.shape.solids.map((solid) => ('box' in solid ? solid.box.join() : '')).sort();
    expect(boxes(file)).toEqual(boxes(before));
    const shape = shapeHash(file);
    expect(shape).not.toBe(shapeHash(before));
    expect(before.review!.hashes.shape).toBe(shapeHash(before));
    expect(file.review).toEqual({
      ...before.review,
      hashes: { ...before.review!.hashes, shape }
    });
    const triangles = (await shapeMesh(file)).indices.length / 3;
    expect(file.comparison).toEqual({
      ...before.comparison,
      hashes: { ...before.comparison!.hashes, shape },
      model: { ...before.comparison!.model, triangles }
    });
    expect((await assay(['score', '--stale'])).out).toBe('0 to score\n');
    const tried = await assay(['try', 'b14']);
    expect(tried.out.split('\n')[0]).toBe('5 solids from 2 entries');
  });

  it('leaves a review or a comparison that was old as old, each by itself', async () => {
    write(fileOf([SOUND, ...FINS]));
    await judge();
    expect((await assay(['score', 'b14'])).code).toBe(0);
    const found = parseShapeFile(read(), NAME);
    const edited = { ...found, guesses: [{ what: 'a', why: 'b' }] };
    const now = shapeHash(edited);
    const renewed = <T extends { hashes: { shape: string } }>(of: T): T => ({
      ...of,
      hashes: { ...of.hashes, shape: now }
    });
    const { review: judged, comparison: compared } = found;
    for (const { review, comparison } of [
      { review: judged!, comparison: compared! },
      { review: judged!, comparison: renewed(compared!) },
      { review: renewed(judged!), comparison: compared! }
    ]) {
      write({ ...edited, review, comparison });
      expect((await assay(['fold', 'b14'])).code).toBe(0);
      const folded = parseShapeFile(read(), NAME);
      const expected = (was: string) => (was === now ? shapeHash(folded) : was);
      expect(folded.review!.hashes.shape).toBe(expected(review.hashes.shape));
      expect(folded.comparison!.hashes.shape).toBe(expected(comparison.hashes.shape));
    }
    expect((await assay(['score', '--stale', 'b14', '--dry-run'])).out).toMatch(/its shape/);
  });

  it('reviews, judges and scores a version 3 file, and moves nothing else of it', async () => {
    const solids = [{ ...FINS[0], repeat: { y: { step: 1, count: 4 } } }, SOUND];
    const file = fileOf([], { format: 'sfh-shape/3', described: { solids } as Described });
    write(file);
    const bare = read();
    await judge();
    const { code, out, err } = await assay(['score', 'b14']);
    expect(code, err).toBe(0);
    expect(out).toMatch(/draws the model: /);
    const { review, comparison, ...rest } = parseShapeFile(read(), NAME);
    const shape = shapeHash(rest);
    expect(review).toMatchObject({ verdict: 'draw', by: 'agent', hashes: { shape } });
    expect(comparison!.hashes.shape).toBe(shape);
    expect(formatShapeFile(rest)).toBe(bare);
    expect((await assay(['score', '--stale'])).out).toBe('0 to score\n');
  });

  it('makes a file with no repeats version 3 as well, one with nothing found of it too', async () => {
    write(fileOf([SOUND]));
    expect(await assay(['fold', 'b14'])).toEqual({
      code: 0,
      out: `${NAME}: no repeats found, now version 3\n`,
      err: ''
    });
    const { described, review, comparison } = parseShapeFile(read(), NAME);
    expect(described).toEqual({ solids: [SOUND] });
    expect([review, comparison]).toEqual([undefined, undefined]);
  });

  it('folds a landmark that is not joined', async () => {
    write(fileOf([SOUND, ...FINS]));
    await judge('--by', 'owner');
    write({ ...parseShapeFile(read(), NAME), join: false });
    const { code, out, err } = await assay(['fold', 'b14']);
    expect(code, err).toBe(0);
    expect(out).toBe(`${NAME}: 5 solids, now 2 entries\n`);
  });

  it('refuses a version 3 file, one with a fault and one that changed meanwhile, and writes nothing', async () => {
    const refused = async (words: RegExp) => {
      const before = read();
      const { code, out, err } = await assay(['fold', 'b14']);
      expect({ code, out }).toEqual({ code: 1, out: '' });
      expect(err).toMatch(words);
      expect(read()).toBe(before);
    };
    write(fileOf([SOUND, ...FINS]));
    expect((await assay(['fold', 'b14'])).code).toBe(0);
    await refused(/3512014_b14\.json: is version 3 already/);
    write(fileOf([SOUND, ...FINS, box('wing', [0, 0, 0, 40, 2, 9])]));
    await refused(/3512014_b14\.json: .*scripts\/assay try.*\n {2}FAULT wing: /s);
    writeFileSync(join(tree, TOWERS, NAME), '{');
    await refused(/3512014_b14\.json: /);

    write(fileOf([SOUND, ...FINS]));
    const edited = formatShapeFile(fileOf([SOUND, ...FINS.slice(1)]));
    const { code, err } = await saidOfEdited(['fold', 'b14'], edited);
    expect(code).toBe(1);
    expect(err).toMatch(/3512014_b14\.json: changed while it was folded, so nothing is written/);
    expect(read()).toBe(edited);
  });

  it('makes a version 3 file with new', async () => {
    rmSync(join(tree, TOWERS, NAME), { force: true });
    expect((await assay(['new', 'b14'])).code).toBe(0);
    const { format, described } = parseShapeFile(read(), NAME);
    expect(format).toBe('sfh-shape/3');
    expect(described!.solids).toMatchObject([{ name: 'tower' }]);
    const { code, out } = await assay(['try', 'b14']);
    expect(code, out).toBe(0);
    expect(out.split('\n')[0]).toBe('1 solid from 1 entry');
  });

  it('answers beside a pipe and a device in the folder of shape files', async () => {
    write(fileOf([SOUND]));
    const odd = ['0000001_zz.json', '0000002_zero.json'].map((name) => join(tree, TOWERS, name));
    execFileSync('mkfifo', [odd[0]]);
    symlinkSync('/dev/zero', odd[1]);
    try {
      const { code, out, err } = await assay(['try', 'b14']);
      expect(code, err).toBe(0);
      expect(out).toMatch(/^check: ok$/m);
    } finally {
      for (const path of odd) rmSync(path);
    }
  });

  describe('review', () => {
    /** A block on the box that the points do not have, and a part of the box left out. */
    const APART = [
      box('box', [-HALF_M, -HALF_M, 0, HALF_M, HALF_M, TOP_M]),
      box('block', [-3, -3, TOP_M, 1, 3, TOP_M + 4])
    ];
    const packets = (name: string): string => join(tree, 'packets', name);
    const review = (...words: string[]) => assay(['review', ...words, '--work', 'packets']);
    const textOf = (name: string): string =>
      readFileSync(join(packets(name), 'review.txt'), 'utf8');
    const packetOf = (name: string): Packet =>
      JSON.parse(readFileSync(join(packets(name), 'review.json'), 'utf8')) as Packet;

    it('makes a packet: the pictures, the patches and the hashes, and leaves the shape file alone', async () => {
      const guesses = [{ what: 'the block', why: 'no source tells of it' }];
      const outside = [{ part: 'block', why: 'a made reason' }];
      write(fileOf(APART, { guesses, outside }));
      const before = read();
      // of an earlier review, with more places
      mkdirSync(packets('b14'), { recursive: true });
      writeFileSync(join(packets('b14'), 'patch-7-survey.png'), 'old');
      writeFileSync(join(packets('b14'), 'notes.txt'), "not the tool's");
      const { code, out, err } = await review('b14');
      expect(code, err).toBe(0);
      expect(out).toBe(`review: ${packets('b14')}\n`);
      expect(readdirSync(packets('b14')).sort()).toEqual([
        'notes.txt',
        'patch-1-aerial.png',
        'patch-1-survey.png',
        'photo-2023.png',
        'review.json',
        'review.txt',
        'round.png',
        'sheet.png',
        'street.png'
      ]);
      expect(read()).toBe(before);

      const packet = packetOf('b14');
      const hash = expect.stringMatching(/^[0-9a-f]{64}$/);
      expect(packet).toMatchObject({
        bid: 'b14',
        evidence: 'lidar',
        hashes: { shape: hash, outside: hash, points: hash },
        walls_off: [],
        shared: []
      });
      expect(packet.patches).toEqual([
        {
          kind: 'extra',
          narrow: false,
          // by cells whose middle is the block's
          areaM2: 22,
          surveyTopM: 20,
          modelTopM: 24,
          bounds: [-3, -3, 1, 3].map((along) => expect.closeTo(along, 0)),
          asked: false,
          excused: false
        }
      ]);
      const text = textOf('b14');
      const order = [
        /^1 {2}EXTRA .*points 20\.0, model 24\.0/m,
        /^by side.*\+x \+0\.0/m,
        /^Nothing told of a wall does not mean that it is right/m,
        /^block: a made reason/m,
        /^the block: no source tells of it/m,
        /no 2025 photo/
      ].map((line) => text.search(line));
      expect(order, text).not.toContain(-1);
      expect(order.slice(0, 5)).toEqual(order.slice(0, 5).toSorted((a, b) => a - b));
      const open =
        /^Which of the two the map draws is open, .*scripts\/assay score b14 settles it$/m;
      expect(text).toMatch(open);
      expect(text.replace(open, '')).not.toMatch(/error|scripts\/assay|plain shape is/i);
    });

    it('says which shape the map draws, and not under a name', async () => {
      write(fileOf([SOUND]));
      expect((await assay(['score', 'b14'])).out).toMatch(/; plain .*; draws the model: /);
      expect((await review('b14')).code).toBe(0);
      const told =
        'The map draws the model: the model is closer to the points than the plain shape';
      expect(textOf('b14').split('\n')).toContain(told);
      expect((await review('b14', '--as', 'case-10')).code).toBe(0);
      expect(textOf('case-10')).not.toMatch(/map draws/);
    });

    it('puts the name of --as on the packet and the id nowhere in review.txt', async () => {
      const sources = ['LiDAR', 'a plan of b14 on lot 3512014'];
      const guesses = [{ what: 'the door of Four Winds Hall', why: 'b14 has it on lot 3512014' }];
      const name = { text: 'Four Winds Hall', source: 'a plan' };
      write(fileOf([SOUND], { sources, guesses, name }));
      expect((await review('b14', '--as', 'case-07')).code).toBe(0);
      expect(textOf('case-07')).toMatch(/^REVIEW of case-07$/m);
      expect(textOf('case-07')).toContain('the door of case-07: case-07 has it on lot case-07');
      expect(textOf('case-07')).not.toMatch(/b14|3512014|Four Winds|plan/);
      expect(packetOf('case-07').bid).toBe('b14');
      const [named, plain] = [packets('case-07'), packets('b14')];
      expect((await review('b14')).code).toBe(0);
      for (const picture of ['sheet', 'street', 'round', 'photo-2023'])
        expect(readFileSync(join(named, `${picture}.png`))).not.toEqual(
          readFileSync(join(plain, `${picture}.png`))
        );
      const two = await review('b14', 'b10', '--as', 'case-08');
      expect(two).toMatchObject({ code: 2, out: '' });
      expect(two.err).toMatch(/--as names one building/);
    });

    it('refuses a shape with a fault, exit 1, and makes no packet: scripts/assay try says why', async () => {
      write(fileOf([SOUND, box('wing', [0, 0, 0, 40, 2, 9])]));
      const { code, out, err } = await review('b14', '--as', 'faulty');
      expect([code, out]).toEqual([1, '']);
      expect(err).toMatch(/3512014_b14\.json: .*fault.*scripts\/assay try b14 says why/);
      expect(existsSync(packets('faulty'))).toBe(false);
    });

    it('goes on after a building that fails, names it and exits 1', async () => {
      write(fileOf([SOUND]));
      rmSync(packets('b14'), { recursive: true, force: true });
      const { code, out, err } = await review('b10', 'b14');
      expect(code).toBe(1);
      expect(err).toMatch(/^b10 has no shape file/m);
      expect(out).toBe(`review: ${packets('b14')}\n`);
      expect(existsSync(join(packets('b14'), 'review.json'))).toBe(true);
    });

    it('names a packet whose text cannot be written, goes on and exits 1', async () => {
      const beside = '3512010_b10.json';
      write(fileOf([SOUND]));
      const frame = { crs: 'EPSG:7131', origin: wide.origin, angle: 0 } as const;
      const over = { bid: 'b10', lots: ['3512010', '3512011'], frame };
      write(fileOf([box('box', [-5, -10, 0, 5, 10, 24])], over), beside);
      rmSync(packets('b14'), { recursive: true, force: true });
      // a folder of that name is not the packet's own, so it stays in the way
      mkdirSync(join(packets('b14'), 'review.txt'), { recursive: true });
      try {
        const { code, out, err } = await review('b14', 'b10');
        expect(code, err).toBe(1);
        expect(err).toMatch(/^b14: .*review\.txt: /m);
        expect(out).toBe(`review: ${packets('b10')}\n`);
        expect(existsSync(join(packets('b14'), 'review.json'))).toBe(false);
        expect((await review('b14')).code).toBe(1);
      } finally {
        rmSync(join(tree, TOWERS, beside));
        rmSync(packets('b14'), { recursive: true });
      }
    });

    it('says "no survey evidence (LiDAR)" and exits 2 for a building with no points', async () => {
      const name = '3512001_b01.json';
      const frame = { crs: 'EPSG:7131', origin: far.origin, angle: 0 } as const;
      const small = box('box', [-1, -1, 0, 1, 1, 6]);
      write(fileOf([small], { bid: 'b01', lots: ['3512001'], frame }), name);
      try {
        const { code, out, err } = await review('b01');
        expect([code, out], err).toEqual([2, '']);
        expect(err).toBe('b01: no survey evidence (LiDAR)\n');
      } finally {
        rmSync(join(tree, TOWERS, name));
      }
    });

    it("tells the ground that a neighbour's shape stands on too", async () => {
      write(fileOf([SOUND]));
      const beside = '3512013_b13.json';
      const over = { bid: 'b13', lots: ['3512013'] };
      write(fileOf([box('house', [2, -3, 0, 9, 3, 8])], over), beside);
      try {
        expect((await review('b14')).code).toBe(0);
        expect(packetOf('b14').shared).toEqual([
          {
            bid: 'b13',
            file: beside,
            areaM2: 6,
            widthM: 1,
            bounds: [2, -3, 3, 3],
            z: [0, expect.closeTo(7.4, 1)]
          }
        ]);
        expect(textOf('b14')).toMatch(/^b13 \(3512013_b13\.json\): 6\.0 m2, 1\.0 m wide/m);
        expect((await review('b14', '--as', 'case-09')).code).toBe(0);
        expect(textOf('case-09')).toMatch(/^neighbour 1: 6\.0 m2, 1\.0 m wide/m);
        expect(textOf('case-09')).not.toMatch(/b13|3512013/);
      } finally {
        rmSync(join(tree, TOWERS, beside));
      }
    });
  });

  describe('score', () => {
    const inFile = () => parseShapeFile(read(), NAME).comparison;
    const HASH = expect.stringMatching(/^[0-9a-f]{64}$/);

    it('writes both errors with their hashes, and moves nothing else of the file', async () => {
      write(fileOf([SOUND], { guesses: [{ what: 'the roof', why: 'no source tells of it' }] }));
      const before = read();
      const { code, out, err } = await assay(['score', 'b14']);
      expect(code, err).toBe(0);
      expect(out).toMatch(/^3512014_b14\.json: .*all points count.*; draws the model: /m);
      const comparison = inFile()!;
      expect(comparison).toEqual({
        hashes: { shape: HASH, today: HASH, points: HASH, trees: HASH },
        points: expect.any(Number),
        trees: null,
        today: {
          wallM: expect.any(Number),
          roofM: expect.any(Number),
          triangles: expect.any(Number)
        },
        model: { wallM: expect.any(Number), roofM: expect.any(Number), triangles: 12 }
      });
      expect(comparison.model.roofM).toBeLessThan(0.1);
      expect(comparison.points).toBeGreaterThan(5000);
      const without = { ...parseShapeFile(read(), NAME), comparison: undefined };
      expect(formatShapeFile(without)).toBe(before);
    });

    it('--stale scores what changed and nothing else, and --dry-run writes nothing', async () => {
      write(fileOf([SOUND]));
      const before = read();
      const dry = await assay(['score', '--all', '--dry-run']);
      expect(dry.code, dry.err).toBe(0);
      expect(dry.out).toMatch(/^1 to score$/m);
      expect(dry.out).toMatch(/draws the model: /);
      expect(read()).toBe(before);

      const first = await assay(['score', '--stale']);
      expect(first.out).toMatch(/^3512014_b14\.json: not scored$/m);
      expect(first.out).toMatch(/^1 to score$/m);
      expect(await assay(['score', '--stale'])).toEqual({ code: 0, out: '0 to score\n', err: '' });
      const scored = parseShapeFile(read(), NAME);
      write({ ...scored, guesses: [{ what: 'a', why: 'b' }] });
      const changed = await assay(['score', '--stale', 'b14']);
      expect(changed.out).toMatch(/its shape/);
      expect(changed.out).toMatch(/^1 to score$/m);
    });

    it('leaves a file alone that changed while it was scored', async () => {
      write(fileOf([SOUND]));
      expect((await assay(['try', 'b14'])).code).toBe(0);
      const edited = formatShapeFile(fileOf([SOUND], { guesses: [{ what: 'a', why: 'b' }] }));
      const { code, err } = await saidOfEdited(['score', 'b14'], edited);
      expect(code).toBe(1);
      expect(err).toMatch(/3512014_b14\.json: changed while it was scored, so nothing is written/);
      expect(read()).toBe(edited);
    });

    it('names a building that cannot be scored, and scores the rest', async () => {
      write(fileOf([SOUND]));
      const others = {
        '3512006_b06.json': { bid: 'b06', lots: ['3512006'], replaces: [{ bid: 'gone' }] },
        '3512999_lost.json': { bid: 'lost', lots: ['3512999'] },
        // at the frame of b14, far off its own building
        '3512010_b10.json': { bid: 'b10', lots: ['3512010'] }
      };
      for (const [name, over] of Object.entries(others)) write(fileOf([SOUND], over), name);
      writeFileSync(join(tree, TOWERS, '3512001_b01.json'), '{');
      try {
        for (const which of ['--stale', '--all']) {
          const { code, err } = await assay(['score', which]);
          expect(code).toBe(1);
          expect(err).toMatch(/^3512001_b01\.json: /m);
          expect(err).toMatch(/^3512006_b06\.json: .*replaces gone/m);
          expect(err).toMatch(/^3512999_lost\.json: .*no building/m);
          expect(err).toMatch(/^3512010_b10\.json: .*/m);
          expect(inFile()).toBeDefined();
        }
      } finally {
        for (const name of [...Object.keys(others), '3512001_b01.json'])
          rmSync(join(tree, TOWERS, name));
      }
    });

    it('--stale says so of a building with no file', async () => {
      const { code, out, err } = await assay(['score', '--stale', 'b10']);
      expect(code).toBe(2);
      expect(err).toMatch(/b10 has no shape file/);
      expect(out).not.toMatch(/to score/);
    });

    describe('with trees', () => {
      /** One half too high, and the other so low that the points over it may be a tree's. */
      const HALVES = [
        box('high', [-3, -3, 0, 0, 3, TOP_M + 4]),
        box('low', [0, -3, 0, 3, 3, TOP_M - 6])
      ];
      const inPacket = () => join(tree, 'trees/b14/review.json');
      /** Reviews the halves and scores them; `edit` changes what the packet says of the low one. */
      const judged = async (edit: (missing: Record<string, unknown>) => void) => {
        write(fileOf(HALVES));
        await assay(['review', 'b14', '--work', 'trees']);
        const packet = JSON.parse(readFileSync(inPacket(), 'utf8')) as Packet;
        edit(packet.patches.find(({ kind }) => kind === 'missing')!);
        writeFileSync(inPacket(), JSON.stringify(packet));
        const why = ['--why', '-- a made reason'];
        const said = await assay(['verdict', 'b14', 'unsure', ...why, '--work', 'trees']);
        expect(said.code, said.err).toBe(0);
        const before = read();
        return { said, before, scored: await assay(['score', 'b14']) };
      };
      const named = (what: string) => ({ excused: true, named: { what, share: 0.9 } });

      it('leaves out the points of a place that the review excuses as a tree, for both', async () => {
        const all = await judged((missing) => Object.assign(missing, named('bridge_or_freeway')));
        expect(all.scored.code, all.scored.err).toBe(0);
        expect(all.scored.out).toContain('all points count: its review excuses no tree');
        const counted = inFile()!;
        expect(counted.trees).toBeNull();

        const { before, scored } = await judged((missing) => Object.assign(missing, named('tree')));
        expect(scored.code, scored.err).toBe(0);
        expect(scored.out).toMatch(/ [1-9]\d* more left out as trees at 1 place /);
        const left = inFile()!;
        expect(left.trees).toEqual({ places: 1, points: expect.any(Number) });
        expect(left.points).toBeLessThan(counted.points);
        expect(left.model.roofM).toBeLessThan(counted.model.roofM);
        expect(left.today).not.toEqual(counted.today);
        // the review is as it was, and what it says of the trees is part of what was compared
        const without = { ...parseShapeFile(read(), NAME), comparison: undefined };
        expect(formatShapeFile(without)).toBe(before);
        expect((await assay(['score', '--stale'])).out).toBe('0 to score\n');
        write({ ...parseShapeFile(read(), NAME), review: undefined });
        const stale = await assay(['score', '--stale', '--why']);
        expect(stale.out).toMatch(/b14\.json: scored before a change of the trees that its review/);
      });

      it('counts all points when the review is old', async () => {
        await judged((missing) => Object.assign(missing, named('tree')));
        write({ ...parseShapeFile(read(), NAME), outside: [{ part: 'low', why: 'x' }] });
        const { code, out } = await assay(['score', 'b14']);
        expect([code, inFile()!.trees]).toEqual([0, null]);
        expect(out).toContain('all points count: its review is old');
      });

      it('fails on a tree that is not where the review has it, and writes nothing', async () => {
        const { before, scored } = await judged((missing) =>
          Object.assign(missing, named('tree'), { bounds: [10, 10, 13, 16] })
        );
        expect(scored).toMatchObject({ code: 1, out: '' });
        expect(scored.err).toMatch(/tree of .* m2 at x 10 to 13, y 10 to 16.*show no such place/);
        expect(read()).toBe(before);
      });

      it('has the verdict say that nobody asked about a place', async () => {
        const { said } = await judged(() => {});
        expect(said.out).toMatch(/2 unexplained; 1 of them not asked about: /);
      });
    });
  });

  describe('verdict', () => {
    /** A block too much on one half of the box, and the other half too low. */
    const TWO_APART = [
      box('high', [-3, -3, 0, 0, 3, TOP_M + 4]),
      box('low', [0, -3, 0, 3, 3, TOP_M - 6])
    ];
    const FOLDER = 'judged';
    const packetFile = (): string => join(tree, FOLDER, 'b14/review.json');
    const review = () => assay(['review', 'b14', '--work', FOLDER]);
    const verdict = (...words: string[]) => assay(['verdict', 'b14', ...words, '--work', FOLDER]);
    const reviewIn = (text: string) => parseShapeFile(text, NAME).review;
    const editPacket = (edit: (packet: Packet & { hashes: Record<string, string> }) => void) => {
      const packet = JSON.parse(readFileSync(packetFile(), 'utf8'));
      edit(packet);
      writeFileSync(packetFile(), JSON.stringify(packet));
    };

    it('writes the verdict with the excused and the unexplained patches, and moves nothing else of the file', async () => {
      write(fileOf(TWO_APART, { guesses: [{ what: 'the roof', why: 'no source tells of it' }] }));
      const before = read();
      // without a key the place where the points are the higher is not asked about
      expect((await review()).code).toBe(2);
      const named = { what: 'tree', share: 0.9 };
      let hashes = {};
      let [missing, extra]: Record<string, unknown>[] = [];
      editPacket((packet) => {
        hashes = packet.hashes;
        [missing, extra] = ['missing', 'extra'].map((kind) =>
          packet.patches.find((patch) => patch.kind === kind)!
        );
        Object.assign(missing, { excused: true, named });
      });
      const said = await verdict('fix', '--why', 'the high half is 4 m too high');
      expect(said.code, said.err).toBe(0);
      expect(said.out).toMatch(
        /^3512014_b14\.json: fix by agent, \d{4}-\d\d-\d\d: 1 place excused, 1 unexplained\n$/
      );
      const after = read();
      const kept = ({ kind, areaM2, bounds }: Record<string, unknown>) => ({
        kind,
        areaM2,
        bounds
      });
      expect(reviewIn(after)).toEqual({
        verdict: 'fix',
        by: 'agent',
        date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        why: 'the high half is 4 m too high',
        evidence: 'lidar',
        excused: [{ ...kept(missing), named }],
        unexplained: [kept(extra)],
        hashes
      });
      expect(formatShapeFile({ ...parseShapeFile(after, NAME), review: undefined })).toBe(before);

      // the packet's own folder may be given too, and the same is written again
      const own = ['--work', join(FOLDER, 'b14')];
      const why = ['--why', 'the high half is 4 m too high'];
      expect((await assay(['verdict', '3512014', 'fix', ...why, ...own])).code).toBe(0);
      expect(read()).toBe(after);
    });

    it('refuses when the shape, outside or the points changed since the review, and writes nothing', async () => {
      const part = { part: 'box', why: 'a made reason' };
      for (const [file, moved] of [
        [fileOf([box('box', [-3, -3, 0, 3, 3, TOP_M - 1])]), 'the shape'],
        [fileOf([SOUND], { outside: [part] }), 'its parts outside'],
        [fileOf([SOUND]), 'the points']
      ] as const) {
        write(fileOf([SOUND]));
        expect((await review()).code).toBe(0);
        write(file);
        if (moved === 'the points') editPacket((packet) => (packet.hashes.points = '0'.repeat(64)));
        const before = read();
        const { code, out, err } = await verdict('draw', '--why', 'it is the building');
        expect([code, out], err).toEqual([1, '']);
        expect(err).toContain(`${NAME}: changed since the review: ${moved}`);
        expect(err).toContain('scripts/assay review b14');
        expect(read()).toBe(before);
      }
    });

    it('refuses without a review.json: run scripts/assay review first', async () => {
      write(fileOf([SOUND]));
      const before = read();
      const why = ['--why', 'it is the building'];
      for (const work of [['--work', 'nowhere'], []]) {
        const { code, out, err } = await assay(['verdict', 'b14', 'draw', ...why, ...work]);
        expect([code, out]).toEqual([2, '']);
        expect(err).toMatch(/no review\.json in .*: run scripts\/assay review b14 first/);
      }
      expect(read()).toBe(before);
    });

    it('refuses the packet of another building, and one whose answers are a stand-in’s', async () => {
      write(fileOf([SOUND]));
      const before = read();
      expect((await review()).code).toBe(0);
      editPacket((packet) => Object.assign(packet, { standIn: true }));
      const standIn = await verdict('draw', '--why', 'it is the building');
      expect(standIn).toMatchObject({ code: 2, out: '' });
      expect(standIn.err).toMatch(/stand-in/);
      editPacket((packet) => Object.assign(packet, { standIn: undefined, bid: 'b10' }));
      const { code, out, err } = await verdict('draw', '--why', 'it is the building');
      expect([code, out]).toEqual([2, '']);
      expect(err).toMatch(/the packet is of b10, not of b14/);
      expect(read()).toBe(before);
    });

    it('refuses without a why, or with a verdict that is none of the four, exit 2', async () => {
      write(fileOf([SOUND]));
      expect((await review()).code).toBe(0);
      const before = read();
      for (const [words, said] of [
        [['draw'], 'verdict wants --why'],
        [['draw', '--why', ' '], '--why wants'],
        [['good', '--why', 'x'], 'verdict wants one of draw, fix, unsure, worse, not good'],
        [['draw', '--why', 'x', '--by', 'me'], '--by wants owner, not me']
      ] as const) {
        const refused = await verdict(...words);
        expect(refused, words.join(' ')).toMatchObject({ code: 2, out: '' });
        expect(refused.err).toContain(said);
      }
      expect(read()).toBe(before);
    });

    it('keeps an owner’s verdict that is in date from an agent’s, exit 1', async () => {
      write(fileOf([SOUND]));
      expect((await review()).code).toBe(0);
      const owner = await verdict('draw', '--by', 'owner', '--why', 'it is the building');
      expect(owner.code, owner.err).toBe(0);
      const before = read();
      expect(reviewIn(before)).toMatchObject({ verdict: 'draw', by: 'owner' });
      const agent = await verdict('worse', '--why', 'it is not');
      expect(agent).toMatchObject({ code: 1, out: '' });
      expect(agent.err).toMatch(/3512014_b14\.json: the owner said draw on /);
      expect(read()).toBe(before);
      expect((await verdict('fix', '--by', 'owner', '--why', 'a door')).code).toBe(0);
      expect(reviewIn(read())).toMatchObject({ verdict: 'fix', by: 'owner' });

      // the owner judged another shape than the one that is there now
      const old = { ...reviewIn(read())! };
      write(fileOf([box('box', [-3, -3, 0, 3, 3, TOP_M - 1])], { review: old }));
      expect((await review()).code).toBe(0);
      expect((await verdict('draw', '--why', 'made again')).code).toBe(0);
      expect(reviewIn(read())).toMatchObject({ verdict: 'draw', by: 'agent' });
    });
  });

  it('says what is wrong with words it cannot take', async () => {
    for (const [words, code, said] of [
      [['try', '9999999'], 2, 'no building or lot 9999999'],
      [['list', '9999999'], 2, 'no building or lot 9999999'],
      [['try', 'b10'], 2, 'b10 has no shape file'],
      [['fold', 'b10'], 2, 'b10 has no shape file'],
      [['carve', 'b14'], 2, 'usage: scripts/assay'],
      [['score', 'b14', '--fix'], 2, 'score does not take --fix'],
      [['profile', 'b14', '--work'], 2, '--work wants a folder']
    ] as const) {
      const refused = await assay([...words]);
      expect(refused, words.join(' ')).toMatchObject({ code, out: '' });
      expect(refused.err).toContain(said);
    }
  });

  it('prints the help of ask as an answer, not an error', async () => {
    const { code, out, err } = await assay(['ask', '--help']);
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(out).toMatch(/neighboursHighest/);
  });
});
