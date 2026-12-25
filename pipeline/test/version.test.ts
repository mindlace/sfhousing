import { mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATASET_VERSION_RE } from '../../src/lib/data/manifest';
import { TOOL_VERSIONS } from '../config';
import {
  BOXES_CODE_PATHS,
  FRONTS_CODE_PATHS,
  GROUND_CODE_PATHS,
  ROOF_FITS_CODE_PATHS,
  SOLIDS_CODE_PATHS,
  TRANSFER_PATHS,
  boxesCodeHash,
  codePathsDirty,
  codeTreeHash,
  computeDatasetVersion,
  frontsCodeHash,
  groundCodeHash,
  solidsCodeHash,
  treeDatasetVersion
} from '../lib/version';
import { runtimeModules } from './helpers/import-walk';
import { lock, tempRepo, writeLock } from './helpers/temp-repo';

const tools = { tippecanoe: '2.79.0', pmtiles: '1.31.2' };

describe('computeDatasetVersion', () => {
  it('is stable, dated by newest retrievedAt (UTC), and matches DATASET_VERSION_RE', () => {
    const a = computeDatasetVersion({ lock: lock(), codeHash: 'c1', toolVersions: tools });
    expect(a).toBe(
      computeDatasetVersion({
        lock: lock(),
        codeHash: 'c1',
        toolVersions: { pmtiles: '1.31.2', tippecanoe: '2.79.0' }
      })
    );
    expect(a).toMatch(DATASET_VERSION_RE);
    expect(a.startsWith('2026-10-10-')).toBe(true);
  });
  it('changes when any sha, the code hash or a tool version changes', () => {
    const base = computeDatasetVersion({ lock: lock(), codeHash: 'c1', toolVersions: tools });
    const l = lock();
    l.sources[0].files[0].sha256 = 'c'.repeat(64);
    expect(computeDatasetVersion({ lock: l, codeHash: 'c1', toolVersions: tools })).not.toBe(base);
    expect(computeDatasetVersion({ lock: lock(), codeHash: 'c2', toolVersions: tools })).not.toBe(
      base
    );
    expect(
      computeDatasetVersion({
        lock: lock(),
        codeHash: 'c1',
        toolVersions: { ...tools, tippecanoe: '2.80.0' }
      })
    ).not.toBe(base);
  });
});

