import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupLockFile } from '../../groups/saved';
import { FRONTS_ID } from '../../lib/fronts/artifact';
import { withKeyLock } from '../../lib/key-lock';
import { readLock, writeLock, type LockEntry } from '../../lib/lock';
import { BOXES_ID } from '../../lib/lidar/artifact';
import { OUTLINES_ID } from '../../lib/outlines/artifact';
import { DECKS_ID } from '../../lib/decks/artifact';
import { GROUND_ID } from '../../lib/ground/artifact';
import { SOLIDS_ID } from '../../lib/solids/artifact';
import { LIDAR_LOCK } from '../../sources/lidar';
import { build, buildChoices, staleWarnings, type BuildOpts } from '../../steps/build';
import {
  contents,
  DECKS,
  fake,
  keptKey,
  liveBuild,
  liveLock,
  newCache,
  publishedFrom,
  resaved,
  resetFakes,
  site,
  tmp
} from '../helpers/fake-groups';
import { MINI } from '../helpers';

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
/** Runs once, just before or just after a group's files are copied. */
const copying = vi.hoisted(() => ({
  before: null as ((from: string) => void) | null,
  after: null as ((to: string) => void) | null
}));
vi.mock('../../lib/copy-file', async (original) => {
  const real = await original<typeof import('../../lib/copy-file')>();
  return {
    ...real,
    copyFiles: (from: string, to: string, names: readonly string[]) => {
      const { before, after } = copying;
      copying.before = null;
      before?.(from);
      real.copyFiles(from, to, names);
      if (after) after(to);
    }
  };
});
/** What the group keys read as once a part has run: a file edited while the build ran. */
const moved = vi.hoisted(() => ({ map: false }));
vi.mock('../../lib/group-key', async (original) => {
  const real = await original<typeof import('../../lib/group-key')>();
  return {
    ...real,
    groupKey: (...a: Parameters<typeof real.groupKey>) => {
      const key = real.groupKey(...a);
      return a[1] === 'map' && moved.map ? { ...key, key: '0'.repeat(16) } : key;
    }
  };
});

const ownCache = process.env.SFH_CACHE_DIR;
let cache = '';
beforeEach(() => {
  resetFakes();
  moved.map = false;
  copying.before = copying.after = null;
  cache = newCache();
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
});

/** Builds, and forgets which parts ran for it. */
async function first(over: Parameters<typeof liveBuild>[0] = {}): Promise<string> {
  const { outDir } = await build(liveBuild(over));
  resetFakes();
  return outDir;
}
const kept = (group: 'simulation' | 'map') => join(cache, 'products', group, keptKey(cache, group));

type Edit = (sources: LockEntry[]) => LockEntry[];
const builtFrom = (sources: LockEntry[], over: Partial<BuildOpts>) => {
  const lockPath = liveLock();
  writeLock(lockPath, { sources });
  return liveBuild({ lockPath, ...over });
};
/** A live build whose lock has gone through `edit`. */
const edited = (edit: Edit, over: Partial<BuildOpts> = {}) =>
  builtFrom(edit(readLock(liveLock()).sources), over);
/** As `edited`, of the mini's own lock, which has house fronts. */
const editedMini = (edit: Edit, over: Partial<BuildOpts> = {}) =>
  builtFrom(edit(readLock(join(MINI, 'sources.lock.json')).sources), over);
const without = (...ids: string[]) => {
  return (sources: LockEntry[]) => sources.filter((s) => !ids.includes(s.id));
};
/** Every artifact of the lock as made from another `id`: what a new one leaves behind. */
const madeFromAnother = (id: string) => (sources: LockEntry[]) =>
  sources.map((s) => ({
    ...s,
    upstreamVersion: s.upstreamVersion.replace(
      new RegExp(` ${id}=\\w{12}`),
      ` ${id}=${'0'.repeat(12)}`
    )
  }));

