import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATASET_VERSION_RE } from '../../src/lib/data/manifest';
import { treeReader, type ReadFile } from '../lib/import-closure';
import { readLock, type Lock } from '../lib/lock';
import { readShapeFiles, type ShapeFile } from '../lib/towers/shape';
import { shapesHash } from '../lib/towers/shapes-hash';
import {
  BOXES_CODE_PATHS,
  DECKS_CODE_PATHS,
  FRONTS_CODE_PATHS,
  GROUND_CODE_PATHS,
  OUTLINES_CODE_PATHS,
  ROOF_FITS_CODE_PATHS,
  ROOF_POINTS_CODE_PATHS,
  SOLIDS_CODE_PATHS,
  boxesCodeHash,
  computeDatasetVersion,
  datasetVersion,
  decksCodeHash,
  frontsCodeHash,
  groundCodeHash,
  keyFilesDirty,
  outlinesCodeHash,
  solidsCodeHash,
  treeDatasetVersion,
  treeHash
} from '../lib/version';
import { runtimeModules } from './helpers/import-walk';
import { lock, tempRepo, writeLock } from './helpers/temp-repo';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

describe('computeDatasetVersion', () => {
  const parts = { simulation: 's'.repeat(16), map: 'm'.repeat(16), manifestCode: 'c1' };
  const base = computeDatasetVersion({ ...parts, lock: lock() });

  it('is dated by the newest retrievedAt (UTC) and matches DATASET_VERSION_RE', () => {
    expect(base).toBe(computeDatasetVersion({ lock: lock(), ...parts }));
    expect(base).toMatch(DATASET_VERSION_RE);
    expect(base.startsWith('2026-10-10-')).toBe(true);
  });

  it('moves with either key, the manifest code or a printed source', () => {
    const relicensed = lock();
    relicensed.sources[0].license = 'CC0-1.0';
    const versions = [
      base,
      computeDatasetVersion({ ...parts, lock: lock(), simulation: 't'.repeat(16) }),
      computeDatasetVersion({ ...parts, lock: lock(), map: 'n'.repeat(16) }),
      computeDatasetVersion({ ...parts, lock: lock(), manifestCode: 'c2' }),
      computeDatasetVersion({ ...parts, lock: relicensed })
    ];
    expect(new Set(versions).size).toBe(versions.length);
  });

  it('does not read what neither a key nor the manifest holds of a source', () => {
    const l = lock();
    l.sources[0].files[0].sha256 = 'c'.repeat(64);
    expect(computeDatasetVersion({ ...parts, lock: l })).toBe(base);
  });
});