describe('codeTreeHash', () => {
  it('returns a non-empty stable string for the current repo', async () => {
    const root = process.cwd();
    const a = await codeTreeHash(root);
    const b = await codeTreeHash(root);
    expect(a.length).toBeGreaterThan(0);
    expect(a).toBe(b);
  });

  it('is identical whether the lock is untracked or committed', async () => {
    const { dir, git } = tempRepo();
    const before = await codeTreeHash(dir);
    writeFileSync(join(dir, 'pipeline/sources.lock.json'), '{"sources":[]}\n');
    const untracked = await codeTreeHash(dir);
    git('add', 'pipeline/sources.lock.json');
    git('commit', '-q', '-m', 'lock');
    const committed = await codeTreeHash(dir);
    expect(untracked).toBe(before);
    expect(committed).toBe(before);
  });
  it('changes with an uncommitted code change, and with a committed one', async () => {
    const { dir, git } = tempRepo();
    const clean = await codeTreeHash(dir);
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 3;\n');
    const dirty = await codeTreeHash(dir);
    expect(dirty).not.toBe(clean);
    git('commit', '-q', '-am', 'change');
    const committed = await codeTreeHash(dir);
    expect(committed).not.toBe(clean);
    expect(committed).not.toBe(dirty);
  });
  it('covers src/lib/plan/geometry.ts, the shared projection, but no other plan code', async () => {
    const { dir, git } = tempRepo();
    const clean = await codeTreeHash(dir);
    writeFileSync(join(dir, 'src/lib/plan/other.ts'), 'export const o = 5;\n');
    git('commit', '-q', '-am', 'other');
    expect(await codeTreeHash(dir)).toBe(clean);
    writeFileSync(join(dir, 'src/lib/plan/geometry.ts'), 'export const g = 6;\n');
    git('commit', '-q', '-am', 'geometry');
    expect(await codeTreeHash(dir)).not.toBe(clean);
  });
  it.each([
    ['src/lib/generator', 'src/lib/generator/gen.ts'],
    ['src/lib/timelapse', 'src/lib/timelapse/time.ts'],
    ['src/lib/plan/types.ts', 'src/lib/plan/types.ts'],
    ['src/lib/config.ts', 'src/lib/config.ts'],
    ['src/lib/sim/finance', 'src/lib/sim/finance/prototypes.ts']
  ])('codeTreeHash changes when a file under %s changes', async (_label, file) => {
    const { dir, git } = tempRepo();
    const clean = await codeTreeHash(dir);
    writeFileSync(join(dir, file), 'export const changed = 1;\n');
    const dirty = await codeTreeHash(dir);
    expect(dirty).not.toBe(clean);
    git('commit', '-q', '-am', 'change');
    const committed = await codeTreeHash(dir);
    expect(committed).not.toBe(clean);
    expect(committed).not.toBe(dirty);
  });
  it.each(['src/lib/sim/world/rules/stages.ts', 'src/lib/sim/levers/apply.ts'])(
    'codeTreeHash ignores a change to %s',
    async (file) => {
      const { dir, git } = tempRepo();
      const clean = await codeTreeHash(dir);
      writeFileSync(join(dir, file), 'export const changed = 1;\n');
      git('commit', '-q', '-am', 'change');
      expect(await codeTreeHash(dir)).toBe(clean);
    }
  );
  it('codeTreeHash covers src/lib/scoreboard/index.ts', async () => {
    const { dir, git } = tempRepo();
    const clean = await codeTreeHash(dir);
    writeFileSync(join(dir, 'src/lib/scoreboard/index.ts'), 'export const changed = 1;\n');
    git('commit', '-q', '-am', 'change');
    expect(await codeTreeHash(dir)).not.toBe(clean);
  });
  it('codeTreeHash covers src/lib/sim/world/rules/rng.ts', async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'src/lib/sim/world/rules'), { recursive: true });
    writeFileSync(join(dir, 'src/lib/sim/world/rules/rng.ts'), 'export const r = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'rng');
    const before = await codeTreeHash(dir);
    writeFileSync(join(dir, 'src/lib/sim/world/rules/rng.ts'), 'export const r = 2;\n');
    git('commit', '-q', '-am', 'rng 2');
    expect(await codeTreeHash(dir)).not.toBe(before);
  });
  it('codeTreeHash ignores pipeline/test, committed and uncommitted', async () => {
    const { dir, git } = tempRepo();
    const clean = await codeTreeHash(dir);
    mkdirSync(join(dir, 'pipeline/test/helpers'), { recursive: true });
    writeFileSync(join(dir, 'pipeline/test/helpers/t.ts'), 'export const t = 1;\n');
    expect(await codeTreeHash(dir)).toBe(clean);
    git('add', '.');
    git('commit', '-q', '-m', 'test file');
    expect(await codeTreeHash(dir)).toBe(clean);
    writeFileSync(join(dir, 'pipeline/test/helpers/t.ts'), 'export const t = 2;\n');
    expect(await codeTreeHash(dir)).toBe(clean);
    git('commit', '-q', '-am', 'test file 2');
    expect(await codeTreeHash(dir)).toBe(clean);
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    expect(await codeTreeHash(dir)).not.toBe(clean);
  });
  it.each(TRANSFER_PATHS)('codeTreeHash ignores %s, committed and uncommitted', async (file) => {
    const { dir, git } = tempRepo();
    const clean = await codeTreeHash(dir);
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), 'export const t = 1;\n');
    expect(await codeTreeHash(dir)).toBe(clean);
    git('add', '.');
    git('commit', '-q', '-m', 'transfer code');
    expect(await codeTreeHash(dir)).toBe(clean);
  });
  it('codeTreeHash covers pipeline/lib', async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'pipeline/lib'), { recursive: true });
    writeFileSync(join(dir, 'pipeline/lib/x.ts'), 'export const x = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'lib');
    const before = await codeTreeHash(dir);
    writeFileSync(join(dir, 'pipeline/lib/x.ts'), 'export const x = 2;\n');
    expect(await codeTreeHash(dir)).not.toBe(before);
    git('commit', '-q', '-am', 'lib 2');
    expect(await codeTreeHash(dir)).not.toBe(before);
  });
  it('does not cover other sim code', async () => {
    const { dir, git } = tempRepo();
    const clean = await codeTreeHash(dir);
    writeFileSync(join(dir, 'src/lib/sim/other/x.ts'), 'export const x = 10;\n');
    git('commit', '-q', '-am', 'other sim');
    expect(await codeTreeHash(dir)).toBe(clean);
  });
});

