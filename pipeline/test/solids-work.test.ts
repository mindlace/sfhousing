import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Duck } from '../lib/duck';
import { recordReads } from '../lib/file-reads';
import { importClosure, importedPackages, treeReader } from '../lib/import-closure';
import { keeperFor } from '../lib/kept';
import { canonicalJson, readLock } from '../lib/lock';
import { roofFitsFileOf } from '../lib/roofs/artifact';
import { SOLIDS_FILES } from '../lib/solids/artifact';
import { assembleBuildings, assemblePiecesCounting } from '../lib/solids/assemble';
import { packMesh, solidToBlobs, type PackedMesh } from '../lib/solids/blob';
import { createCutter, createFrontsUnion } from '../lib/solids/cut';
import { joinBuilding } from '../lib/solids/join';
import { fitsOf, lotsOf, renderRows } from '../lib/solids/read';
import {
  TODAY_WORK_CODE,
  todayWork,
  unpackPieces,
  type TodayInput,
  type TodayResult
} from '../lib/solids/today';
import { todayInputs, todayOf } from '../lib/solids/today-inputs';
import { modelInputs, noTowers, towersOf, withTowers } from '../lib/towers/draw';
import {
  MODEL_WORK_CODE,
  modelTools,
  modelWork,
  projectionOf,
  type ModelInput,
  type ModelResult
} from '../lib/towers/made';
import { EMPTY_MESH } from '../lib/towers/pieces';
import { readShapeFiles, type ShapeFile } from '../lib/towers/shape';
import { shapesHash } from '../lib/towers/shapes-hash';
import { replacedBy, siteOf, sitesOf, todayPieces, type TowerSite } from '../lib/towers/site';
import { loadSolidsDb, modelsOf } from '../steps/solids';
import { MINI } from './helpers';

const ROOT = process.cwd();
const RAW = join(MINI, 'raw');
const mini = {
  lockPath: join(MINI, 'sources.lock.json'),
  rawDir: RAW,
  byName: true,
  repoRoot: ROOT,
  fixture: true
};
const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

let db: Duck;
let fitsParquet: string;
let work: (i: TodayInput) => TodayResult;
let tools: Awaited<ReturnType<typeof modelTools>>;
let inputs: Map<string, TodayInput>;
let b14: ShapeFile;

/** As the store gives an input to the work and reads its result back. */
const kept = <T>(value: T): T => JSON.parse(canonicalJson(value)) as T;
const wantedOf = (files: Iterable<ShapeFile>) =>
  new Map([...files].map((file) => [file.bid, replacedBy(file)]));

const todayOfBid = (bid: string) => unpackPieces(work(inputs.get(bid)!));

/** The input of the file's model, as a run makes it. */
async function modelInputOf(file: ShapeFile): Promise<ModelInput> {
  const files = new Map([[file.bid, file]]);
  const sites = await sitesOf(db, wantedOf([file]));
  for await (const { input } of modelInputs(db, files, sites)) return kept(input);
  throw new Error('no input');
}
const makeModel = async (file: ShapeFile): Promise<ModelResult> =>
  kept(await modelWork(tools)(await modelInputOf(file)));

beforeAll(async () => {
  db = await loadSolidsDb(mini);
  fitsParquet = roofFitsFileOf(readLock(mini.lockPath), RAW, true)!;
  work = todayWork(await createCutter(), await createFrontsUnion());
  tools = await modelTools();
  inputs = new Map();
  for await (const { id, input } of todayInputs(db, fitsParquet)) inputs.set(id, kept(input));
  b14 = readShapeFiles(join(MINI, 'towers')).get('b14')!;
}, 120_000);
afterAll(() => {
  tools?.close();
  db?.close();
});

/** The plain shapes of the whole city in one call, as they were made before. */
async function ofTheCity() {
  const rows = await renderRows(db, '', '~');
  const lots = await lotsOf(db, '', '~');
  const { fits, reasons } = await fitsOf(db, fitsParquet, '', '~');
  const assembled = assemblePiecesCounting(
    rows,
    lots,
    undefined,
    undefined,
    fits,
    await createCutter(),
    await createFrontsUnion()
  );
  return { rows, fits, reasons, assembled };
}

