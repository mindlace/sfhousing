// `npm run pipeline -- towers`: on the mini fixture with a fake Python, and the join of a shape's
// solids. The Python project's own suite runs last, tagged `tools`: it skips when uv is absent.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ringArea } from '../../src/lib/solids/rings';
import { NOT_TOWERS, towersToModel } from '../assayer/buildings';
import { openDuck } from '../lib/duck';
import { which, type RunResult } from '../lib/exec';
import { LIDAR_PROJECT } from '../lib/lidar/python';
import { concatSolids, joinSolids } from '../lib/towers/join';
import { TOWERS_PROJECT, TOWERS_VENV, towersRun } from '../lib/towers/python';
import {
  formatShapeFile,
  parseShapeFile,
  shapeHash,
  type Point2,
  type Shape,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { openEdges, volume } from '../lib/towers/surface';
import { towersCommand, type TowerRequest } from '../steps/towers';
import { MINI } from './helpers';
import { drums } from './tower-meshes';

const folders: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-towers-'));
  folders.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const DRAFT = { angle: 12.3, topM: 58.4, bounds: [-6.1, -7.2, 6.3, 7.4] };

/** What the fake Python measures, the shape better than today's. */
const MEASURED = {
  points: 5000,
  pastSupportM: null as number | null,
  pastSilentShare: null as number | null,
  versions: {
    today: { wallM: 1 as number | null, roofM: 1 as number | null, triangles: 12 },
    model: { wallM: 0.3 as number | null, roofM: 0.3, triangles: 12 }
  }
};

/** Runs the command on the mini fixture; its Python only notes what it was asked, and scores. */
async function towers(
  args: string[],
  o: {
    towersDir?: string;
    workDir?: string;
    measured?: typeof MEASURED;
    /** Runs while the scores are measured. */
    meanwhile?: () => void;
  } = {}
) {
  const towersDir = o.towersDir ?? folder();
  const workDir = o.workDir ?? folder();
  const [out, err]: string[][] = [[], []];
  const asked: string[][] = [];
  const code = await towersCommand({
    args,
    workDir,
    lockPath: join(MINI, 'sources.lock.json'),
    rawDir: join(MINI, 'raw'),
    byName: true,
    repoRoot: process.cwd(),
    fixture: true,
    towersDir,
    eptDir: '/ept',
    python: async (asks: string[]): Promise<RunResult> => {
      asked.push(asks);
      const scores = asks.indexOf('--scores');
      if (scores >= 0) o.meanwhile?.();
      if (scores >= 0) writeFileSync(asks[scores + 1], JSON.stringify(o.measured ?? MEASURED));
      return { code: 0, stdout: asks.includes('angle') ? JSON.stringify(DRAFT) : '', stderr: '' };
    },
    out: (line) => out.push(line),
    err: (line) => err.push(line)
  });
  return { code, out: out.join('\n'), err: err.join('\n'), asked, towersDir, workDir };
}

const box = (...sides: [number, number, number, number, number, number]): ShapeSolid => ({
  name: `box ${sides.join(' ')}`,
  box: sides
});
const meshesOf = (...solids: ShapeSolid[]): LocalMesh[] =>
  solidMeshes({ solids }).map((s) => s.mesh);

const fileOf = (bid: string, lots: string[], shape: Shape): ShapeFile => ({
  format: 'sfh-shape/2',
  bid,
  lots,
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
  pastFootprintM: 0,
  shape
});

function writeFile(dir: string, file: ShapeFile): void {
  writeFileSync(join(dir, `${file.lots[0]}_${file.bid}.json`), formatShapeFile(file));
}

function readRequest(workDir: string, bid: string) {
  const request = JSON.parse(readFileSync(join(workDir, bid, 'request.json'), 'utf8'));
  const mesh = (name: string): Float64Array => {
    const bytes = readFileSync(join(workDir, bid, request.meshes[name]));
    return new Float64Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  };
  return { request: request as TowerRequest, mesh };
}

describe('the request', () => {
  it('writes the request with the building, its neighbours and today', async () => {
    const { code, asked, workDir } = await towers(['profile', '3512014', '--step', '3']);
    expect(code).toBe(0);
    const { request, mesh } = readRequest(workDir, 'b14');
    expect(request.bid).toBe('b14');
    expect(request.groundM).toBe(29.59);
    expect(request.shift[0]).toBe(0.899);
    expect(request.frame.angle).toBe(12.3);
    expect(request.neighbours.length).toBeGreaterThan(0);
    expect(request.neighbours.map((n) => n.bid)).not.toContain(request.bid);
    expect(request.neighbours.every((n) => n.topM > 0 && n.rings.length > 0)).toBe(true);
    expect(Object.keys(request.meshes)).toEqual(['today']);
    const todayTriangles = mesh('today');
    expect(todayTriangles.length).toBeGreaterThan(0);
    expect(todayTriangles.length % 9).toBe(0);
    // in the file's frame: about its origin, from the ground to today's height
    const heights = todayTriangles.filter((_, i) => i % 3 === 2);
    expect([Math.min(...heights), Math.max(...heights)]).toEqual([0, 60]);
    expect(Math.max(...todayTriangles.map((v, i) => (i % 3 === 2 ? 0 : Math.abs(v))))).toBeLessThan(
      20
    );
    // wound outward, as the shape files' meshes are
    const indices = Uint32Array.from({ length: todayTriangles.length / 3 }, (_, i) => i);
    const today = { positions: todayTriangles, indices, groups: new Uint32Array() };
    expect(volume(today)).toBeGreaterThan(1000);
    expect(asked.map((a) => a[2])).toEqual(['sfh_towers.cli', 'sfh_towers.cli']);
    expect(asked.map((a) => a[3])).toEqual(['angle', 'profile']);
    expect(asked[1].slice(4)).toEqual([
      '--request',
      join(workDir, 'b14', 'request.json'),
      '--cache',
      '/ept',
      '--step',
      '3'
    ]);
  });

  it('works the frame out once, and takes it from the shape file when there is one', async () => {
    const first = await towers(['profile', 'b14']);
    const again = await towers(['profile', 'b14'], first);
    expect(again.asked.map((a) => a[3])).toEqual(['profile']);
    const file = fileOf('b14', ['3512014'], { solids: [box(0, 0, 0, 5, 5, 5)] });
    writeFile(first.towersDir, { ...file, frame: { ...file.frame, angle: -7.5 } });
    const own = await towers(['score', 'b14', '--dry-run'], first);
    const { request, mesh } = readRequest(own.workDir, 'b14');
    expect(own.asked.map((a) => a[3])).toEqual(['score']);
    expect(request.frame).toEqual({ crs: 'EPSG:7131', origin: [0, 0], angle: -7.5 });
    expect(Object.keys(request.meshes)).toEqual(['today', 'model']);
    expect(mesh('model')).toHaveLength(12 * 9);
  });

  it('counts the ground of a building the file replaces as its own, not as a neighbour', async () => {
    const first = await towers(['profile', 'b14']);
    const before = readRequest(first.workDir, 'b14').request;
    const { bid, rings } = before.neighbours[0];
    const [origin] = rings[0];
    const onNeighbour = fileOf('b14', ['3512014'], { solids: [box(-0.2, -0.2, 0, 0.2, 0.2, 5)] });
    const file: ShapeFile = { ...onNeighbour, frame: { ...onNeighbour.frame, origin } };
    writeFile(first.towersDir, file);
    expect((await towers(['check', 'b14'], first)).out).toMatch(/past the footprint/);
    writeFile(first.towersDir, { ...file, replaces: [{ bid }] });
    expect((await towers(['check', 'b14'], first)).out).not.toMatch(/past the footprint/);
    await towers(['look', 'b14'], first);
    const { request } = readRequest(first.workDir, 'b14');
    expect(request.neighbours.map((n) => n.bid)).toEqual(
      before.neighbours.slice(1).map((n) => n.bid)
    );
    const area = (ringsOfOne: [number, number][][]) =>
      Math.abs(ringsOfOne.reduce((sum, ring) => sum + ringArea(ring), 0));
    expect(area(request.footprint)).toBeCloseTo(area(before.footprint) + area(rings), 0);
  });

  it('stops when a building the file replaces is not in the data', async () => {
    const towersDir = folder();
    const file = fileOf('b14', ['3512014'], { solids: [box(0, 0, 0, 5, 5, 5)] });
    writeFile(towersDir, { ...file, replaces: [{ bid: 'gone' }] });
    const { code, err } = await towers(['check', 'b14'], { towersDir });
    expect(code).toBe(1);
    expect(err).toMatch(/b14 replaces gone, .*no building/);
  });

  it('takes the work folder it is given', async () => {
    const work = join(folder(), 'mine');
    const { code } = await towers(['walls', 'b14', '3', '9', '--work', work]);
    expect(code).toBe(0);
    // each written under another name first, and none of those left
    expect(readdirSync(work).sort()).toEqual([
      'draft-request.json',
      'draft.json',
      'request.json',
      'today.bin'
    ]);
  });
});

describe('finding a building', () => {
  it('names both buildings when a lot has two towers', async () => {
    const towersDir = folder();
    for (const bid of ['b06', 'besri'])
      writeFile(towersDir, fileOf(bid, ['3512006'], { solids: [box(0, 0, 0, 5, 5, 5)] }));
    const { code, err, asked } = await towers(['profile', '3512006'], { towersDir });
    expect(code).toBe(2);
    expect(err).toMatch(/b06.*besri/s);
    expect(asked).toEqual([]);
  });

  it('takes the only tower of a lot, and lists what stands on one', async () => {
    const towersDir = folder();
    writeFile(towersDir, fileOf('b06', ['3512006'], { solids: [box(0, 0, 0, 5, 5, 5)] }));
    const { workDir } = await towers(['profile', '3512006'], { towersDir });
    expect(existsSync(join(workDir, 'b06', 'request.json'))).toBe(true);
    const { code, out } = await towers(['list', '3512006'], { towersDir });
    expect(code).toBe(0);
    expect(out).toMatch(/b06.*3512006_b06\.json.*besri.*no file/s);
  });

  it.each([
    [['profile', '9999999'], /no building or lot 9999999/],
    [['profile'], /Usage/],
    [['carve', 'b14'], /Usage/],
    [['check', 'b14', '--fix'], /--fix/],
    [['list', '--fix'], /Usage/],
    [['list', '3512006', '--json'], /--json/],
    [['score'], /Usage/],
    [['score', '--dry-run'], /Usage/],
    [['score', 'b14', '--all'], /Usage/],
    [['score', 'b14', '--fix'], /--fix/],
    [['score', 'b14', '--version', 'plain'], /--version/],
    [['profile', 'b14', '--work'], /--work/]
  ])('%j is refused', async (args, message) => {
    const { code, err } = await towers(args);
    expect(code).toBe(2);
    expect(err).toMatch(message);
  });
});

describe('the towers still to model', () => {
  const LOW = '81e1d92b-4985-4694-a4b4-8a1877952edd';

  it('lists what is 60 m tall, or sliced and 40 m, and has no file, the tallest first', async () => {
    const db = await openDuck();
    try {
      await db.run(`
        CREATE TABLE bx_roofs AS SELECT * FROM (VALUES
          ('mid', true), ('tall', true), ('twin', true), ('low', true), ('slab', false),
          ('sixty', false), ('under', false), ('unsliced', false),
          ('modelled', true), ('replaced', true), ('${LOW}', true)) t(bid, sliced);
        CREATE TABLE render_pieces AS SELECT * FROM (VALUES
          ('mid', '0002', 40.0), ('mid', '0001', 12.0), ('mid', NULL, 12.0),
          ('tall', '0003', 90.5), ('twin', '0004', 40.0), ('low', '0005', 39.9),
          ('slab', '0006', 80.0), ('sixty', '0009', 60.0), ('under', '0010', 59.9),
          ('unread', '0011', 70.0), ('unsliced', '0007', 85.0), ('modelled', '0007', 200.0), ('replaced', '0007', 60.0),
          ('${LOW}', '0008', 147.0)) t(bid, parcel_id, height_m);
        CREATE TABLE buildings AS
        SELECT DISTINCT bid, ST_MakeEnvelope(0, 0, 20, 30.04) AS geom FROM render_pieces`);
      const file = fileOf('modelled', ['0007'], { solids: [box(0, 0, 0, 5, 5, 5)] });
      const files = new Map([
        ['modelled', { ...file, replaces: [{ bid: 'replaced' }, { bid: 'unsliced' }] }]
      ]);
      expect(await towersToModel(db, files)).toEqual([
        { bid: 'tall', lots: ['0003'], heightM: 90.5, areaM2: 601 },
        { bid: 'slab', lots: ['0006'], heightM: 80, areaM2: 601 },
        // the boxes have no roof for it
        { bid: 'unread', lots: ['0011'], heightM: 70, areaM2: 601 },
        { bid: 'sixty', lots: ['0009'], heightM: 60, areaM2: 601 },
        { bid: 'mid', lots: ['0001', '0002'], heightM: 40, areaM2: 601 },
        { bid: 'twin', lots: ['0004'], heightM: 40, areaM2: 601 }
      ]);
    } finally {
      db.close();
    }
  });

  it('gives a building left out a reason', () => {
    expect([...NOT_TOWERS.keys()]).toContain(LOW);
    for (const why of NOT_TOWERS.values()) expect(why).toMatch(/\w{3}/);
  });

  // the mini has two buildings of 60 m: b14, not sliced, and one on a pier, on no lot
  it('prints each with its lots, size and triangles today, and how many there are', async () => {
    const { code, out } = await towers(['list']);
    expect(code).toBe(0);
    expect(out).toMatch(/^bpier {2}60\.0 m {2}\d+ m2 {2}\d+ triangles {2}lots none$/m);
    expect(out).toMatch(/^b14 {2}60\.0 m .* lots 3512014$/m);
    expect(out).toMatch(/^2 to model$/m);
    const listed = JSON.parse((await towers(['list', '--json'])).out);
    expect(listed).toEqual([
      { bid: 'b14', lots: ['3512014'], heightM: 60, areaM2: 120, triangles: 104 },
      { bid: 'bpier', lots: [], heightM: 60, areaM2: 160, triangles: 214 }
    ]);
    const towersDir = folder();
    writeFile(towersDir, fileOf('b14', ['3512014'], { solids: [box(0, 0, 0, 5, 5, 5)] }));
    writeFile(towersDir, fileOf('bpier', ['3512001'], { solids: [box(0, 0, 0, 5, 5, 5)] }));
    expect((await towers(['list'], { towersDir })).out).toBe('0 to model');
  });

  it('names a file it cannot read, takes its building as begun, and goes on', async () => {
    const towersDir = folder();
    writeFileSync(join(towersDir, '3512014_b14.json'), '{ "format": "sfh-sh');
    const first = await towers(['list'], { towersDir });
    expect(first.code).toBe(0);
    expect(first.err).toMatch(/3512014_b14\.json/);
    expect(first.out).toMatch(/^bpier .*\n1 to model$/);
    writeFileSync(join(towersDir, '3512001_bpier.json'), '');
    const second = await towers(['list'], { towersDir });
    expect(second.err).toMatch(/3512001_bpier\.json/);
    expect(second.out).toBe('0 to model');
  });
});

describe('new', () => {
  it('writes a file that reads back, with the frame and a box to start from', async () => {
    const { code, towersDir } = await towers(['new', '3512011']);
    expect(code).toBe(0);
    const name = '3512010_b10.json';
    const file = parseShapeFile(readFileSync(join(towersDir, name), 'utf8'), name);
    expect(file.lots).toEqual(['3512010', '3512011']);
    expect(file.frame.angle).toBe(12.3);
    expect(file.frame.origin.map((v) => Math.round(v * 1000) / 1000)).toEqual(file.frame.origin);
    expect(file.shape.solids).toEqual([
      { name: 'tower', levels: [{ z: 0, rect: [-6.1, -7.2, 6.3, 7.4] }, { z: 58.4 }] }
    ]);
  });

  it('new never writes over a file', async () => {
    const towersDir = folder();
    writeFile(towersDir, fileOf('b14', ['3512014'], { solids: [box(0, 0, 0, 5, 5, 5)] }));
    const before = readFileSync(join(towersDir, '3512014_b14.json'), 'utf8');
    const { code, err } = await towers(['new', 'b14'], { towersDir });
    expect(code).toBe(2);
    expect(err).toMatch(/3512014_b14\.json/);
    expect(readFileSync(join(towersDir, '3512014_b14.json'), 'utf8')).toBe(before);
  });
});

describe('score', () => {
  const NAME = '3512014_b14.json';

  /** A folder with b14's file, a box at its middle, and a way to read the file back. */
  async function withFile(change: (file: ShapeFile) => ShapeFile = (file) => file) {
    const o = { towersDir: folder(), workDir: folder() };
    await towers(['new', 'b14'], o);
    const path = join(o.towersDir, NAME);
    const read = () => parseShapeFile(readFileSync(path, 'utf8'), NAME);
    const shape: Shape = { solids: [box(-3, -3, 0, 3, 3, 20)] };
    writeFileSync(path, formatShapeFile(change({ ...read(), shape })));
    return { ...o, path, read };
  }

  it('writes the scores with their hashes and the measured distance past the footprint', async () => {
    const o = await withFile((file) => ({
      ...file,
      shape: { solids: [box(-3, -3, 0, 3, 3, 20), box(0, 0, 0, 1, 13, 9)] }
    }));
    expect(o.read().pastFootprintM).toBe(0);
    const { code, out } = await towers(['score', 'b14'], {
      ...o,
      measured: { ...MEASURED, pastSupportM: 0.4, pastSilentShare: 0.25 }
    });
    expect(code).toBe(0);
    const { scores, pastFootprintM, ...file } = o.read();
    // the canopy
    expect(pastFootprintM).toBeGreaterThan(1);
    expect(Math.round(pastFootprintM * 10) / 10).toBe(pastFootprintM);
    expect(scores).toEqual({
      hashes: {
        shape: shapeHash({ ...file, pastFootprintM }),
        today: expect.stringMatching(/^[0-9a-f]{64}$/),
        points: expect.stringMatching(/^[0-9a-f]{64}$/)
      },
      points: 5000,
      ...MEASURED.versions,
      pastFootprintM,
      pastSupportM: 0.4,
      pastSilentShare: 0.25
    });
    expect(out).toMatch(/0\.4 m from a point, 25% of them with none within 1 m/);
    expect(out).toMatch(/draws the model: /);
  });

  it('does not say that a shape is drawn whose walls no point supports', async () => {
    const o = await withFile();
    const measured = { ...MEASURED, pastSupportM: 1.4, pastSilentShare: 0.9 };
    const { out } = await towers(['score', 'b14', '--dry-run'], { ...o, measured });
    expect(out).not.toMatch(/draws the model/);
    expect(out).toMatch(
      /draws today's shape: support: its walls past the footprint are 1\.4 m from a point, 1 m at most$/m
    );
    const accept = (file: ShapeFile) => ({ ...file, accepted: 'owner, 2026-12-22' });
    const landmark = await towers(['score', 'b14', '--dry-run'], {
      ...(await withFile(accept)),
      measured
    });
    expect(landmark.out).toMatch(/draws the model: a landmark accepted/);
  });

  it('--stale scores what changed and nothing else', async () => {
    const o = await withFile();
    const first = await towers(['score', '--stale'], o);
    expect(first.out).toMatch(/^1 to score$/m);
    expect(first.out).toMatch(/3512014_b14\.json.*not scored/);
    const again = await towers(['score', '--stale'], o);
    expect(again.out).toBe('0 to score');
    expect(again.asked).toEqual([]);
    writeFileSync(o.path, formatShapeFile({ ...o.read(), guesses: [{ what: 'a', why: 'b' }] }));
    const changed = await towers(['score', '--stale', 'b14'], o);
    expect(changed.out).toMatch(/^1 to score$/m);
    expect(changed.out).toMatch(/its shape/);
    expect((await towers(['score', '--all'], o)).out).toMatch(/^1 to score$/m);
  });

  it('--dry-run prints and writes nothing', async () => {
    const o = await withFile();
    const before = readFileSync(o.path, 'utf8');
    const { code, out } = await towers(['score', 'b14', '--dry-run'], o);
    expect(code).toBe(0);
    expect(out).toMatch(/draws the model: /);
    expect(readFileSync(o.path, 'utf8')).toBe(before);
  });

  it('scores a building too low for a wall error by its roofs', async () => {
    const o = await withFile();
    const { today, model } = MEASURED.versions;
    const versions = { today: { ...today, wallM: null }, model: { ...model, wallM: null } };
    const { code, out } = await towers(['score', 'b14'], {
      ...o,
      measured: { ...MEASURED, versions }
    });
    expect(code).toBe(0);
    expect(out).toMatch(/today none \/ 1\.000, model none \/ 0\.300.*draws the model/);
    expect(o.read().scores!.model.wallM).toBeNull();
  });

  it('refuses a roof error that no point measured, naming the tower, and scores the rest', async () => {
    const o = await withFile();
    writeFile(o.towersDir, fileOf('b10', ['3512010'], { solids: [box(-3, -3, 0, 3, 3, 9)] }));
    const today = { ...MEASURED.versions.today, roofM: null };
    const before = readFileSync(o.path, 'utf8');
    const { code, err } = await towers(['score', 'b14'], {
      ...o,
      measured: { ...MEASURED, versions: { ...MEASURED.versions, today } }
    });
    expect(code).toBe(1);
    expect(err).toMatch(/3512014_b14\.json.*no point.*today's roof/);
    expect(readFileSync(o.path, 'utf8')).toBe(before);
    // b10's file stands at the frame's origin, far off its building
    const all = await towers(['score', '--all'], o);
    expect(all.code).toBe(1);
    expect(all.err).toMatch(
      /3512010_b10\.json: [\d.]+ m past its lots and footprint, 8 m at most: no score/
    );
    expect(o.read().scores).toBeDefined();
  });

  it('scores what passes the check a few centimetres over the 8 m, and refuses what does not', async () => {
    const wing = async (length: number) => {
      const part = box(0, 0, 0, 1, length, 5);
      const o = await withFile((file) => ({
        ...file,
        shape: { solids: [box(-3, -3, 0, 3, 3, 20), part] },
        outside: [{ part: part.name, why: 'the map is wrong' }]
      }));
      const check = await towers(['check', 'b14'], o);
      const score = await towers(['score', 'b14', '--dry-run'], o);
      return { check, score };
    };
    const far = await wing(40);
    expect([far.check.code, far.score.code]).toEqual([1, 1]);
    const at = await wing(23.38);
    expect(at.check.out).toMatch(/stands 8\.0\d m past the building's space/);
    expect([at.check.code, at.score.code]).toEqual([0, 0]);
  });

  it('leaves a file alone that changed while it was scored', async () => {
    const o = await withFile();
    const edited = formatShapeFile({ ...o.read(), guesses: [{ what: 'a', why: 'b' }] });
    const { code, err } = await towers(['score', 'b14'], {
      ...o,
      meanwhile: () => writeFileSync(o.path, edited)
    });
    expect(code).toBe(1);
    expect(err).toMatch(/3512014_b14\.json.*changed while/);
    expect(readFileSync(o.path, 'utf8')).toBe(edited);
  });

  it('names a tower that breaks before it is measured, and scores the rest', async () => {
    const o = await withFile();
    const other = fileOf('b06', ['3512006'], { solids: [box(0, 0, 0, 5, 5, 5)] });
    writeFile(o.towersDir, { ...other, replaces: [{ bid: 'gone' }] });
    writeFileSync(join(o.towersDir, '3512010_b10.json'), '{');
    writeFile(o.towersDir, fileOf('lost', ['3512999'], { solids: [box(0, 0, 0, 5, 5, 5)] }));
    for (const which of ['--stale', '--all']) {
      const { code, err } = await towers(['score', which], o);
      expect(code).toBe(1);
      expect(err).toMatch(/^3512006_b06\.json: .*replaces gone/m);
      expect(err).toMatch(/^3512010_b10\.json: /m);
      expect(err).toMatch(/^3512999_lost\.json: no building/m);
      expect(o.read().scores).toBeDefined();
    }
  });

  it('--stale says so of a tower with no file', async () => {
    const { code, out, err } = await towers(['score', '--stale', 'b14']);
    expect(code).toBe(2);
    expect(err).toMatch(/b14 has no shape file/);
    expect(out).not.toMatch(/to score/);
  });

  it("counts a replaced building's pieces in today's shape and its hash", async () => {
    const alone = await withFile();
    await towers(['score', 'b14'], alone);
    const before = readRequest(alone.workDir, 'b14');
    const bid = before.request.neighbours[0].bid;
    const both = await withFile((file) => ({ ...file, replaces: [{ bid }] }));
    await towers(['score', 'b14'], both);
    const today = readRequest(both.workDir, 'b14').mesh('today');
    const own = before.mesh('today');
    expect(today.length).toBeGreaterThan(own.length);
    expect(today.subarray(0, own.length)).toEqual(own);
    expect(both.read().scores!.hashes.today).not.toBe(alone.read().scores!.hashes.today);
  });

  it('needs no shape file to score today', async () => {
    const { code, asked, towersDir } = await towers(['score', 'b14']);
    expect(code).toBe(0);
    expect(asked.at(-1)![3]).toBe('score');
    expect(readdirSync(towersDir)).toEqual([]);
  });
});

describe('check', () => {
  /** `check` on b14 with the solids, in the frame `new` gives it. */
  async function checked(solids: ShapeSolid[], over: Partial<ShapeFile> = {}) {
    const towersDir = folder();
    await towers(['new', 'b14'], { towersDir });
    const path = join(towersDir, '3512014_b14.json');
    const file = parseShapeFile(readFileSync(path, 'utf8'), path);
    writeFileSync(path, formatShapeFile({ ...file, shape: { solids }, ...over }));
    return towers(['check', 'b14'], { towersDir });
  }

  it('passes a sound shape and counts its triangles', async () => {
    const { code, out } = await checked([box(-3, -3, 0, 3, 3, 20)]);
    expect(code).toBe(0);
    expect(out).toMatch(/^closed, 12 triangles of at most 25000$/m);
    expect(out).toMatch(/check: ok/);
  });

  it('holds a landmark to the limit as it is, with no word on cleaning', async () => {
    const boxes = Array.from({ length: 2100 }, (_, i) => box(-3, -3, 0, 3, 3, 3 + 0.01 * i));
    const landmark = { join: false, accepted: 'owner, 2026-12-22' } as const;
    const { code, out } = await checked(boxes, landmark);
    expect(code).toBe(1);
    expect(out).toMatch(/^closed, 25200 triangles of at most 25000$/m);
    expect(out).toMatch(/FAULT 200 triangles over the limit/);
    expect(out).toMatch(/check: 1 fault/);
    expect(out).not.toMatch(/the fewest/);
  });

  it('fails a shape with more curved walls than a mesh keeps', async () => {
    expect((await checked(drums(253))).out).not.toMatch(/curved walls/);
    const { code, out } = await checked(drums(254));
    expect(code).toBe(1);
    expect(out).toMatch(/FAULT 254 curved walls, 253 at most/);
  });

  it('fails a file that replaces a building with a file of its own, and score refuses both', async () => {
    const towersDir = folder();
    const solids = [box(-3, -10, 0, 3, 10, 7)];
    writeFile(towersDir, fileOf('b13', ['3512013'], { solids }));
    const replaces = [{ bid: 'b13', alsoOn: ['3512013'] }];
    writeFile(towersDir, { ...fileOf('b14', ['3512014'], { solids }), replaces });
    const said = /3512014_b14\.json: it replaces b13, which 3512013_b13\.json draws/;
    for (const bid of ['b13', 'b14']) {
      const { code, out } = await towers(['check', bid], { towersDir });
      expect(code).toBe(1);
      expect(out).toMatch(new RegExp(`FAULT ${said.source}`));
    }
    const { code, err, asked } = await towers(['score', '--all'], { towersDir });
    expect([code, asked]).toEqual([1, []]);
    expect(err.match(new RegExp(said, 'g'))).toHaveLength(2);
  });

  it('notes a mesh well over the fewest triangles its faces need', async () => {
    // a wall that bulges 10 cm in 20 steps: neighbouring facets are nearly in one plane
    const levels = Array.from({ length: 21 }, (_, i) => {
      const radius = 2.6 + 0.1 * Math.sin((Math.PI * i) / 20);
      const outline = Array.from({ length: 40 }, (_, k): [number, number] => [
        radius * Math.cos((k * Math.PI) / 20),
        radius * Math.sin((k * Math.PI) / 20)
      ]);
      return { z: i, outline };
    });
    expect((await checked([box(-3, -3, 0, 3, 3, 20)])).out).not.toMatch(/the fewest/);
    const { out } = await checked([{ name: 'barrel', levels }]);
    expect(out).toMatch(/note {2}\d+% over the fewest triangles its faces need, \d+/);
  });

  it('notes the furthest corner past the footprint, and fails a part outside the space', async () => {
    const past = await checked([box(-3, -3, 0, 3, 3, 20), box(0, 0, 0, 1, 40, 5)]);
    expect(past.code).toBe(1);
    expect(past.out).toMatch(
      /note.*past the footprint, the furthest [\d.]+ m at x 1\.0, y 40\.0, z [05]\.0 \(the file says 0 m\)$/m
    );
    expect(past.out).toMatch(
      /FAULT box 0 0 0 1 40 5: 4 corner\(s\) outside the building's space, the furthest [\d.]+ m past its lots and footprint at x 1\.00, y 40\.00/
    );
    expect(past.out).toMatch(/check: 1 fault/);
  });

  it('fails a top the far zooms lose, and names the zoom', async () => {
    const plain = [box(-3, -3, 0, 3, 3, 20)];
    expect((await checked(plain)).out).not.toMatch(/at zoom/);
    const post = box(0.6, 0.6, 19, 0.9, 0.9, 26);
    const { code, out } = await checked([...plain, post]);
    expect(code).toBe(1);
    expect(out).toMatch(
      /^ {2}FAULT the top at 26 m is lost at zoom 12: the map would draw the shape 20 m high there \(make the part wider, or leave it out\)$/m
    );
  });

  it('asks for a look at a roof over a court, and not at an open one', async () => {
    // b06 is 8 by 20 m round a court of 2 by 6, 12 degrees off its frame
    const outline = [
      [-6.04, -8.92],
      [1.78, -10.62],
      [6.03, 8.92],
      [-1.77, 10.62]
    ];
    const b06 = async (holes: Point2[][]) => {
      const towersDir = folder();
      await towers(['new', 'b06'], { towersDir });
      const path = join(towersDir, '3512006_b06.json');
      const file = parseShapeFile(readFileSync(path, 'utf8'), path);
      const levels = [{ z: 0, outline, holes }, { z: 9 }];
      const solids = [{ name: 'house', levels }] as unknown as ShapeSolid[];
      writeFileSync(path, formatShapeFile({ ...file, shape: { solids } }));
      return towers(['check', 'b06'], { towersDir });
    };
    const roofed = await b06([]);
    expect(roofed.code).toBe(0);
    expect(roofed.out).toMatch(
      /^ {2}note {2}the shape covers 1[12]\.\d m2 of a court in the footprint, up to 1\.0 m from its walls at x -?\d\.\d, y -?\d\.\d: look at the points there, nothing else tells a roof over an open court$/m
    );
    const court: Point2[] = [
      [-1.61, -2.71],
      [-0.34, 3.14],
      [1.62, 2.72],
      [0.34, -3.15]
    ];
    const open = await b06([court]);
    expect(open.code).toBe(0);
    expect(open.out).not.toMatch(/court/);
  });

  it('names a solid thinner than 0.3 m, but not a ridge', async () => {
    const { code, out } = await checked([
      box(-3, -3, 0, 3, 3, 20),
      { name: 'sheet', box: [0, 0, 19, 3, 0.2, 22] },
      { name: 'plate', box: [0, 0, 20, 3, 3, 20.1] },
      {
        name: 'gable',
        levels: [
          { z: 19, rect: [-3, -3, 3, 3] },
          { z: 24, rect: [-0.05, -3, 0.05, 3] }
        ]
      }
    ]);
    expect(code).toBe(0);
    expect(out).toMatch(/note {2}2 solid\(s\) thinner than 0\.3 m: sheet, plate$/m);
    expect(out).not.toMatch(/gable/);
  });

  it('names a solid with next to no volume', async () => {
    const { code, out } = await checked([
      box(-3, -3, 0, 3, 3, 20),
      { name: 'arch top', box: [0, 0, 20, 0.5, 0.2, 20.05] }
    ]);
    expect(code).toBe(1);
    expect(out).toMatch(
      /FAULT arch top: holds 0\.0050 m3, not over 0\.01, at x 0\.25, y 0\.10, z 20\.0/
    );
  });

  it('counts every fault, those it does not write too', async () => {
    const slivers = Array.from({ length: 16 }, (_, i): ShapeSolid => ({
      name: `sliver ${i}`,
      box: [i / 8, 0, 20, i / 8 + 0.1, 0.1, 20.5]
    }));
    const { code, out } = await checked([box(-3, -3, 0, 3, 3, 20), ...slivers]);
    expect(code).toBe(1);
    expect(out.match(/FAULT/g)).toHaveLength(5);
    expect(out).toMatch(/FAULT 12 more like the last/);
    expect(out).toMatch(/^check: 16 fault\(s\)$/m);
  });

  it("fails a file whose lots are not the building's", async () => {
    const { code, out } = await checked([box(-3, -3, 0, 3, 3, 20)], {
      lots: ['3512014', '3512099']
    });
    expect(code).toBe(1);
    expect(out).toMatch(/FAULT the building is on lots 3512014, the file says 3512014, 3512099$/m);
  });

  it('names the solids where cleaning lays one face over another', async () => {
    // the divider ends in the plane of the slabs' fronts to 0.02 mm, with a corner of theirs on it
    const slab = (name: string, z: number): ShapeSolid => {
      const outline: Point2[] = [
        [-4, -3],
        [4, -3],
        [4.316, 2.533],
        [-0.018, 2.934],
        [-4.365, 3.149]
      ];
      return { name, levels: [{ z, outline }, { z: z + 0.3 }] };
    };
    const divider = (back: number): ShapeSolid => ({
      name: 'divider',
      levels: [
        {
          z: 0,
          outline: [
            [-0.306, 1.1],
            [0.007, 1.077],
            [0.141, 2.923 - back],
            [-0.178, 2.945 - back]
          ]
        },
        { z: 27.46 }
      ]
    });
    const slabs = [slab('floor slab', 18.08), slab('roof slab', 27.26)];
    const { code, out } = await checked([...slabs, divider(0)]);
    expect(code).toBe(1);
    expect(out).toMatch(
      /FAULT cleaning adds 2\.17 m2 to the face at x -0\.02, y 2\.93, z 18\.\d+ \(floor slab \| divider\)/
    );
    expect((await checked([...slabs, divider(0.1)])).code).toBe(0);
  });

  it('names the solids where cleaning moves a corner', async () => {
    // the pier's side and the end of the recess it stands in are 1 to 2 mm apart, at a slight angle
    const recess: Point2[] = [
      [-0.15, -0.221],
      [5.858, 1.975],
      [1.281, 1.978],
      [1.281, 1.848],
      [-0.791, 1.94]
    ];
    const whole: Point2[] = [
      [-0.15, -0.221],
      [5.858, 1.975],
      [-7.118, 1.907]
    ];
    const pier = (side: [number, number]): ShapeSolid => ({
      name: 'pier',
      levels: [
        {
          z: 3.71,
          outline: [
            [0.583, 1.444],
            [side[0], 1.448],
            [side[1], 2.198],
            [0.58, 2.194]
          ]
        },
        { z: 16.82 }
      ]
    });
    const tower: ShapeSolid = {
      name: 'tower',
      levels: [
        { z: 0, outline: whole },
        { z: 5.72 },
        { z: 5.72, outline: recess },
        { z: 11.98 },
        { z: 16.82 },
        { z: 16.82, outline: whole },
        { z: 21.82 }
      ]
    };
    // the wedge is longer than the lot, which is not what this asks about
    const outside = [{ part: 'tower', why: 'a made shape' }];
    const { code, out } = await checked([tower, pier([1.2828, 1.2799])], { outside });
    expect(code).toBe(1);
    expect(out).toMatch(
      /FAULT cleaning moves a corner 0\.0\d+ m off the surface, 0\.02 at most, at x 1\.28, y 1\.\d+, z \d+\.\d+ \(pier \| tower\)/
    );
    // the only fault, so it alone fails the shape
    expect(out).toMatch(/^check: 1 fault\(s\)$/m);
    // flush, on the same number
    expect((await checked([tower, pier([1.281, 1.281])], { outside })).code).toBe(0);
  });

  it('fails a shape that its lots cannot draw', async () => {
    // rounded to 0.1 m, the slab is flat
    const { code, out } = await checked([box(-3, -3, 0, 3, 3, 0.04)]);
    expect(code).toBe(1);
    expect(out).toMatch(/FAULT sum: the pieces add up to -100\.00% off the whole/);
  });

  it('names an outline that crosses itself and a twisted slope', async () => {
    const bow: ShapeSolid = {
      name: 'bow',
      levels: [
        {
          z: 0,
          outline: [
            [0, 0],
            [3, 3],
            [3, 0],
            [0, 3]
          ]
        },
        { z: 5 }
      ]
    };
    const crossed = await checked([bow]);
    expect(crossed.code).toBe(1);
    expect(crossed.out).toMatch(/FAULT.*bow.*crosses itself/);
    const twisted = await checked([
      {
        name: 'spire',
        levels: [
          { z: 0, rect: [-3, -3, 3, 3] },
          {
            z: 9,
            outline: [
              [2, -2],
              [2, 2],
              [-2, 2],
              [-2, -2]
            ]
          }
        ]
      }
    ]);
    expect(twisted.code).toBe(1);
    expect(twisted.out).toMatch(/FAULT.*spire.*twisted/);
  });
});

describe('joining', () => {
  it('joins two overlapping boxes into one closed mesh', async () => {
    const joined = await joinSolids(meshesOf(box(0, 0, 0, 10, 10, 10), box(5, 0, 0, 15, 10, 10)));
    expect(openEdges(joined)).toBe(0);
    expect(volume(joined)).toBeCloseTo(1500, 6); // two 10 by 10 by 10 boxes sharing half
  });

  const drum = (name: string, x: number): ShapeSolid => ({
    name,
    levels: [
      {
        z: 0,
        outline: Array.from({ length: 16 }, (_, k): [number, number] => [
          x + 4 * Math.cos((k * Math.PI) / 8),
          4 * Math.sin((k * Math.PI) / 8)
        ])
      },
      { z: 20 }
    ],
    curved: true
  });

  it('keeps curved groups through the join', async () => {
    const joined = await joinSolids(meshesOf(box(-2, -9, 0, 2, 9, 10), drum('drum', 0)));
    expect(openEdges(joined)).toBe(0);
    expect(Math.max(...joined.groups)).toBe(1);
    expect(joined.groups).toHaveLength(joined.indices.length / 3);
    // a curved triangle stands on the drum's wall
    joined.groups.forEach((group, t) => {
      if (!group) return;
      for (let k = 0; k < 3; k++) {
        const v = joined.indices[3 * t + k];
        const [x, y] = [joined.positions[3 * v], joined.positions[3 * v + 1]];
        expect(Math.abs(Math.hypot(x, y) - 3.96)).toBeLessThan(0.05);
      }
    });
  });

  it.each([
    ['joined', joinSolids],
    ['set side by side', concatSolids]
  ])('%s, two solids keep their curved walls apart', async (_, put) => {
    const mesh = await put(meshesOf(drum('one', 0), drum('other', 5)));
    expect([...new Set(mesh.groups)].sort()).toEqual([0, 1, 2]);
    expect(openEdges(mesh)).toBe(0);
  });

  it('leaves what stands apart in two pieces', async () => {
    const parts = meshesOf(box(0, 0, 0, 10, 10, 10), box(20, 0, 0, 30, 10, 10));
    expect(volume(await joinSolids(parts))).toBeCloseTo(2000, 6);
    expect(concatSolids(parts).indices).toHaveLength(72);
  });
});

describe('towersRun', () => {
  it('runs the frozen project with both projects on the path and no bytecode', async () => {
    const calls: { cmd: string; args: string[]; env?: Record<string, string> }[] = [];
    await towersRun(['python', '-c', 'pass'], {
      run: async (cmd, args, opts) => {
        calls.push({ cmd, args, env: opts?.env });
        return { stdout: '', stderr: '', code: 0 };
      }
    });
    expect(TOWERS_PROJECT).toBe(resolve(LIDAR_PROJECT, 'towers'));
    expect(TOWERS_VENV).toMatch(/pipeline\/\.cache\/towers-venv$/);
    expect(calls).toEqual([
      {
        cmd: 'uv',
        args: ['run', '--project', TOWERS_PROJECT, '--frozen', 'python', '-c', 'pass'],
        env: {
          UV_PROJECT_ENVIRONMENT: TOWERS_VENV,
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONPATH: [TOWERS_PROJECT, LIDAR_PROJECT].join(delimiter)
        }
      }
    ]);
  });
});

const hasUv = !!(await which('uv'));
if (!hasUv) console.log('[tools] uv not found: skipping the tower tools tests');

describe.skipIf(!hasUv)('the tower tools [tools]', () => {
  // a fresh checkout builds the environment here, under the hook's timeout
  beforeAll(async () => {
    const r = await towersRun(['python', '-c', 'import laspy, matplotlib, shapely']);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(0);
  });

  it('pass their pytest suite', async () => {
    const r = await towersRun(['pytest', '-q', join(TOWERS_PROJECT, 'tests')]);
    expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(0);
    expect(r.stdout).toMatch(/\d+ passed/);
  });
});
