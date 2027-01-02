import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from '../../steps/build';
import {
  DECKS,
  fake,
  keptKey,
  liveBuild,
  newCache,
  publishedFrom,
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
  cache = newCache();
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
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