describe('treeHash refactor', () => {
  it('codeTreeHash is unchanged by the refactor', async () => {
    // Values computed with the pre-refactor codeTreeHash on this fixed temp repo state.
    const { dir } = tempRepo();
    expect(await codeTreeHash(dir)).toBe(
      '48d810c38610124e9d2f05200a061c30cfd1fe114bfe566e71369a388c77cb13'
    );
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    writeFileSync(join(dir, 'pipeline/new.ts'), 'export const n = 1;\n');
    writeFileSync(join(dir, 'pipeline/sources.lock.json'), '{}\n');
    expect(await codeTreeHash(dir)).toBe(
      '48d810c38610124e9d2f05200a061c30cfd1fe114bfe566e71369a388c77cb13' +
        '33c7af423bbd34db2bd634dbdc009ffe7e642a922904ccaba46f44f58f2f53f2' +
        'e22445c7c5ef7b19b64996dfd7c78b39a0f9436fb265185ae056d4f7b93f51a2'
    );
  });
});

describe('solidsCodeHash', () => {
  it('covers the solids step, its builders, the render boxes load and 76 and the grid', () => {
    expect(SOLIDS_CODE_PATHS).toEqual([
      'pipeline/steps/solids.ts',
      'pipeline/lib/solids',
      'pipeline/lib/towers',
      'pipeline/towers',
      'pipeline/solids-config.ts',
      'pipeline/lib/front-kit',
      'pipeline/front-kit-config.ts',
      'pipeline/lib/fronts/place.ts',
      'pipeline/lib/near-index.ts',
      'pipeline/lib/lidar/derive.ts',
      'pipeline/lib/lidar/mosaic.ts',
      'pipeline/lib/lidar/raster.ts',
      'pipeline/lib/lidar/tile.ts',
      'pipeline/boxes-config.ts',
      'pipeline/lib/roofs/roof-error.ts',
      'pipeline/lib/roofs/polygons.ts',
      'pipeline/steps/render-boxes.ts',
      'pipeline/sql/76_render_boxes.sql',
      'src/lib/solids',
      'src/lib/data/mesh-grid.ts',
      'src/lib/data/front-faces.ts',
      'src/lib/generator/poly.ts',
      'src/lib/generator/constants.ts'
    ]);
  });

  it('holds every module outside pipeline/ whose code the solids code runs', () => {
    const root = join(__dirname, '../..');
    const covers = (entry: string, mod: string) =>
      /\.(ts|sql)$/.test(entry) ? mod === entry : mod.startsWith(`${entry}/`);
    const covered = (mod: string) => SOLIDS_CODE_PATHS.some((p) => covers(p, mod));
    const files = (path: string): string[] => {
      const abs = join(root, path);
      if (!statSync(abs).isDirectory()) return [path];
      return readdirSync(abs).flatMap((name) => files(join(path, name)));
    };
    const entries = SOLIDS_CODE_PATHS.flatMap(files).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.spec.ts')
    );
    // The step's own infrastructure under pipeline/ (lock, duck, config) is listed, not hashed: the
    // hash records the derivation, and those modules are not part of it.
    const reached = runtimeModules(root, entries, covered);
    const outside = [...reached].filter((m) => !m.startsWith('pipeline/') && !covered(m)).sort();
    expect(outside).toEqual([]);
    const inPipeline = [...reached].filter((m) => m.startsWith('pipeline/') && !covered(m)).sort();
    // A new module here belongs in SOLIDS_CODE_PATHS unless it is of the same kind. fronts-config
    // gives the kit the names of its counts, no more; geom.ts is the boxes', beside the ground that
    // the roof error reads from the same file.
    expect(inPipeline).toEqual([
      'pipeline/fronts-config.ts',
      'pipeline/geom.ts',
      'pipeline/lib/duck.ts',
      'pipeline/lib/exec.ts',
      'pipeline/lib/fronts/artifact.ts',
      'pipeline/lib/lidar/artifact.ts',
      'pipeline/lib/lidar/python.ts',
      'pipeline/lib/lock.ts',
      'pipeline/lib/raw.ts',
      'pipeline/lib/roofs/artifact.ts',
      'pipeline/lib/sql.ts',
      'pipeline/lib/version.ts',
      'pipeline/sources/lidar.ts',
      'pipeline/sources/normalise.ts',
      'pipeline/sources/sfbos.ts'
    ]);
  });

  it("covers the towers' shapes but not their README, which stays in the dataset version", async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'pipeline/towers'), { recursive: true });
    const readme = join(dir, 'pipeline/towers/README.md');
    writeFileSync(readme, 'one\n');
    writeFileSync(join(dir, 'pipeline/towers/1_a.json'), '{}\n');
    git('add', '.');
    git('commit', '-q', '-m', 'towers');
    const [solids, tree] = [await solidsCodeHash(dir), await codeTreeHash(dir)];
    writeFileSync(readme, 'two\n');
    expect(await solidsCodeHash(dir)).toBe(solids);
    expect(await codeTreeHash(dir)).not.toBe(tree);
    git('commit', '-qam', 'readme');
    expect(await solidsCodeHash(dir)).toBe(solids);
    writeFileSync(join(dir, 'pipeline/towers/1_a.json'), '{"a":1}\n');
    expect(await solidsCodeHash(dir)).not.toBe(solids);
  });

  // twenty `towers` commands hash the tree while a person commits in it
  it("never writes git's index, which a commit running beside it locks", async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'pipeline/towers'), { recursive: true });
    const shape = join(dir, 'pipeline/towers/1_a.json');
    writeFileSync(shape, '{}\n');
    git('add', '.');
    git('commit', '-q', '-m', 'towers');
    // the same bytes at another time: git status would note the time in the index
    utimesSync(shape, new Date(0), new Date(0));
    const index = readFileSync(join(dir, '.git/index'));
    await solidsCodeHash(dir);
    expect(readFileSync(join(dir, '.git/index')).equals(index)).toBe(true);
  });

  it('records the grid, not the codec, as solids code', () => {
    expect(SOLIDS_CODE_PATHS).toContain('src/lib/data/mesh-grid.ts');
    expect(SOLIDS_CODE_PATHS).not.toContain('src/lib/data/mesh-tile.ts');
  });

  it('no solids code imports the mesh tile codec', () => {
    const root = join(__dirname, '../..');
    const files = (path: string): string[] => {
      const abs = join(root, path);
      if (!statSync(abs).isDirectory()) return [path];
      return readdirSync(abs).flatMap((name) => files(join(path, name)));
    };
    const solidsFiles = SOLIDS_CODE_PATHS.flatMap(files).filter((f) => f.endsWith('.ts'));
    expect(solidsFiles.length).toBeGreaterThan(5);
    const importers = solidsFiles.filter((f) =>
      /from ['"][^'"]*data\/mesh-tile(\.js)?['"]/.test(readFileSync(join(root, f), 'utf8'))
    );
    expect(importers).toEqual([]);
  });
});