describe('treeHash', () => {
  // The artifacts record hashes of this form: a change of it would make every one of them stale.
  it('keeps its form, committed and uncommitted', async () => {
    const { dir } = tempRepo();
    const hash = () => treeHash(dir, ['pipeline', 'src/lib/data/b.ts'], ['pipeline/steps']);
    expect(await hash()).toBe('1e3078fba44393090990955a7d14fb285e2fc20f174544b5ec7a998028b9180e');
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    writeFileSync(join(dir, 'pipeline/new.ts'), 'export const n = 1;\n');
    writeFileSync(join(dir, 'pipeline/steps/new.ts'), 'export const n = 1;\n');
    expect(await hash()).toBe(
      '1e3078fba44393090990955a7d14fb285e2fc20f174544b5ec7a998028b9180e' +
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
      'pipeline/config/map-sql-vars.ts',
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
      'pipeline/lib/derived-entry.ts',
      'pipeline/lib/duck.ts',
      'pipeline/lib/fronts/artifact.ts',
      'pipeline/lib/kept-code.ts',
      'pipeline/lib/kept.ts',
      'pipeline/lib/lidar/artifact.ts',
      'pipeline/lib/lock.ts',
      'pipeline/lib/outlines/artifact.ts',
      'pipeline/lib/outlines/gate.ts',
      'pipeline/lib/raw.ts',
      'pipeline/lib/roofs/artifact.ts',
      'pipeline/lib/sql.ts',
      'pipeline/lib/version.ts',
      'pipeline/sources/lidar.ts',
      'pipeline/sources/normalise.ts'
    ]);
  });

  it("leaves the towers' files to shapesHash, which reads what they say", async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'pipeline/towers'), { recursive: true });
    git('commit', '-q', '--allow-empty', '-m', 'towers');
    const solids = await solidsCodeHash(dir);
    writeFileSync(join(dir, 'pipeline/towers/1_a.json'), '{}\n');
    writeFileSync(join(dir, 'pipeline/towers/README.md'), 'one\n');
    expect(await solidsCodeHash(dir)).toBe(solids);

    const [file] = readShapeFiles(join(REPO_ROOT, 'pipeline/test/fixtures/mini/towers')).values();
    const other: ShapeFile = { ...file, bid: 'a' };
    const of = (...files: ShapeFile[]) => shapesHash(new Map(files.map((f) => [f.bid, f])));
    const review = (verdict: 'draw' | 'worse', why: string): ShapeFile => {
      const hash = '0'.repeat(64);
      const hashes = { shape: hash, outside: hash, points: hash };
      const said = { by: 'agent', date: '2026-12-26', evidence: 'lidar', hashes } as const;
      return { ...file, review: { verdict, why, ...said } };
    };
    // the order of the files, a review that changes nothing and its words
    expect(of(file, other)).toBe(of(other, file));
    expect(of(review('draw', 'one'))).toBe(of(file));
    expect(of(review('worse', 'one'))).toBe(of(review('worse', 'two')));
    // the shape, which shape is drawn, a file more
    const angled = { ...file, frame: { ...file.frame, angle: 1 } };
    const closer = file.comparison!;
    const lost = { ...file, comparison: { ...closer, model: closer.today } };
    const { comparison: _, ...unscored } = file;
    const all = [file, angled, lost, review('worse', 'one'), unscored].map((f) => of(f));
    expect(new Set([...all, of(file, other), of()]).size).toBe(all.length + 2);
  });

  // many commands hash the tree while a person commits in it
  it("never writes git's index, which a commit running beside it locks", async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'pipeline/lib/towers'), { recursive: true });
    const shape = join(dir, 'pipeline/lib/towers/a.ts');
    writeFileSync(shape, 'export {};\n');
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

