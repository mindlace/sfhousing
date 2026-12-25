import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MapPart } from '../../groups/part';
import { copyGroup, saveGroup, savedGroup, type GroupList } from '../../groups/saved';
import { addressFiles, namesUnder } from '../../lib/content-address';
import { newCache, tmp } from '../helpers/fake-groups';

const KEY = '0123456789abcdef';
const part: MapPart = {
  counts: { a: 1 },
  warnings: [],
  sharedWarnings: 0,
  timings: {},
  overtureContrib: [],
  wrote: { meshTiles: true, ground: false }
};

const ownCache = process.env.SFH_CACHE_DIR;
let cache = '';
beforeEach(() => {
  cache = newCache();
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
});

/** A finished map whose tiles say `tiles`. */
async function finished(tiles: string) {
  const dir = tmp('finished');
  const [outDir, workingDir] = [join(dir, 'files'), join(dir, 'working')];
  for (const d of [outDir, workingDir]) mkdirSync(d);
  writeFileSync(join(outDir, 'buildings.pmtiles'), tiles);
  writeFileSync(join(workingDir, 'render-pieces.parquet'), 'pieces');
  const files = await addressFiles(outDir, namesUnder(outDir));
  const list: GroupList = {
    schema: 1,
    group: 'map',
    key: KEY,
    files,
    checkFiles: [],
    part,
    packages: {}
  };
  return { list, from: { outDir, workingDir } };
}

describe('saveGroup and savedGroup', () => {
  it('give back what was saved, and null for a key that was not', async () => {
    const { list, from } = await finished('tiles');
    const saved = await saveGroup(list, from);
    expect(saved).toEqual({
      dir: join(cache, 'products/map', KEY),
      list,
      hasWorkingFiles: true,
      workingFiles: ['render-pieces.parquet']
    });
    expect(await savedGroup('map', KEY)).toEqual(saved);
    expect(await savedGroup('map', 'f'.repeat(16))).toBeNull();
    expect(await savedGroup('simulation', KEY)).toBeNull();
    const to = { outDir: tmp('to'), workingDir: tmp('to') };
    copyGroup(saved, to);
    expect(readdirSync(to.outDir)).toEqual(['buildings.pmtiles']);
    expect(readdirSync(to.workingDir)).toEqual(['render-pieces.parquet']);
  });

  it('replace a copy whole and leave nothing beside it', async () => {
    const [one, two] = [await finished('one'), await finished('two')];
    await saveGroup(one.list, one.from);
    const { dir } = await saveGroup(two.list, two.from);
    expect(readFileSync(join(dir, 'files/buildings.pmtiles'), 'utf8')).toBe('two');
    expect(readdirSync(join(cache, 'products/map'))).toEqual([KEY]);
  });

  it('leave nothing when a file is not there to copy', async () => {
    const { list, from } = await finished('tiles');
    const gone = { ...list, files: [...list.files, { ...list.files[0], name: 'gone.bin' }] };
    await expect(saveGroup(gone, from)).rejects.toThrow('ENOENT');
    expect(readdirSync(join(cache, 'products/map'))).toEqual([]);
  });

  it('refuse a list whose bytes are others', async () => {
    const { list, from } = await finished('tiles');
    writeFileSync(join(from.outDir, 'buildings.pmtiles'), 'tilez');
    await expect(saveGroup(list, from)).rejects.toThrow(/damaged: buildings\.pmtiles/);
  });

  it("refuse another key's list under a key, and a name out of the folder", async () => {
    const { list, from } = await finished('tiles');
    const { dir } = await saveGroup(list, from);
    const file = join(dir, 'group.json');
    const record = JSON.parse(readFileSync(file, 'utf8')) as { list: GroupList };
    const edited = async (over: Partial<GroupList>) => {
      writeFileSync(file, JSON.stringify({ ...record, list: { ...record.list, ...over } }));
      return savedGroup('map', KEY);
    };
    await expect(edited({ key: 'f'.repeat(16) })).rejects.toThrow(/damaged: .*key/);
    const outside = [{ ...list.files[0], name: '../working/render-pieces.parquet' }];
    await expect(edited({ files: outside })).rejects.toThrow(/damaged: .*files\.0\.name/);
    expect(existsSync(dir)).toBe(true);
  });
});