describe('roofFitsCodeHash', () => {
  it('covers the roofs step, its library, the thresholds, roofer, the fill, the raster and the Python', () => {
    expect(ROOF_FITS_CODE_PATHS).toEqual([
      'pipeline/steps/roofs.ts',
      'pipeline/steps/roofs-reuse.ts',
      'pipeline/lib/roofs',
      'pipeline/roof-fits-config.ts',
      'pipeline/roofer.json',
      'pipeline/solids-config.ts',
      'pipeline/lib/solids/repair.ts',
      'pipeline/boxes-config.ts',
      'pipeline/lib/lidar',
      'pipeline/steps/render-boxes.ts',
      'src/lib/solids',
      'src/lib/data/mesh-tile.ts',
      'pipeline/lidar-raster/sfh_lidar',
      'pipeline/lidar-raster/pyproject.toml',
      'pipeline/lidar-raster/uv.lock'
    ]);
  });

  it('holds every module outside pipeline/ whose code the roofs step runs', () => {
    const root = join(__dirname, '../..');
    const covers = (entry: string, mod: string) =>
      /\.(ts|json|toml|lock)$/.test(entry) ? mod === entry : mod.startsWith(`${entry}/`);
    const covered = (mod: string) => ROOF_FITS_CODE_PATHS.some((p) => covers(p, mod));
    // The step's own infrastructure under pipeline/ (lock, duck, the solids db load) is not
    // followed: the hash records the derivation, and those modules are not part of it.
    const reached = runtimeModules(
      root,
      ['pipeline/steps/roofs.ts', 'pipeline/steps/roofs-reuse.ts'],
      covered
    );
    expect(reached).toContain('pipeline/lib/roofs/fit-solid.ts');
    const outside = [...reached].filter((m) => !m.startsWith('pipeline/') && !covered(m)).sort();
    expect(outside).toEqual([]);
  });
});