/** The modules of sfh_lidar that a Python file imports, in any of the ways to write it. */
function sfhImports(text: string): string[] {
  const found = new Set<string>();
  const joined = text
    .replace(/#.*$/gm, '')
    .replace(/\(([^()]*)\)/g, (_, inner: string) => ` ${inner.replace(/\s+/g, ' ')}`)
    .replace(/\\\n/g, ' ');
  const names = (list: string) => list.split(',').map((n) => n.trim().split(/\s+/)[0]);
  for (const m of joined.matchAll(/^\s*from\s+(?:sfh_lidar|\.)\s+import\s+(.+)$/gm))
    for (const n of names(m[1])) if (n) found.add(n);
  for (const m of joined.matchAll(/^\s*from\s+(?:sfh_lidar)?\.(\w+)\s+import\b/gm)) found.add(m[1]);
  for (const m of joined.matchAll(/^\s*import\s+(.+)$/gm))
    for (const n of names(m[1])) if (n.startsWith('sfh_lidar.')) found.add(n.split('.')[1]);
  return [...found].sort();
}

describe('roofPointsCodeHash', () => {
  it('its check reads every way to import a module', () => {
    const python = [
      'from sfh_lidar import a, b as bee  # not c',
      'from sfh_lidar import (',
      '  d,',
      '  e,',
      ')',
      'from sfh_lidar.f import thing',
      'import sfh_lidar.g, os, sfh_lidar.h as aitch',
      'from . import i',
      'from .j import thing',
      'def late():',
      '  from sfh_lidar import k',
      '  import sfh_lidar.l',
      'import numpy'
    ].join('\n');
    expect(sfhImports(python)).toEqual([...'abdefghijkl']);
  });

  it('covers every module the point stream imports, and not the decode', () => {
    const root = join(__dirname, '../..');
    const PY = 'pipeline/lidar-raster/sfh_lidar';
    const reached = new Set<string>();
    const follow = (name: string): void => {
      if (reached.has(name)) return;
      reached.add(name);
      for (const m of sfhImports(readFileSync(join(root, PY, `${name}.py`), 'utf8'))) follow(m);
    };
    follow('__init__');
    follow('roofpoints');
    const python = ROOF_POINTS_CODE_PATHS.filter((p) => p.endsWith('.py')).sort();
    expect(python).toEqual([...reached].map((n) => `${PY}/${n}.py`).sort());
    expect(ROOF_POINTS_CODE_PATHS).toContain('pipeline/lidar-raster/uv.lock');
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

describe('decksCodeHash', () => {
  it('covers the decks step, its library, the roads read, the codec and the Python', () => {
    expect(DECKS_CODE_PATHS).toEqual([
      'pipeline/steps/decks.ts',
      'pipeline/steps/decks-reuse.ts',
      'pipeline/decks-config.ts',
      'pipeline/lib/decks',
      'pipeline/sources/overture-roads.ts',
      'pipeline/sources/land.ts',
      'pipeline/structures.ts',
      'src/lib/data/decks-codec.ts',
      'pipeline/lidar-raster/sfh_decks',
      'pipeline/lidar-raster/sfh_lidar',
      'pipeline/lidar-raster/pyproject.toml',
      'pipeline/lidar-raster/uv.lock'
    ]);
  });

  it('holds every module outside pipeline/ whose code the decks step runs', () => {
    const root = join(__dirname, '../..');
    const covers = (entry: string, mod: string) =>
      /\.(ts|toml|lock)$/.test(entry) ? mod === entry : mod.startsWith(`${entry}/`);
    const covered = (mod: string) => DECKS_CODE_PATHS.some((p) => covers(p, mod));
    // As for the roofs: the step's own infrastructure under pipeline/ is not followed.
    const reached = runtimeModules(
      root,
      ['pipeline/steps/decks.ts', 'pipeline/steps/decks-reuse.ts'],
      covered
    );
    expect(reached).toContain('src/lib/data/decks-codec.ts');
    expect(reached).toContain('pipeline/lib/decks/lines.ts');
    expect(reached).toContain('pipeline/structures.ts');
    const outside = [...reached].filter((m) => !m.startsWith('pipeline/') && !covered(m)).sort();
    expect(outside).toEqual([]);
  });

  it('changes with the Python and the lines, not with a test or how build draws them', async () => {
    const { dir, git } = tempRepo();
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    write('pipeline/lidar-raster/sfh_decks/heights.py', 'a = 1\n');
    write('pipeline/lib/decks/land.ts', 'export const a = 1;\n');
    write('pipeline/lib/decks/sides.ts', 'export const a = 1;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'decks');
    const clean = await decksCodeHash(dir);
    expect(clean).toMatch(/^[0-9a-f]{64}$/);
    write('pipeline/lidar-raster/tests/test_decks.py', 'b = 1\n');
    write('pipeline/lib/decks/land.ts', 'export const a = 2;\n');
    write('pipeline/lib/decks/sides.ts', 'export const a = 2;\n');
    write('pipeline/lidar-raster/sfh_ground/compose.py', 'c = 1\n');
    expect(await decksCodeHash(dir)).toBe(clean);
    write('pipeline/lidar-raster/sfh_decks/heights.py', 'a = 2\n');
    expect(await decksCodeHash(dir)).not.toBe(clean);
  });
});

describe('outlinesCodeHash', () => {
  it('holds every module the outlines step runs but the shared infrastructure', () => {
    const covered = (mod: string) =>
      OUTLINES_CODE_PATHS.some((p) => mod === p || mod.startsWith(`${p}/`));
    const reached = runtimeModules(
      REPO_ROOT,
      ['pipeline/steps/outlines.ts', 'pipeline/steps/outlines-reuse.ts'],
      covered
    );
    expect(reached).toContain('pipeline/lib/outlines/derive.ts');
    // The land the lots are cut to is read by way of the sources.
    expect(reached).toContain('pipeline/sources/land.ts');
    // Not followed: a new module here belongs in OUTLINES_CODE_PATHS unless it is of the same kind.
    expect([...reached].filter((m) => !covered(m)).sort()).toEqual([
      // Artifacts, their files and their gates: the lock and the inputs hold what they read.
      'pipeline/lib/boxes-index.ts',
      'pipeline/lib/derived-entry.ts',
      'pipeline/lib/duck.ts',
      // What is kept of earlier runs: the same whether it was made or kept.
      'pipeline/lib/kept-code.ts',
      'pipeline/lib/kept.ts',
      'pipeline/lib/key-lock.ts',
      'pipeline/lib/lock.ts',
      // Reads the bytes of the basemap's file for `land.ts`.
      'pipeline/lib/pmtiles-file.ts',
      'pipeline/lib/raw.ts',
      // The SQL files it runs are covered.
      'pipeline/lib/sql.ts',
      'pipeline/lib/version.ts',
      // The LiDAR lock and the release check: neither changes what a run reads.
      'pipeline/sources/lidar.ts',
      'pipeline/sources/overture.ts',
      // The storey height among the SQL's settings: it gives heights, no outline.
      'src/lib/generator/constants.ts'
    ]);
  });

  it('changes with the rules and the SQL, not with the answers, the moves or a test', async () => {
    const { dir, git } = tempRepo();
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    };
    write('pipeline/lib/outlines/choose.ts', 'export const a = 1;\n');
    write('pipeline/sql/35_outlines.sql', 'SELECT 1;\n');
    write('pipeline/outlines/answers.tsv', 'a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'outlines');
    const clean = await outlinesCodeHash(dir);
    expect(clean).toMatch(/^[0-9a-f]{64}$/);
    write('pipeline/outlines/answers.tsv', 'b\n');
    write('pipeline/outlines/moves.tsv', 'b\n');
    write('pipeline/test/outlines-choose.test.ts', 'b\n');
    expect(await outlinesCodeHash(dir)).toBe(clean);
    write('pipeline/sql/35_outlines.sql', 'SELECT 2;\n');
    expect(await outlinesCodeHash(dir)).not.toBe(clean);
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
      'pipeline/lib/towers/drawn.ts',
      'pipeline/lib/towers/review-form.ts',
      'pipeline/lib/towers/shape.ts',
      'pipeline/lib/towers/items',
      'pipeline/steps/render-boxes.ts',
      'pipeline/sql/76_render_boxes.sql',
      'pipeline/config/map-sql-vars.ts',
      'pipeline/sources/normalise-addresses.ts',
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
      'pipeline/lib/build-error.ts',
      'pipeline/lib/derived-entry.ts',
      'pipeline/lib/duck.ts',
      'pipeline/lib/exec.ts',
      'pipeline/lib/ground/artifact.ts',
      'pipeline/lib/key-lock.ts',
      'pipeline/lib/lidar/artifact.ts',
      'pipeline/lib/lock.ts',
      'pipeline/lib/outlines/artifact.ts',
      'pipeline/lib/outlines/gate.ts',
      'pipeline/lib/raw.ts',
      'pipeline/lib/solids/artifact.ts',
      'pipeline/lib/version.ts',
      // For loadSolidsDb. The boxes' rendering it runs, render-boxes.ts and its SQL, is covered.
      // The sources' normalising and 50_clip.sql, which it also runs and which decide what is read
      // here, are in no list: a change there needs `fronts --force`. The addresses' own reader is
      // covered, and takes its helpers from normalise.ts.
      'pipeline/sources/normalise.ts',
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
      'pipeline/fronts/guess-model.json',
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
      'pipeline/lib/boxes',
      'pipeline/lib/lidar-named.ts',
      'pipeline/lib/near-index.ts',
      'pipeline/steps/boxes.ts',
      'pipeline/boxes-config.ts',
      'pipeline/project-records/union-find.ts',
      'pipeline/lib/road-lots.ts',
      'pipeline/geom.ts',
      'pipeline/sql/30_buildings.sql',
      'pipeline/sql/35_outlines.sql',
      'pipeline/sql/40_heights.sql'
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
  it('is the version of the repo lock', async () => {
    const { dir } = tempRepo();
    writeLock(dir);
    expect(await treeDatasetVersion(dir)).toBe(datasetVersion(dir, lock()));
    expect(await treeDatasetVersion(dir)).toMatch(/^2026-10-10-[0-9a-f]{8}$/);
  });

  it('is the same in a clean checkout and a dirty tree with the same bytes', async () => {
    const { dir, git } = tempRepo();
    writeLock(dir);
    const before = await treeDatasetVersion(dir);
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    const dirty = await treeDatasetVersion(dir);
    expect(dirty).not.toBe(before);
    git('commit', '-q', '-am', 'change');
    expect(await treeDatasetVersion(dir)).toBe(dirty);
  });

  it.each(['pipeline/sim.ts', 'pipeline/map.ts', 'src/lib/data/b.ts'])(
    'moves with %s',
    async (file) => {
      const { dir } = tempRepo();
      writeLock(dir);
      const before = await treeDatasetVersion(dir);
      writeFileSync(join(dir, file), 'export const changed = 1;\n');
      expect(await treeDatasetVersion(dir)).not.toBe(before);
    }
  );

  it('does not move with upload code, the command line or the order of the build', () => {
    const files = ['pipeline/steps/upload.ts', 'pipeline/cli.ts', 'pipeline/steps/build.ts'];
    const tree = treeReader(REPO_ROOT);
    const own = readLock(join(REPO_ROOT, 'pipeline/sources.lock.json'));
    const edited: ReadFile = (path) => (files.includes(path) ? `${tree(path)}\n` : tree(path));
    expect(datasetVersion(REPO_ROOT, own, edited)).toBe(datasetVersion(REPO_ROOT, own));
  });

  it('follows the shapes of the solids, not the code that made them', () => {
    const own = readLock(join(REPO_ROOT, 'pipeline/sources.lock.json'));
    const version = datasetVersion(REPO_ROOT, own);
    /** The lock after a run that gave the file `name` other bytes. */
    const after = (name: string, retrievedAt?: string): Lock => ({
      sources: own.sources.map((s) =>
        s.id === 'building-solids'
          ? {
              ...s,
              upstreamVersion: 'another',
              retrievedAt: retrievedAt ?? s.retrievedAt,
              files: s.files.map((f) =>
                f.name === `building-solids/${name}` ? { ...f, sha256: 'e'.repeat(64) } : f
              )
            }
          : s
      )
    });
    expect(datasetVersion(REPO_ROOT, after('inputs.json'))).toBe(version);
    expect(datasetVersion(REPO_ROOT, after('pieces.parquet'))).not.toBe(version);
    // the manifest prints the day, so `solids` keeps it when its products are the same
    expect(datasetVersion(REPO_ROOT, after('inputs.json', '2020-01-01T00:00:00.000Z'))).not.toBe(
      version
    );
  });

  it('throws naming the lock when it is missing', async () => {
    const { dir } = tempRepo();
    await expect(treeDatasetVersion(dir)).rejects.toThrow(/sources\.lock\.json/);
  });
});

describe('keyFilesDirty', () => {
  it('is empty for a clean tree, an untracked lock, and changes to files in no key', async () => {
    const { dir } = tempRepo();
    writeLock(dir);
    writeFileSync(join(dir, 'README.md'), 'x\n');
    writeFileSync(join(dir, 'pipeline/steps/upload.ts'), 'export const u = 2;\n');
    writeFileSync(join(dir, 'src/lib/data/unused.ts'), 'export const n = 4;\n');
    expect(await keyFilesDirty(dir)).toEqual([]);
  });

  it("lists a changed module of a group's and of the manifest's, and a new one", async () => {
    const { dir } = tempRepo();
    writeFileSync(join(dir, 'pipeline/map.ts'), "import './new';\n");
    writeFileSync(join(dir, 'pipeline/new.ts'), 'export {};\n');
    writeFileSync(join(dir, 'src/lib/data/b.ts'), 'export {};\n');
    expect((await keyFilesDirty(dir)).sort()).toEqual([
      ' M pipeline/map.ts',
      ' M src/lib/data/b.ts',
      '?? pipeline/new.ts'
    ]);
  });

  it('lists a declared file that came or went', async () => {
    const { dir, git } = tempRepo();
    mkdirSync(join(dir, 'pipeline/sql'));
    writeFileSync(join(dir, 'pipeline/sql/10_parcels.sql'), 'SELECT 1;\n');
    expect(await keyFilesDirty(dir)).toEqual([expect.stringMatching(/^\?\? pipeline\/sql\//)]);
    git('add', '.');
    git('commit', '-q', '-m', 'sql');
    expect(await keyFilesDirty(dir)).toEqual([]);
    rmSync(join(dir, 'pipeline/sql/10_parcels.sql'));
    expect(await keyFilesDirty(dir)).toEqual([' D pipeline/sql/10_parcels.sql']);
  });
});