describe('the plain shape of one building', () => {
  it('gives each building the rows of a run over all of them', async () => {
    const { rows, fits, reasons, assembled } = await ofTheCity();
    const bids = [...new Set(rows.map((r) => r.bid))].sort();
    expect([...inputs.keys()]).toEqual(bids);
    expect(fits.size).toBeGreaterThan(3);
    const none = noTowers();
    const counts: Record<string, number> = {};
    const buildings = assembleBuildings(rows, assembled.pieces, fits, reasons);
    for (const [i, bid] of bids.entries()) {
      const result = kept(work(inputs.get(bid)!));
      const joined = joinBuilding(bid, result, none);
      const own = assembled.pieces.filter((p) => p.bid === bid);
      expect(joined.pieces, bid).toEqual(own);
      expect(joined.pieces.map((p) => solidToBlobs(p.mesh))).toEqual(
        own.map((p) => solidToBlobs(p.mesh))
      );
      expect(joined.building, bid).toEqual(buildings[i]);
      for (const [key, n] of Object.entries(result.counts)) counts[key] = (counts[key] ?? 0) + n;
    }
    expect(counts).toEqual({
      'solids.pieces.dropped': assembled.dropped,
      'solids.pieces.lot_missing': assembled.lotMissing,
      'solids.rings.cleaned': assembled.ringsCleaned,
      'solids.rings.repaired': assembled.ringsRepaired,
      'solids.rings.crossed_kept': assembled.crossedKept,
      'solids.rings.repaired_holed': assembled.repairedHoled.length,
      'solids.rings.simplified': assembled.ringsSimplified,
      'solids.rings.simplify_kept': assembled.simplifyKept,
      'solids.corners.before': assembled.cornersBefore,
      'solids.corners.after': assembled.cornersAfter,
      'solids.pieces.simplify_rung.full': assembled.rungs.full,
      'solids.pieces.simplify_rung.one': assembled.rungs.one,
      'solids.pieces.simplify_rung.none': assembled.rungs.none,
      'solids.pieces.fallback_simplified': assembled.fallbackSimplified,
      'solids.pieces.hole_filled': assembled.holeFilled
    });
  });

  it('is asked of the buildings that are named, each once, as of the whole city', async () => {
    const some: [string, TodayInput][] = [];
    for await (const { id, input } of todayInputs(db, fitsParquet, ['b14', 'b04', 'gone', 'b14']))
      some.push([id, kept(input)]);
    expect(some).toEqual(['b04', 'b14'].map((bid) => [bid, inputs.get(bid)]));
  });

  it('is what the towers are compared with', async () => {
    const keeper = keeperFor({ keptDir: null, out: () => {} });
    try {
      const run = await todayOf(db, { fitsParquet, code: 'test' }, keeper, ['b13', 'b14']);
      expect(run).toMatchObject({ made: 2, kept: 0 });
      for (const bid of ['b13', 'b14'])
        expect(unpackPieces(run.read(bid))).toEqual(await todayPieces(db, mini, [bid]));
    } finally {
      keeper.close();
    }
  });

  it('runs none of the towers’ code, so a change of it leaves the plain shapes alone', () => {
    const code = importClosure(ROOT, TODAY_WORK_CODE);
    // its limit of triangles, in the config that the mesher's limits are in
    expect(code.filter((f) => f.startsWith('pipeline/lib/towers'))).toEqual([
      'pipeline/lib/towers/drawn.ts'
    ]);
    expect(code).toContain('pipeline/lib/solids/assemble.ts');
    // nothing that opens a file or a database
    for (const opens of ['pipeline/lib/duck.ts', 'pipeline/lib/lock.ts', 'pipeline/lib/kept.ts'])
      expect(code).not.toContain(opens);
    expect(importedPackages(code, treeReader(ROOT))).toEqual([
      'clipper2-ts',
      'earcut',
      'manifold-3d'
    ]);
  });
});

