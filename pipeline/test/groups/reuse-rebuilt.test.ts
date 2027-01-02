import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from '../../steps/build';
import {
  contents,
  fake,
  keptKey,
  liveBuild,
  liveLock,
  newCache,
  publishedFrom,
  resaved,
  resetFakes,
  site
} from '../helpers/fake-groups';
import { first, kept } from '../helpers/reuse';

vi.mock('../../groups/shared', async () => {
  const { runShared } = await import('../helpers/fake-groups');
  return { runShared };
});
vi.mock('../../groups/simulation', async () => {
  const { runSimulation } = await import('../helpers/fake-groups');
  return { runSimulation, checkFunding: () => {} };
});
vi.mock('../../groups/map', async () => {
  const { runMap } = await import('../helpers/fake-groups');
  return { runMap };
});
vi.mock('../../steps/check', async () => {
  const { checkDataset } = await import('../helpers/fake-groups');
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

describe('a build with nothing saved', () => {
  it('runs every part, says so first, and keeps both groups', async () => {
    const opts = liveBuild();
    const { datasetVersion } = await build(opts);
    expect(fake.ran).toEqual(['shared', 'simulation', 'map']);
    // the mini's artifacts are not of the live LiDAR lock, which it says at the end
    const isWarning = opts.lines.map((l) => l.startsWith('warning: '));
    expect(isWarning.indexOf(true)).toBe(3);
    expect(isWarning.slice(3)).not.toContain(false);
    expect(opts.lines.slice(0, 3)).toEqual([
      `simulation ${keptKey(cache, 'simulation')}: will run`,
      `map ${keptKey(cache, 'map')}: will run`,
      `dataset ${datasetVersion}`
    ]);
    expect(readdirSync(join(kept('simulation'), 'working')).sort()).toEqual([
      'permits.parquet',
      'project-histories.json',
      'record-targets.json'
    ]);
    const { list } = JSON.parse(readFileSync(join(kept('map'), 'group.json'), 'utf8')) as {
      list: { packages: Record<string, string> };
    };
    expect(list.packages).toMatchObject({
      tippecanoe: '2.79.0',
      node: process.versions.node,
      platform: `${process.platform}-${process.arch}`
    });
    expect(Object.keys(list.packages)).toContain('@duckdb/node-api');
  });

  it('takes a published copy when none is saved, and saves it', async () => {
    const outDir = await first();
    const published = site(publishedFrom(cache));
    cache = newCache();
    const opts = liveBuild({ fetchImpl: published.fetchImpl });
    const second = await build(opts);
    expect(fake.ran).toEqual([]);
    expect(contents(second.outDir)).toEqual(contents(outDir));
    expect(opts.lines[0]).toMatch(/^simulation [0-9a-f]{16}: published$/);
    expect(opts.lines.join('\n')).toContain('--force simulation');
    expect(readdirSync(join(opts.derivedRoot!, second.datasetVersion)).sort()).toEqual([
      'project-histories.json',
      'record-targets.json'
    ]);

    const again = liveBuild();
    await build(again);
    expect(fake.ran).toEqual([]);
    expect(again.lines[0]).toMatch(/: saved$/);
    expect(again.lines.join('\n')).toContain('--force simulation');
  });

  it('asks for a published list past every cache, and runs quietly when there is none', async () => {
    const none = site();
    const opts = liveBuild({ fetchImpl: none.fetchImpl });
    await build(opts);
    expect(none.asked).toHaveLength(2);
    for (const url of none.asked)
      expect(url).toMatch(/^\/data\/groups\/\w+\/\w+\.json\?check=\d+$/);
    expect(opts.lines.filter((l) => !l.startsWith('warning: '))).toHaveLength(3);
  });

  it.each([
    ['cannot be reached', () => Promise.reject(new Error('getaddrinfo ENOTFOUND'))],
    ['answers an error', () => Promise.resolve(new Response('no', { status: 503 }))]
  ])('says so and runs the group when staging %s', async (_, fetchImpl) => {
    const opts = liveBuild({ fetchImpl });
    await build(opts);
    expect(fake.ran).toEqual(['shared', 'simulation', 'map']);
    expect(opts.lines[0]).toMatch(/^simulation \w+: the published copy .*(ENOTFOUND|503)/);
    expect(opts.lines.join('\n')).toMatch(/^map \w+: the published copy .*(ENOTFOUND|503)/m);
  });

  it('runs the group when a published file is not what the list says', async () => {
    const outDir = await first();
    const files = publishedFrom(cache);
    for (const [url, body] of Object.entries(files))
      if (Buffer.from(body as Uint8Array).toString() === 'tiles') files[url] = 'tilez';
    cache = newCache();
    const opts = liveBuild({ fetchImpl: site(files).fetchImpl });
    const second = await build(opts);
    expect(fake.ran).toEqual(['shared', 'map']);
    expect(opts.lines.join('\n')).toMatch(/map \w+: the published copy .*buildings\.pmtiles/);
    expect(contents(second.outDir)).toEqual(contents(outDir));
  });
});

describe('a build with groups saved', () => {
  it('runs nothing when both groups are saved, but the invariants', async () => {
    const outDir = await first();
    const none = site();
    const opts = liveBuild({ fetchImpl: none.fetchImpl });
    const second = await build(opts);
    expect(fake.ran).toEqual([]);
    expect(none.asked).toEqual([]);
    expect(fake.checked).toEqual([second.outDir]);
    expect(contents(second.outDir)).toEqual(contents(outDir));
    expect(opts.lines.slice(0, 2).every((line) => line.endsWith(': saved'))).toBe(true);
    expect(existsSync(join(opts.derivedRoot!, second.datasetVersion, 'permits.parquet'))).toBe(
      true
    );
  });

  it('asks for no tippecanoe when the map does not run', async () => {
    await first();
    const tools = {
      which: async () => null,
      run: async () => ({ stdout: '', stderr: '', code: 1 })
    };
    await build(liveBuild({ tools }));
    expect(fake.ran).toEqual([]);
    await expect(build(liveBuild({ tools, force: ['map'] }))).rejects.toThrow('no tippecanoe');
    expect(fake.ran).toEqual([]);
  });

  it('runs Shared and the map when only the map changed', async () => {
    await first();
    await build(liveBuild({ lockPath: liveLock('protomaps-fonts') }));
    expect(fake.ran).toEqual(['shared', 'map']);
  });

  it('--force simulation runs it and leaves the map', async () => {
    await first();
    await build(liveBuild({ force: ['simulation'] }));
    expect(fake.ran).toEqual(['shared', 'simulation']);
  });

  it('--fresh runs both, asks for nothing and saves them again', async () => {
    await first();
    fake.tiles = 'other tiles';
    const none = site();
    await build(liveBuild({ fresh: true, fetchImpl: none.fetchImpl }));
    expect(fake.ran).toEqual(['shared', 'simulation', 'map']);
    expect(none.asked).toEqual([]);
    expect(readFileSync(join(kept('map'), 'files/buildings.pmtiles'), 'utf8')).toBe('other tiles');
  });

  it('ignores a group whose build was killed', async () => {
    await first();
    const whole = kept('map');
    const half = join(cache, 'products/map', `.${keptKey(cache, 'map')}.tmp-1-abc`);
    renameSync(whole, half);
    rmSync(join(half, 'files/basemap.pmtiles'));
    await build(liveBuild());
    expect(fake.ran).toEqual(['shared', 'map']);
    expect(existsSync(join(whole, 'files/basemap.pmtiles'))).toBe(true);
  });

  it('names the packages a saved group was built with that differ, and reuses it', async () => {
    await first();
    resaved(kept('map'), ({ packages }) => {
      packages['@duckdb/node-api'] = '0.0.1';
      packages.node = '22.0.0';
      packages.platform = 'linux-x64';
    });
    const opts = liveBuild();
    await build(opts);
    expect(fake.ran).toEqual([]);
    const said = opts.lines.filter((line) => line.includes('@duckdb/node-api 0.0.1'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^map \w+: .*build --fresh --compare/);
    expect(said[0]).toContain(`node 22.0.0 (here ${process.versions.node})`);
    expect(said[0]).toContain(`platform linux-x64 (here ${process.platform}-${process.arch})`);
    expect(said[0]).not.toContain('sharp');
  });

  it('a build from a scratch lock with the same entries uses them too', async () => {
    await first();
    await build(liveBuild({ scratch: true }));
    expect(fake.ran).toEqual([]);
  });
});