describe('the order in which a live build asks for its artifacts', () => {
  it.each([
    [OUTLINES_ID, 'outlines'],
    [BOXES_ID, 'boxes'],
    [DECKS_ID, 'decks'],
    [GROUND_ID, 'ground'],
    [SOLIDS_ID, 'solids']
  ])('names %s when the lock has none, and not what is made from it', async (id, command) => {
    await expect(build(edited(without(id)))).rejects.toThrow(
      new RegExp(`^no ${id} in the lock: run npm run pipeline -- ${command}$`)
    );
    expect(fake.ran).toEqual([]);
  });

  it('names the first of several that are not there', async () => {
    await expect(build(edited(without(SOLIDS_ID, GROUND_ID, DECKS_ID)))).rejects.toThrow(
      /^no bridge-decks in the lock/
    );
  });

  it.each([
    ['overture-buildings', OUTLINES_ID, 'outlines'],
    ['datasf-footprints', OUTLINES_ID, 'outlines'],
    [OUTLINES_ID, BOXES_ID, 'boxes'],
    ['protomaps-basemap', DECKS_ID, 'decks'],
    [DECKS_ID, GROUND_ID, 'ground'],
    [BOXES_ID, SOLIDS_ID, 'solids'],
    [GROUND_ID, SOLIDS_ID, 'solids']
  ])('after a new %s names %s first', async (id, artifact, command) => {
    await expect(build(edited(madeFromAnother(id)))).rejects.toThrow(
      new RegExp(`^${artifact} (was|were) derived from .*: run npm run pipeline -- ${command}$`)
    );
    expect(fake.ran).toEqual([]);
  });

  it.each([
    [BOXES_ID, FRONTS_ID, 'fronts'],
    [GROUND_ID, FRONTS_ID, 'fronts'],
    [FRONTS_ID, SOLIDS_ID, 'solids']
  ])('with house fronts, after a new %s names %s first', async (id, artifact, command) => {
    await expect(build(editedMini(madeFromAnother(id), { scratch: true }))).rejects.toThrow(
      new RegExp(`^${artifact} were derived from .*: run npm run pipeline -- ${command}$`)
    );
    expect(fake.ran).toEqual([]);
  });

  it('warns in the same order', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const sources = madeFromAnother('config')(madeFromAnother('code')(lock.sources));
    const warnings = await staleWarnings({ sources }, LIDAR_LOCK.fixture, process.cwd(), true);
    const named = warnings.map((w) => w.split(' ')[0]);
    expect(named.filter((id, i) => id !== named[i - 1])).toEqual([
      OUTLINES_ID,
      BOXES_ID,
      'building-roof-fits',
      DECKS_ID,
      GROUND_ID,
      FRONTS_ID,
      SOLIDS_ID
    ]);
  });
});

describe('the LiDAR behind the solids of a live build', () => {
  const blind = (sources: LockEntry[]) =>
    sources.map((s) => {
      const upstreamVersion = s.upstreamVersion.replace(/usgs-lidar-sf=\w{12}/, 'usgs-lidar-sf=-');
      return s.id === SOLIDS_ID ? { ...s, upstreamVersion } : s;
    });

  it('is not asked of a scratch or a fixture build', async () => {
    for (const over of [{ scratch: true }, { datasetVersion: 'fixture-0' }])
      await expect(build(editedMini(blind, over))).resolves.toBeDefined();
  });
});