describe('groundCodeHash', () => {
  it('covers the ground step, its library, the codec, the land read and the Python', () => {
    expect(GROUND_CODE_PATHS).toEqual([
      'pipeline/steps/ground.ts',
      'pipeline/steps/ground-reuse.ts',
      'pipeline/ground-config.ts',
      'pipeline/lib/ground/artifact.ts',
      'pipeline/lib/ground/masks.ts',
      'pipeline/sources/land.ts',
      'src/lib/data/ground-codec.ts',
      'pipeline/lidar-raster/sfh_ground',
      'pipeline/lidar-raster/sfh_lidar',
      'pipeline/lidar-raster/pyproject.toml',
      'pipeline/lidar-raster/uv.lock'
    ]);
  });

  it('holds every module outside pipeline/ whose code the ground step runs', () => {
    const root = join(__dirname, '../..');
    const covers = (entry: string, mod: string) =>
      /\.(ts|toml|lock)$/.test(entry) ? mod === entry : mod.startsWith(`${entry}/`);
    const covered = (mod: string) => GROUND_CODE_PATHS.some((p) => covers(p, mod));
    // As for the roofs: the step's own infrastructure under pipeline/ is not followed.
    const reached = runtimeModules(
      root,
      ['pipeline/steps/ground.ts', 'pipeline/steps/ground-reuse.ts'],
      covered
    );
    expect(reached).toContain('src/lib/data/ground-codec.ts');
    expect(reached).toContain('pipeline/lib/ground/masks.ts');
    expect(reached).toContain('pipeline/sources/land.ts');
    const outside = [...reached].filter((m) => !m.startsWith('pipeline/') && !covered(m)).sort();
    expect(outside).toEqual([]);
  });

  it('changes with an uncommitted edit of the composer and not with one of its tests', async () => {
    const { dir, git } = tempRepo();
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    const composer = 'pipeline/lidar-raster/sfh_ground/compose.py';
    write(composer, 'a = 1\n');
    git('add', '.');
    git('commit', '-q', '-m', 'ground');
    const clean = await groundCodeHash(dir);
    expect(clean).toMatch(/^[0-9a-f]{64}$/);
    write('pipeline/lidar-raster/tests/test_ground.py', 'b = 1\n');
    expect(await groundCodeHash(dir)).toBe(clean);
    write(composer, 'a = 2\n');
    expect(await groundCodeHash(dir)).not.toBe(clean);
  });
});

