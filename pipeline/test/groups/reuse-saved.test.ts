import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupLockFile } from '../../groups/saved';
import { withKeyLock } from '../../lib/key-lock';
import { build } from '../../steps/build';
import {
  contents,
  fake,
  keptKey,
  liveBuild,
  newCache,
  resaved,
  resetFakes,
  tmp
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

const ownCache = process.env.SFH_CACHE_DIR;
let cache = '';
beforeEach(() => {
  resetFakes();
  copying.before = copying.after = null;
  cache = newCache();
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
});

describe('a build with groups saved', () => {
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
});
