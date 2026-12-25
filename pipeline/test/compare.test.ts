import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupList } from '../groups/saved';
import { build } from '../steps/build';
import { differingFiles } from '../steps/compare';
import {
  fake,
  keptKey,
  liveBuild,
  newCache,
  publishedFrom,
  resetFakes,
  site
} from './helpers/fake-groups';

vi.mock('../groups/shared', async () => {
  const { runShared } = await import('./helpers/fake-groups');
  return { runShared };
});
vi.mock('../groups/simulation', async () => {
  const { runSimulation } = await import('./helpers/fake-groups');
  return { runSimulation, checkFunding: () => {} };
});
vi.mock('../groups/map', async () => {
  const { runMap } = await import('./helpers/fake-groups');
  return { runMap };
});
vi.mock('../steps/check', async () => {
  const { checkDataset } = await import('./helpers/fake-groups');
  return { checkDataset };
});

const ownCache = process.env.SFH_CACHE_DIR;
let cache = '';
beforeEach(() => {
  resetFakes();
  cache = newCache();
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
});
const kept = (group: 'simulation' | 'map') => join(cache, 'products', group, keptKey(cache, group));
const compared = (over: Parameters<typeof liveBuild>[0] = {}) =>
  liveBuild({ fresh: true, compare: true, ...over });

describe('differingFiles', () => {
  const file = (name: string, of: string) => ({
    name,
    url: `/data/files/${of.repeat(64)}.json`,
    sha256: of.repeat(64),
    bytes: 1
  });
  const list = (files: GroupList['files'], checkFiles: GroupList['files'] = []) =>
    ({ files, checkFiles }) as GroupList;

  it('names each file whose bytes differ, and the ones only one side has', () => {
    const a = list([file('same', 'a'), file('b', 'b'), file('new', 'c')], [file('check', 'd')]);
    const b = list([file('same', 'a'), file('b', 'c'), file('old', 'c')], [file('check', 'e')]);
    expect(differingFiles(a, b)).toEqual([
      'b',
      'check',
      'new (only in this build)',
      'old (only in what it is compared with)'
    ]);
    expect(differingFiles(a, a)).toEqual([]);
  });
});

describe('build --fresh --compare', () => {
  it('builds both groups and passes when no file differs', async () => {
    await build(liveBuild());
    resetFakes();
    const opts = compared();
    await build(opts);
    expect(fake.ran).toEqual(['shared', 'simulation', 'map']);
    expect(opts.lines.join('\n')).toMatch(
      /no file differs from the saved simulation and the saved/
    );
  });

  it('fails naming each file whose bytes differ, and leaves the saved copy alone', async () => {
    await build(liveBuild());
    fake.tiles = 'other tiles';
    fake.also.map = ({ outDir }) => {
      rmSync(join(outDir!, 'basemap.pmtiles'));
      writeFileSync(join(outDir!, 'extra.bin'), 'x');
    };
    const opts = compared();
    const run = build(opts);
    await expect(run).rejects.toThrow(/buildings\.pmtiles\n/);
    await expect(run).rejects.toThrow(/basemap\.pmtiles \(only in what/);
    await expect(run).rejects.toThrow(/extra\.bin \(only in this build\)/);
    await expect(run).rejects.toThrow(/SIMULATION_REVISION.*MAP_REVISION/);
    expect(readFileSync(join(kept('map'), 'files/buildings.pmtiles'), 'utf8')).toBe('tiles');
    // The built files can be looked at, and not published.
    const [version] = readdirSync(opts.outRoot);
    const built = readdirSync(join(opts.outRoot, version));
    expect(built).toContain('extra.bin');
    expect(built).not.toContain('manifest.json');
    expect(built).not.toContain('report.json');
  });

  it('fails when there is nothing to compare with, before any part runs', async () => {
    await expect(build(compared())).rejects.toThrow(/nothing to compare simulation \w+ with/);
    const offline = { fetchImpl: () => Promise.reject(new Error('ENOTFOUND')) };
    await expect(build(compared(offline))).rejects.toThrow(/cannot be read: .*ENOTFOUND/);
    expect(fake.ran).toEqual([]);
  });

  it('compares with the published copy when none is saved, and then keeps the build', async () => {
    await build(liveBuild());
    const { fetchImpl } = site(publishedFrom(cache));
    cache = newCache();
    fake.tiles = 'other tiles';
    await expect(build(compared({ fetchImpl }))).rejects.toThrow('buildings.pmtiles');
    expect(() => kept('map')).toThrow('0 copies');
    fake.tiles = 'tiles';
    await build(compared({ fetchImpl }));
    expect(existsSync(join(kept('map'), 'working/render-pieces.parquet'))).toBe(true);
  });

  it('compares with a published version by the addresses in its manifest', async () => {
    const { outDir, datasetVersion } = await build(liveBuild());
    const manifest = readFileSync(join(outDir, 'manifest.json'), 'utf8');
    const { fetchImpl } = site({ [`/data/${datasetVersion}/manifest.json`]: manifest });
    const opts = compared({ compare: datasetVersion, fetchImpl });
    await build(opts);
    expect(opts.lines.join('\n')).toContain(`no file differs from ${datasetVersion}`);

    fake.tiles = 'other tiles';
    fake.also.map = ({ outDir: dir }) => {
      writeFileSync(join(dir!, 'fonts/NotoSans-Regular/0-255.pbf'), 'other font');
    };
    const other = build(compared({ compare: datasetVersion, fetchImpl }));
    await expect(other).rejects.toThrow(/\n {2}buildings\.pmtiles\n {2}fonts\//);
    await expect(build(compared({ compare: '2026-01-01-00000000', fetchImpl }))).rejects.toThrow(
      'nothing to compare with: 2026-01-01-00000000 is not published'
    );
  });

  it('refuses a version that names its files by path', async () => {
    const v = '2026-01-01-00000000';
    const text = readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8');
    const { fetchImpl } = site({
      [`/data/${v}/manifest.json`]: text.replaceAll('fixture-0', v)
    });
    await expect(build(compared({ compare: v, fetchImpl }))).rejects.toThrow('by path');
  });
});