describe('frontsCodeHash', () => {
  it('covers the fronts step, its library, the readings, the model, the towers and the ground codec', () => {
    expect(FRONTS_CODE_PATHS).toEqual([
      'pipeline/steps/fronts.ts',
      'pipeline/steps/fronts-reuse.ts',
      'pipeline/lib/fronts',
      'pipeline/fronts',
      'pipeline/fronts-model',
      'pipeline/fronts-config.ts',
      'pipeline/towers',
      'pipeline/lib/towers/shape.ts',
      'pipeline/steps/render-boxes.ts',
      'pipeline/sql/76_render_boxes.sql',
      'pipeline/geom.ts',
      'pipeline/lib/road-lots.ts',
      'src/lib/data/ground-codec.ts',
      'src/lib/solids/rings.ts',
      'src/lib/generator/poly.ts',
      'src/lib/generator/constants.ts'
    ]);
  });

  it('holds every module the fronts step runs but the shared infrastructure', () => {
    const root = join(__dirname, '../..');
    const covered = (mod: string) =>
      FRONTS_CODE_PATHS.some((p) => mod === p || mod.startsWith(`${p}/`));
    const reached = runtimeModules(
      root,
      ['pipeline/steps/fronts.ts', 'pipeline/steps/fronts-reuse.ts'],
      covered
    );
    expect(reached).toContain('pipeline/lib/fronts/rules.ts');
    // Not followed: a new module here belongs in FRONTS_CODE_PATHS unless it is of the same kind.
    expect([...reached].filter((m) => !covered(m)).sort()).toEqual([
      // Artifacts, their files and their gates: the lock and the inputs hold what they read.
      'pipeline/lib/boxes-index.ts',
      'pipeline/lib/duck.ts',
      'pipeline/lib/exec.ts',
      'pipeline/lib/ground/artifact.ts',
      'pipeline/lib/key-lock.ts',
      'pipeline/lib/lidar/artifact.ts',
      'pipeline/lib/lock.ts',
      'pipeline/lib/raw.ts',
      'pipeline/lib/solids/artifact.ts',
      'pipeline/lib/version.ts',
      // The limits a tower's file is checked against: one over them stops the run.
      'pipeline/solids-config.ts',
      // For loadSolidsDb. The boxes' rendering it runs, render-boxes.ts and its SQL, is covered.
      // The sources' normalising and 50_clip.sql, which it also runs and which decide what is read
      // here, are in no list: a change there needs `fronts --force`.
      'pipeline/steps/solids.ts'
    ]);
  });

  it('changes with the readings, the model and the towers, not with their texts and tests', async () => {
    const { dir, git } = tempRepo();
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    write('pipeline/fronts/readings.tsv', 'lot\n');
    git('add', '.');
    git('commit', '-q', '-m', 'fronts');
    let last = await frontsCodeHash(dir);
    expect(last).toMatch(/^[0-9a-f]{64}$/);
    for (const file of [
      'pipeline/fronts/README.md',
      'pipeline/fronts/guide.md',
      'pipeline/fronts-model/tests/test_model.py',
      'pipeline/towers/README.md'
    ]) {
      write(file, 'text\n');
      expect(await frontsCodeHash(dir), file).toBe(last);
    }
    for (const file of [
      'pipeline/fronts/readings.tsv',
      'pipeline/fronts-model/fronts_model/types.py',
      'pipeline/towers/1_a.json',
      'pipeline/steps/render-boxes.ts',
      'pipeline/sql/76_render_boxes.sql'
    ]) {
      write(file, 'more\n');
      const now = await frontsCodeHash(dir);
      expect(now, file).not.toBe(last);
      last = now;
    }
  });
});