describe('the model of one file', () => {
  it('needs no table to read', async () => {
    expect(await tools.db.all('SELECT table_name FROM duckdb_tables()')).toEqual([]);
    const made = await makeModel(b14);
    if ('fallback' in made) throw new Error(made.why);
    const read = async (name: string, columns: string) =>
      (
        await db.all<Record<string, unknown>>(
          `SELECT ${columns} FROM read_parquet(${q(join(RAW, name))}) WHERE bid = 'b14'`
        )
      )[0];
    const blobs = 'to_base64(vertices) AS vertices, to_base64(indices) AS indices';
    expect(made.pieces).toEqual([['3512014', await read(SOLIDS_FILES.pieces, blobs)]]);
    expect(made.mesh).toEqual(await read(SOLIDS_FILES.buildings, blobs));
    expect(Math.round(made.pastM * 100) / 100).toBe(
      (await read(SOLIDS_FILES.buildings, 'model_past_m')).model_past_m
    );
  });

  it('is keyed on where a point is put, beside the version of what puts it', async () => {
    expect(tools.projects).toMatch(/^\S+ -122\.\d{6,} 37\.\d{6,}$/);
    // another grid or database for PROJ, the extension's version the same
    const moved = {
      ...tools.db,
      all: async <T>(sql: string) =>
        (await tools.db.all<Record<string, unknown>>(sql)).map((row) =>
          typeof row.lng === 'number' ? { ...row, lng: row.lng + 1e-9 } : row
        ) as T[]
    };
    expect(await projectionOf(tools.db)).toBe(tools.projects);
    const other = await projectionOf(moved);
    expect(other).not.toBe(tools.projects);
    expect(other.split(' ')[0]).toBe(tools.projects.split(' ')[0]);
  });

  it('is keyed on the code that projects it', () => {
    const code = importClosure(ROOT, MODEL_WORK_CODE);
    for (const file of ['duck.ts', 'solids/cut.ts', 'towers/join.ts', 'towers/pieces.ts'])
      expect(code).toContain(`pipeline/lib/${file}`);
    for (const file of ['draw.ts', 'site.ts', 'comparison.ts'])
      expect(code).not.toContain(`pipeline/lib/towers/${file}`);
    expect(importedPackages(code, treeReader(ROOT))).toContain('@duckdb/node-api');
  });

  it('is not asked anew when only its review or its score changes', async () => {
    const was = canonicalJson(await modelInputOf(b14));
    const model = { ...b14.comparison!.model, wallM: 0.2 };
    const scored = { ...b14, comparison: { ...b14.comparison!, model } };
    const none = '0'.repeat(64);
    const review = {
      ...{ verdict: 'worse', by: 'agent', date: '2026-12-26', why: 'no', evidence: 'lidar' },
      hashes: { shape: none, outside: none, points: none }
    } as ShapeFile['review'];
    expect(canonicalJson(await modelInputOf(scored))).toBe(was);
    expect(canonicalJson(await modelInputOf({ ...b14, review }))).toBe(was);
    const moved = { ...b14, frame: { ...b14.frame, angle: 1 } };
    expect(canonicalJson(await modelInputOf(moved))).not.toBe(was);
    // the artifact's record: the same for a better score, another where another shape is drawn
    const hash = (file: ShapeFile) => shapesHash(new Map([['b14', file]]));
    expect(hash(scored)).toBe(hash(b14));
    expect(hash({ ...b14, review })).not.toBe(hash(b14));
    expect(hash(moved)).not.toBe(hash(b14));
  });
});