describe('the house fronts of a live build', () => {
  it('are none: it builds from solids made without them, and says nothing of it', async () => {
    const opts = liveBuild();
    const { outDir } = await build(opts);
    expect(fake.ran).toEqual(['shared', 'simulation', 'map']);
    const { warnings } = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
      warnings: string[];
    };
    expect([...opts.lines, ...warnings].filter((l) => l.includes(FRONTS_ID))).toEqual([]);
  });

  it('are refused, as the credit of their photos is gone', async () => {
    await expect(build(editedMini((sources) => sources))).rejects.toThrow(
      /^building-fronts in the lock: house fronts are not in the live dataset, .* take the entry out/
    );
    expect(fake.ran).toEqual([]);
  });

  it('left out of the lock alone, stops on the solids that have them', async () => {
    await expect(build(editedMini(without(FRONTS_ID)))).rejects.toThrow(
      /^building-solids were derived from building-fronts \w{12}, the lock has -: run npm run pipeline -- solids$/
    );
    expect(fake.ran).toEqual([]);
  });

  it('may be in a scratch or a fixture build, with readings hidden too', async () => {
    const hidden = (sources: LockEntry[]) =>
      sources.map((s) => {
        const upstreamVersion = s.upstreamVersion.replace('hide=none', `hide=${'a'.repeat(12)}`);
        return s.id === FRONTS_ID ? { ...s, upstreamVersion } : s;
      });
    for (const over of [{ scratch: true }, { datasetVersion: 'fixture-0' }])
      for (const edit of [(sources: LockEntry[]) => sources, hidden])
        await expect(build(editedMini(edit, over))).resolves.toBeDefined();
  });

  it('says on the console what is stale or missing, as the report does', async () => {
    const opts = edited(without(SOLIDS_ID), { scratch: true });
    const { outDir } = await build(opts);
    const { warnings } = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
      warnings: string[];
    };
    const said = opts.lines.filter((l) => l.startsWith('warning: '));
    expect(said).toContainEqual(expect.stringMatching(/^warning: no building-solids artifact/));
    expect(warnings).toEqual(expect.arrayContaining(said.map((l) => l.slice(9))));
    const fixture = liveBuild({ datasetVersion: 'fixture-0' });
    await build(fixture);
    expect(fixture.lines.filter((l) => l.startsWith('warning: '))).toEqual([]);
  });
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

  it.each([
    ['files/buildings.pmtiles', 'tilez'],
    ['files/buildings.pmtiles', null],
    ['files/fonts/NotoSans-Regular/0-255.pbf', 'other'],
    ['working/render-pieces.parquet', 'seceip'],
    ['group.json', '{"list":'],
    ['group.json', null]
  ])('refuses a saved copy by name when its %s is %s, then runs the group', async (file, text) => {
    const outDir = await first();
    const dir = kept('map');
    if (text === null) rmSync(join(dir, file));
    else writeFileSync(join(dir, file), text);
    const opts = liveBuild();
    const second = await build(opts);
    expect(opts.lines.join('\n')).toContain(`the saved copy ${dir} is damaged`);
    expect(fake.ran).toEqual(['shared', 'map']);
    expect(contents(second.outDir)).toEqual(contents(outDir));

    resetFakes();
    await build(liveBuild());
    expect(fake.ran).toEqual([]);
  });

  it('takes the copy that replaced the one it was reading', async () => {
    await first();
    const dir = kept('simulation');
    copying.before = (from) => {
      expect(from).toBe(join(dir, 'files'));
      rmSync(join(from, 'transit.json'));
    };
    // Its files come back once the first look has failed.
    const opts = liveBuild({
      log: (line) => {
        opts.lines.push(line);
        if (line.includes('damaged')) writeFileSync(join(dir, 'files/transit.json'), '{"t":1}');
      }
    });
    await build(opts);
    expect(opts.lines[0]).toContain(`the saved copy ${dir} is damaged`);
    expect(opts.lines[0]).toContain('transit.json');
    expect(opts.lines).toContain(`simulation ${keptKey(cache, 'simulation')}: saved`);
    expect(fake.ran).toEqual([]);
  });

  it('says that another build replaced the copy it was reading, and takes that one', async () => {
    await first();
    const dir = kept('simulation');
    const older = tmp('older');
    copying.before = () => {
      renameSync(dir, join(older, 'copy'));
      cpSync(join(older, 'copy'), dir, { recursive: true });
      // Read by the first record's hashes, the new copy is another.
      writeFileSync(join(dir, 'files/transit.json'), '{"t":2}');
      const t = createHash('sha256').update('{"t":2}').digest('hex');
      resaved(dir, ({ files }) => {
        const file = files.find((f) => f.name === 'transit.json')!;
        Object.assign(file, { sha256: t, url: `/data/files/${t}.json` });
      });
    };
    const opts = liveBuild();
    const { outDir } = await build(opts);
    expect(opts.lines[0]).toBe(
      `the saved copy ${dir} was replaced or removed while it was read. Looking again`
    );
    expect(opts.lines.join('\n')).not.toContain('damaged');
    expect(opts.lines).toContain(`simulation ${keptKey(cache, 'simulation')}: saved`);
    expect(readFileSync(join(outDir, 'transit.json'), 'utf8')).toBe('{"t":2}');
    expect(fake.ran).toEqual([]);
  });

  it('runs the group when a working file is not copied whole', async () => {
    const outDir = await first();
    copying.after = (to) => {
      const file = join(to, 'permits.parquet');
      if (to.includes('sfh-build-') && existsSync(file)) writeFileSync(file, 'permitz');
    };
    const opts = liveBuild();
    const second = await build(opts);
    expect(opts.lines[0]).toMatch(/simulation.* could not be copied to .*: permits\.parquet/);
    expect(opts.lines[0]).not.toContain('damaged');
    expect(fake.ran).toEqual(['shared', 'simulation']);
    expect(contents(second.outDir)).toEqual(contents(outDir));
  });

  it('a second build of the same key waits and reuses it', async () => {
    await first();
    const [dir, key] = [kept('simulation'), keptKey(cache, 'simulation')];
    const aside = join(tmp('aside'), key);
    renameSync(dir, aside);
    const waiting = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const opts = liveBuild({
      lockDeps: { onWait: () => waiting.resolve(), sleep: () => released.promise }
    });
    let second: Promise<unknown> = Promise.resolve();
    await withKeyLock(groupLockFile('simulation', key), async () => {
      second = build(opts);
      await Promise.race([waiting.promise, second]);
      expect(fake.ran).toEqual([]);
      renameSync(aside, dir);
    });
    released.resolve();
    await second;
    expect(fake.ran).toEqual([]);
    expect(opts.lines[0]).toMatch(/^simulation \w+: waiting for pid \d+/);
    expect(opts.lines).toContain(`simulation ${key}: saved`);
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

describe('a group is not saved', () => {
  it('when it fails a guard', async () => {
    fake.also.map = () => void readFileSync('pipeline/enrichment/market.json');
    await expect(build(liveBuild())).rejects.toThrow(/map read .*market\.json/);
    expect(existsSync(kept('simulation'))).toBe(true);
    expect(existsSync(join(cache, 'products/map'))).toBe(true);
    expect(readdirSync(join(cache, 'products/map'))).toEqual([]);
  });

  it('when a file its key covers changed while the build ran', async () => {
    fake.also.map = () => void (moved.map = true);
    const opts = liveBuild();
    await expect(build(opts)).rejects.toThrow(/map .* changed while the build ran/);
    expect(readdirSync(join(cache, 'products/map'))).toEqual([]);
    expect(readdirSync(opts.outRoot)).toEqual([]);
  });

  it('nor used with --skip-tiles, when it is the map', async () => {
    await build(liveBuild({ skipTiles: true }));
    expect(fake.ran).toEqual(['shared', 'simulation', 'map']);
    expect(existsSync(kept('simulation'))).toBe(true);
    expect(existsSync(join(cache, 'products/map'))).toBe(false);
    resetFakes();
    await first();
    await build(liveBuild({ skipTiles: true }));
    expect(fake.ran).toEqual(['shared', 'map']);
  });

  it('nor used by a fixture build', async () => {
    const none = site();
    const fixture = { datasetVersion: 'fixture-0', fetchImpl: none.fetchImpl };
    await build(liveBuild(fixture));
    await build(liveBuild(fixture));
    expect(fake.ran).toEqual([...Array(2)].flatMap(() => ['shared', 'simulation', 'map']));
    expect(none.asked).toEqual([]);
    expect(existsSync(join(cache, 'products'))).toBe(false);
  });
});

describe('the groups put together', () => {
  it('leave nothing of an earlier build of the version', async () => {
    const opts = liveBuild();
    const { outDir, datasetVersion } = await build(opts);
    const stray = [join(outDir, 'old.json'), join(opts.derivedRoot!, datasetVersion, 'old.json')];
    for (const file of stray) writeFileSync(file, 'x');
    await build(opts);
    expect(stray.filter((file) => existsSync(file))).toEqual([]);
  });

  it('stop the build when both wrote one name', async () => {
    fake.also.map = ({ outDir }) => {
      mkdirSync(outDir!, { recursive: true });
      writeFileSync(join(outDir!, 'transit.json'), 'x');
    };
    await expect(build(liveBuild())).rejects.toThrow('both groups wrote transit.json');
  });
});

describe('the manifest', () => {
  const read = (dir: string, name: string) =>
    JSON.parse(readFileSync(join(dir, name), 'utf8')) as { groups?: object };

  it("names both groups' keys, as the report does", async () => {
    const { outDir } = await build(liveBuild());
    const groups = { simulation: keptKey(cache, 'simulation'), map: keptKey(cache, 'map') };
    expect(read(outDir, 'manifest.json').groups).toEqual(groups);
    expect(read(outDir, 'report.json').groups).toEqual(groups);
  });

  it('names none for a fixture', async () => {
    const { outDir } = await build(liveBuild({ datasetVersion: 'fixture-0' }));
    expect(read(outDir, 'manifest.json')).not.toHaveProperty('groups');
    expect(read(outDir, 'report.json')).not.toHaveProperty('groups');
  });
});

describe('the bridge decks', () => {
  const read = (dir: string, name: string) =>
    JSON.parse(readFileSync(join(dir, name), 'utf8')) as { decks?: unknown };

  it('are in the manifest and the report, also when the map is reused', async () => {
    fake.decks = DECKS;
    const made = await build(liveBuild());
    const { fetchImpl } = site(publishedFrom(cache));
    resetFakes();
    const saved = await build(liveBuild());
    cache = newCache();
    const published = await build(liveBuild({ fetchImpl }));
    expect(fake.ran).toEqual([]);
    for (const { outDir } of [made, saved, published]) {
      expect(readFileSync(join(outDir, 'decks.bin'), 'utf8')).toBe('decks');
      expect(read(outDir, 'manifest.json').decks).toEqual({
        file: expect.stringMatching(/^\/data\/files\/[0-9a-f]{64}\.bin$/),
        bounds: DECKS.bounds
      });
      expect(read(outDir, 'report.json').decks).toEqual(DECKS.lists);
    }
  });

  it('are in neither when the map wrote none', async () => {
    const { outDir } = await build(liveBuild());
    expect(read(outDir, 'manifest.json')).not.toHaveProperty('decks');
    expect(read(outDir, 'report.json')).not.toHaveProperty('decks');
  });
});

describe('the report', () => {
  const report = async (over: Parameters<typeof liveBuild>[0] = {}) => {
    const { outDir } = await build(liveBuild(over));
    return JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
      groupsFrom?: object;
      timings: Record<string, number>;
    };
  };

  it('says where each group came from, and gives only the timings of what ran', async () => {
    const made = await report();
    expect(made.groupsFrom).toEqual({ simulation: 'ran', map: 'ran' });
    expect(made.timings).toMatchObject({ sql: 1, scenario: 7, tiles: 9 });

    const reused = await report();
    expect(reused.groupsFrom).toEqual({ simulation: 'saved', map: 'saved' });
    expect(Object.keys(reused.timings).sort()).toEqual(['address', 'check', 'verify']);

    const { fetchImpl } = site(publishedFrom(cache));
    cache = newCache();
    const mixed = await report({ fetchImpl, force: ['map'] });
    expect(mixed.groupsFrom).toEqual({ simulation: 'published', map: 'ran' });
    expect(mixed.timings).toMatchObject({ sql: 1, tiles: 9 });
    expect(mixed.timings).not.toHaveProperty('scenario');
  });

  it('says none of it for a fixture', async () => {
    const made = await report({ datasetVersion: 'fixture-0' });
    expect(made).not.toHaveProperty('groupsFrom');
    expect(made).not.toHaveProperty('timings');
  });
});

describe('buildChoices', () => {
  const none = { force: [], fresh: false, skipTiles: false };
  it('reads what to run and what to compare with', () => {
    expect(buildChoices([])).toEqual(none);
    expect(buildChoices(['--force', 'map'])).toEqual({ ...none, force: ['map'] });
    expect(buildChoices(['--force', 'map', '--force', 'simulation']).force).toHaveLength(2);
    expect(buildChoices(['--fresh', '--compare'])).toEqual({
      ...none,
      fresh: true,
      compare: true
    });
    expect(buildChoices(['--compare', '2026-12-24-534b9986', '--fresh']).compare).toBe(
      '2026-12-24-534b9986'
    );
    expect(buildChoices(['--fresh', '--compare=2026-12-24-534b9986']).compare).toBe(
      '2026-12-24-534b9986'
    );
    expect(buildChoices(['--force=map', '--force=simulation']).force).toHaveLength(2);
    expect(buildChoices(['--skip-tiles', '--lock', 'a.json'])).toEqual({
      ...none,
      skipTiles: true,
      lock: 'a.json'
    });
    expect(buildChoices(['--lock=a=b.json']).lock).toBe('a=b.json');
  });

  it('reads the options of `all`, which `build` does not take', () => {
    const argv = ['--release', '2026-12-01.0', '--basemap-date=20261201', '--force', 'map'];
    expect(buildChoices(argv, 'all')).toEqual({
      ...none,
      force: ['map'],
      release: '2026-12-01.0',
      basemapDate: '20261201'
    });
    expect(() => buildChoices(argv)).toThrow('--release');
  });

  it.each([
    [['--force', 'roofs'], 'roofs'],
    [['--force'], '--force'],
    [['--force', '--fresh'], '--force'],
    [['--compare'], '--fresh'],
    [['--fresh', '--compare', 'main'], 'main'],
    [['--fresh', '--compare', 'fixture-0'], 'fixture-0'],
    [['--fresh', 'map'], 'map'],
    [['--fresh', '--compare', '--skip-tiles'], '--skip-tiles'],
    [['--forse', 'map'], '--forse'],
    [['--forse=map'], '--forse'],
    [['--force='], '--force'],
    [['--force=roofs'], 'roofs'],
    [['--fresh='], '--fresh'],
    [['--fresh=yes'], 'yes'],
    [['--fresh', '--compare='], '--compare'],
    [['--fresh', '--compare=main'], 'main'],
    [['--compare=2026-12-24-534b9986'], '--fresh'],
    [['--fresh', '--compare', '--compare=2026-12-24-534b9986'], 'twice'],
    [['--skip-tiles', 'x'], 'x'],
    [['--skip-tiles=no'], 'no'],
    [['--lock'], '--lock'],
    [['--lock='], '--lock'],
    [['--lock', '--fresh'], '--lock'],
    [['--lock', 'a', '--lock', 'b'], 'twice'],
    [['map'], 'map'],
    [['-f'], '-f']
  ])('refuses %j', (argv, named) => {
    expect(() => buildChoices(argv)).toThrow(named);
  });
});