describe('boxesCodeHash', () => {
  it('covers the derivation modules the boxes command runs', () => {
    expect(BOXES_CODE_PATHS).toEqual([
      'pipeline/lib/lidar',
      'pipeline/steps/boxes.ts',
      'pipeline/boxes-config.ts',
      'pipeline/project-records/union-find.ts',
      'pipeline/lib/road-lots.ts',
      'pipeline/geom.ts'
    ]);
  });

  it('changes with an uncommitted edit under pipeline/lib/lidar and not with one under pipeline/sql', async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'pipeline/lib/lidar'), { recursive: true });
    mkdirSync(join(dir, 'pipeline/sql'), { recursive: true });
    writeFileSync(join(dir, 'pipeline/lib/lidar/derive.ts'), 'export const d = 1;\n');
    writeFileSync(join(dir, 'pipeline/sql/50_clip.sql'), 'SELECT 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'boxes');
    const clean = await boxesCodeHash(dir);
    expect(clean).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(join(dir, 'pipeline/sql/50_clip.sql'), 'SELECT 2;\n');
    expect(await boxesCodeHash(dir)).toBe(clean);
    writeFileSync(join(dir, 'pipeline/lib/lidar/derive.ts'), 'export const d = 2;\n');
    const dirty = await boxesCodeHash(dir);
    expect(dirty).toMatch(/^[0-9a-f]{64}$/);
    expect(dirty).not.toBe(clean);
    writeFileSync(join(dir, 'pipeline/lib/lidar/derive.ts'), 'export const d = 1;\n');
    writeFileSync(join(dir, 'pipeline/lib/lidar/new.ts'), 'export const n = 1;\n');
    expect(await boxesCodeHash(dir)).not.toBe(clean);
  });
});

describe('treeDatasetVersion', () => {
  it('equals computeDatasetVersion over the repo lock, code hash and TOOL_VERSIONS', async () => {
    const { dir } = tempRepo();
    writeLock(dir);
    expect(await treeDatasetVersion(dir)).toBe(
      computeDatasetVersion({
        lock: lock(),
        codeHash: await codeTreeHash(dir),
        toolVersions: TOOL_VERSIONS
      })
    );
    expect(await treeDatasetVersion(dir)).toMatch(/^2026-10-10-[0-9a-f]{8}$/);
  });
  it('succeeds on a dirty tree and differs from the clean one', async () => {
    const { dir } = tempRepo();
    writeLock(dir);
    const clean = await treeDatasetVersion(dir);
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    const dirty = await treeDatasetVersion(dir);
    expect(dirty).toMatch(DATASET_VERSION_RE);
    expect(dirty).not.toBe(clean);
  });
  it('throws naming the lock when it is missing', async () => {
    const { dir } = tempRepo();
    await expect(treeDatasetVersion(dir)).rejects.toThrow(/sources\.lock\.json/);
  });
});

describe('codePathsDirty', () => {
  it('is empty for a clean tree, an untracked lock, and changes outside the code paths', async () => {
    const { dir } = tempRepo();
    writeLock(dir);
    writeFileSync(join(dir, 'README.md'), 'x\n');
    expect(await codePathsDirty(dir)).toEqual([]);
  });
  it('lists a modified code file and an untracked one', async () => {
    const { dir } = tempRepo();
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    writeFileSync(join(dir, 'src/lib/data/new.ts'), 'export {};\n');
    const lines = await codePathsDirty(dir);
    expect(lines.some((l) => l.endsWith('pipeline/a.ts'))).toBe(true);
    expect(lines.some((l) => l.endsWith('src/lib/data/new.ts'))).toBe(true);
  });
});
