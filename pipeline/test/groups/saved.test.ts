import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MapPart } from '../../groups/part';
import {
  parseGroupList,
  saveGroup,
  savedGroup,
  takeGroup,
  type GroupList
} from '../../groups/saved';
import { addressFiles, namesUnder } from '../../lib/content-address';
import { DECKS, MADE_WITH, newCache, resaved, tmp } from '../helpers/fake-groups';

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
    packages: MADE_WITH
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
    expect(await takeGroup('map', KEY, to)).toEqual(saved);
    expect(await takeGroup('map', 'f'.repeat(16), to)).toBeNull();
    expect(readdirSync(to.outDir)).toEqual(['buildings.pmtiles']);
    expect(readdirSync(to.workingDir)).toEqual(['render-pieces.parquet']);
  });

  it('say that the folder failed, not the copy, when a file cannot be written there', async () => {
    const { list, from } = await finished('tiles');
    const { dir } = await saveGroup(list, from);
    const to = { outDir: join(tmp('to'), 'files'), workingDir: join(tmp('to'), 'working') };
    writeFileSync(to.outDir, 'a file where the folder has to be');
    const taking = takeGroup('map', KEY, to);
    await expect(taking).rejects.toThrow(`the saved copy ${dir} could not be copied to `);
    await expect(taking).rejects.toThrow(/EEXIST/);
    await expect(taking).rejects.not.toThrow(/damaged/);
    writeFileSync(join(dir, 'files/buildings.pmtiles'), 'tilez');
    await expect(takeGroup('map', KEY, to)).rejects.toThrow(/damaged: buildings\.pmtiles/);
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
    const edited = async (over: Partial<GroupList>) => {
      resaved(dir, (saved) => Object.assign(saved, list, over));
      return savedGroup('map', KEY);
    };
    await expect(edited({ key: 'f'.repeat(16) })).rejects.toThrow(/damaged: .*key/);
    const outside = [{ ...list.files[0], name: '../working/render-pieces.parquet' }];
    await expect(edited({ files: outside })).rejects.toThrow(/damaged: .*files\.0\.name/);
    expect(existsSync(dir)).toBe(true);
  });

  it.each([
    ['another count', '"a":1', '"a":2'],
    ['another flag', '"hasWorkingFiles":true', '"hasWorkingFiles":false'],
    ['no hash', /,"sha256":"[0-9a-f]{64}"}$/, '}']
  ])('refuse a group.json with %s', async (_, was, now) => {
    const { list, from } = await finished('tiles');
    const file = join((await saveGroup(list, from)).dir, 'group.json');
    const text = readFileSync(file, 'utf8');
    expect(text).toMatch(was);
    writeFileSync(file, text.replace(was, now));
    await expect(savedGroup('map', KEY)).rejects.toThrow(/damaged: .*group\.json.*hash/);
  });

  it.each(['node', 'platform'])('refuse a list that does not say its %s', async (name) => {
    const { list } = await finished('tiles');
    const packages = { ...MADE_WITH, [name]: undefined };
    const json: unknown = JSON.parse(JSON.stringify({ ...list, packages }));
    expect(() => parseGroupList(json, 'map', KEY)).toThrow(`packages.${name}`);
  });

  it('refuse a map list that says something else of its decks', async () => {
    const { list } = await finished('tiles');
    const parsed = (decks: unknown) => () =>
      parseGroupList(JSON.parse(JSON.stringify({ ...list, part: { ...part, decks } })), 'map', KEY);
    expect(parsed(DECKS)().part).toEqual({ ...part, decks: DECKS });
    expect(parsed({ lists: DECKS.lists })).toThrow('part.decks.bounds');
    expect(parsed({ bounds: DECKS.bounds })).toThrow('part.decks.lists');
  });

  it('refuse a list whose check files are not those of its group', async () => {
    const { list } = await finished('tiles');
    const parsed = (over: object) => () =>
      parseGroupList(JSON.parse(JSON.stringify({ ...list, ...over })), 'map', KEY);
    expect(parsed({})()).toEqual(list);
    expect(parsed({ checkFiles: [{ ...list.files[0], name: 'record-targets.json' }] })).toThrow(
      /check files/
    );
  });
});
