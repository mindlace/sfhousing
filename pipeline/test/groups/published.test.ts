import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { fetchPublished, groupListUrl } from '../../groups/published';
import { saveGroup, type GroupList } from '../../groups/saved';
import { addressFiles, namesUnder } from '../../lib/content-address';
import {
  MADE_WITH,
  newCache,
  publishedFrom,
  runSimulation,
  runShared,
  site,
  tmp
} from '../helpers/fake-groups';
import type { GroupInput } from '../../groups/part';

const KEY = '0123456789abcdef';
const URL = groupListUrl('simulation', KEY);
const ORIGIN = 'https://staging.example';
let list: GroupList;
let served: Record<string, string | Uint8Array> = {};

beforeAll(async () => {
  const before = process.env.SFH_CACHE_DIR;
  const cache = newCache();
  const dir = tmp('made');
  const from = { outDir: join(dir, 'files'), workingDir: join(dir, 'working') };
  const part = await runSimulation(from as unknown as GroupInput, await runShared());
  list = {
    schema: 1,
    group: 'simulation',
    key: KEY,
    files: await addressFiles(from.outDir, namesUnder(from.outDir)),
    checkFiles: await addressFiles(from.workingDir, [
      'project-histories.json',
      'record-targets.json'
    ]),
    part,
    packages: MADE_WITH
  };
  await saveGroup(list, from);
  served = publishedFrom(cache);
  process.env.SFH_CACHE_DIR = before;
});

const get = (files: Record<string, string | Uint8Array>, dir = tmp('fetched')) => ({
  dir,
  run: () =>
    fetchPublished('simulation', KEY, { origin: ORIGIN, fetchImpl: site(files).fetchImpl, dir })
});
const urlOf = (name: string) =>
  [...list.files, ...list.checkFiles].find((f) => f.name === name)!.url;

describe('fetchPublished', () => {
  it('gives the list and its files, the check files among the working ones', async () => {
    const { dir, run } = get(served);
    expect(await run()).toEqual(list);
    expect(namesUnder(join(dir, 'files'))).toEqual(list.files.map((f) => f.name));
    expect(readdirSync(join(dir, 'working')).sort()).toEqual([
      'project-histories.json',
      'record-targets.json'
    ]);
    expect(readFileSync(join(dir, 'files/transit.json'), 'utf8')).toBe('{"t":1}');
  });

  it('gives null for a list that is not there, and only then', async () => {
    expect(await get({}).run()).toBeNull();
    const refused: typeof fetch = async () => new Response('', { status: 500 });
    const run = fetchPublished('map', KEY, { origin: ORIGIN, fetchImpl: refused, dir: tmp('no') });
    await expect(run).rejects.toThrow('answered 500');
  });

  it.each([
    ['other bytes', '{"t":2}'],
    ['fewer bytes', '{"t"']
  ])('refuses a published file with %s, naming it', async (_, text) => {
    const { dir, run } = get({ ...served, [urlOf('transit.json')]: text });
    await expect(run()).rejects.toThrow(/transit\.json: .*bytes/);
    expect(existsSync(join(dir, 'files'))).toBe(false);
  });

  it('refuses a check file with other bytes', async () => {
    const { run } = get({ ...served, [urlOf('record-targets.json')]: '{"r":2}' });
    await expect(run()).rejects.toThrow(/record-targets\.json: its bytes do not match/);
  });

  it('refuses a list with a file that is not there', async () => {
    const files = { ...served };
    delete files[urlOf('transit.json')];
    await expect(get(files).run()).rejects.toThrow(/transit\.json: answered 404/);
  });

  it.each([
    ['a page', '<html>'],
    ["another group's list", () => JSON.stringify({ ...list, group: 'map' })],
    ["another key's list", () => JSON.stringify({ ...list, key: 'f'.repeat(16) })],
    ['a name out of the folder', () => edited({ name: '../../x' })],
    ['no check files', () => JSON.stringify({ ...list, checkFiles: [] })],
    ['one check file', () => JSON.stringify({ ...list, checkFiles: [list.checkFiles[0]] })],
    ["another file's address", () => edited({ url: list.files[1].url })]
  ])('refuses %s', async (_, body) => {
    const text = typeof body === 'string' ? body : body();
    await expect(get({ ...served, [URL]: text }).run()).rejects.toThrow();
  });

  /** The list with its first file changed. */
  const edited = (over: object) =>
    JSON.stringify({ ...list, files: [{ ...list.files[0], ...over }, ...list.files.slice(1)] });

  it('asks again when an answer fails once', async () => {
    const { fetchImpl } = site(served);
    const failed = new Set<string>();
    const flaky: typeof fetch = async (input, init) => {
      const { pathname } = new globalThis.URL(String(input));
      if (failed.has(pathname)) return fetchImpl(input, init);
      failed.add(pathname);
      throw new Error('socket hang up');
    };
    const dir = tmp('flaky');
    const got = await fetchPublished('simulation', KEY, { origin: ORIGIN, fetchImpl: flaky, dir });
    expect(got).toEqual(list);
  });
});