describe('a model whose making throws', () => {
  /** b10 on its two lots, so that it is cut. */
  async function b10(): Promise<ShapeFile> {
    const { origin } = await siteOf(db, 'b10');
    return {
      ...b14,
      bid: 'b10',
      lots: ['3512010', '3512011'],
      frame: { ...b14.frame, origin, angle: 0 },
      shape: { solids: [{ name: 'box', box: [-5, -10, 0, 5, 10, 24] }] }
    };
  }
  /** Two runs with one folder, the first with a cutter that throws `error`. */
  async function twice(error: Error) {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-models-'));
    const file = await b10();
    const files = new Map([['b10', file]]);
    const sites = await sitesOf(db, wantedOf([file]));
    const said: string[] = [];
    const run = (throws: boolean) => {
      const cutter = throws
        ? () => {
            throw error;
          }
        : undefined;
      const keeper = keeperFor({ keptDir: dir, out: (l) => said.push(l) });
      return modelsOf(db, files, sites, keeper, { code: 'c', cutter, err: (l) => said.push(l) });
    };
    try {
      const first = await run(true).then(
        (made) => made.read('b10'),
        (e: unknown) => e
      );
      const kept = readdirSync(dir);
      return { first, kept, second: (await run(false)).read('b10'), said };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('is failed in that run, and made by the next', async () => {
    const { first, kept, second, said } = await twice(new Error('the cut has no inside'));
    expect(first).toEqual({ fallback: 'failed', why: 'the cut has no inside' });
    expect(kept).toEqual([]);
    expect(second).toMatchObject({
      pieces: [
        ['3512010', {}],
        ['3512011', {}]
      ]
    });
    expect(said).toEqual(Array(2).fill('solids-models: 0 kept, 1 made, 0 checked again'));
  });

  it('ends the run when the error is the run’s, named, with nothing kept', async () => {
    const error = new RangeError('Array buffer allocation failed');
    const { first, kept, second, said } = await twice(error);
    expect(first).toBe(error);
    expect(kept).toEqual([]);
    expect(second).toHaveProperty('pieces');
    expect(said).toEqual([
      '3512010_b10.json: the run stopped while this tower was modelled',
      'solids-models: 0 kept, 1 made, 0 checked again'
    ]);
  });
});

it('reads no file in either work', async () => {
  const input = await modelInputOf(b14);
  const { value, read } = await recordReads({ root: ROOT, ignore: [] }, async () => ({
    plain: [...inputs.values()].map(work),
    model: await modelWork(tools)(input)
  }));
  expect(value.plain.length).toBe(inputs.size);
  expect(value.model).toHaveProperty('pieces');
  expect(read).toEqual([]);
});

describe('the join', () => {
  it('joins as the towers did: a model, a replaced neighbour, a building on no lot', async () => {
    const { rows, fits, reasons, assembled } = await ofTheCity();
    const replacing = { ...b14, replaces: [{ bid: 'b13', alsoOn: ['3512013'] }] };
    const made = await makeModel(replacing);
    const towers = towersOf(new Map([['b14', replacing]]), () => made, todayOfBid);
    expect([[...towers.drawn.keys()], [...towers.replaced]]).toEqual([['b14'], ['b13']]);
    const pieces = withTowers(assembled.pieces, towers);
    const buildings = assembleBuildings(rows, pieces, fits, reasons, towers.audits);
    for (const bid of ['b13', 'b14', 'bpier', 'b06', 'b10']) {
      const joined = joinBuilding(bid, kept(work(inputs.get(bid)!)), towers);
      expect(joined.pieces, bid).toEqual(pieces.filter((p) => p.bid === bid));
      expect(joined.building, bid).toEqual(buildings.find((b) => b.bid === bid));
    }
    const of = (bid: string) => joinBuilding(bid, work(inputs.get(bid)!), towers);
    expect(of('b14').building.method).toBe('modelled');
    expect(of('b13').pieces.every((p) => p.replaced && p.mesh.x.length === 0)).toBe(true);
    expect(of('bpier').pieces.map((p) => p.parcelId)).toEqual([null]);
  });

  it('gives a part to one replaced building of the lot, the first the file names', async () => {
    const replacing = {
      ...b14,
      replaces: ['b10', 'b02', 'bpier', 'b13'].map((bid) => ({ bid, alsoOn: ['3512013'] }))
    };
    const today = new Map([...inputs].map(([bid, input]) => [bid, unpackPieces(work(input))]));
    // b02 stands on b13's lot for this
    today.set('b02', [{ ...today.get('b02')![0], parcelId: '3512013' }]);
    const mesh = (await makeModel(b14)) as Extract<ModelResult, { mesh: unknown }>;
    const made = (on: PackedMesh): ModelResult => ({
      ...mesh,
      pieces: [...mesh.pieces, ['3512013', on]]
    });
    const of = (result: ModelResult) => {
      const towers = towersOf(
        new Map([['b14', replacing]]),
        () => result,
        (b) => today.get(b)!
      );
      return withTowers([...today.values()].flat(), towers).filter((p) => p.parcelId === '3512013');
    };
    const [{ groundM, groundMinM }] = today.get('b14')!;
    expect(of(made(mesh.mesh))).toMatchObject([
      { bid: 'b02', method: 'modelled', replaced: false, groundM, groundMinM },
      { bid: 'b13', replaced: true }
    ]);
    // a part with nothing in it is no part
    expect(of(made(packMesh(EMPTY_MESH))).map((p) => p.replaced)).toEqual([true, true]);
  });

  it('keeps the plain shape under a model that is not drawn, and says why', async () => {
    const worse = { ...b14.comparison!, model: b14.comparison!.today };
    const file: ShapeFile = { ...b14, comparison: worse };
    const made = await makeModel(file);
    const towers = towersOf(new Map([['b14', file]]), () => made, todayOfBid);
    const plain = work(inputs.get('b14')!);
    const joined = joinBuilding('b14', plain, towers);
    expect(joined.pieces).toEqual(unpackPieces(plain));
    expect(joined.building).toMatchObject({ method: 'parts', model: { reason: 'score' } });
    // too curved is asked before which is closer, and any other fault after it
    const reason = (result: ModelResult, of: ShapeFile) =>
      towersOf(new Map([['b14', of]]), () => result, todayOfBid).audits.get('b14')!.reason;
    expect(reason({ fallback: 'curved', why: 'x' }, file)).toBe('curved');
    expect(reason({ fallback: 'open', why: 'x' }, file)).toBe('score');
    expect(reason({ fallback: 'open', why: 'x' }, b14)).toBe('open');
    expect(reason({ fallback: 'failed', why: 'x' }, b14)).toBe('failed: x');
  });
});

describe('sitesOf', () => {
  it('gives each file what siteOf gives it alone, and the problem of one with no building', async () => {
    const wanted = new Map<string, string[]>([
      ['b14', ['b13']],
      ['b06', []],
      ['b10', ['b14', 'b13']],
      ['gone', []],
      ['b01', ['nobody']]
    ]);
    const sites = await sitesOf(db, wanted);
    expect([...sites.keys()]).toEqual([...wanted.keys()]);
    for (const bid of ['b14', 'b06', 'b10']) {
      const site = sites.get(bid) as TowerSite;
      expect(site, bid).toEqual(await siteOf(db, bid, wanted.get(bid)));
      expect(site.footprint.length).toBeGreaterThan(0);
    }
    const { neighbours } = sites.get('b14') as TowerSite;
    expect(neighbours.map((n) => n.bid)).not.toContain('b13');
    expect((sites.get('b10') as TowerSite).lots.map((lot) => lot.id)).toEqual([
      '3512010',
      '3512011'
    ]);
    expect(sites.get('gone')).toEqual({ problem: 'gone: the data has no building of that id' });
    expect(sites.get('b01')).toEqual({
      problem: 'b01 replaces nobody, and the data has no building of that id'
    });
    await expect(siteOf(db, 'gone')).rejects.toThrow('gone: the data has no building of that id');
    await expect(siteOf(db, 'b01', ['nobody'])).rejects.toThrow('b01 replaces nobody');
  });

  it('says it of a building with no ground', async () => {
    await db.run('BEGIN');
    try {
      await db.run("UPDATE bx_roofs SET ground_m = NULL WHERE bid = 'b14'");
      expect((await sitesOf(db, new Map([['b14', []]]))).get('b14')).toEqual({
        problem: 'b14: the building boxes have no ground height or LiDAR shift for it'
      });
    } finally {
      await db.run('ROLLBACK');
    }
  });
});
