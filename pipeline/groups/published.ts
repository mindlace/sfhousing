// The finished groups a site serves: a list of each one's files under its key, and the files by
// their content.
import { createWriteStream, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { addressFiles, hashFile, type AddressedFile } from '../lib/content-address';
import { pastCaches, transferAll } from '../lib/content-upload';
import type { GroupName } from './declare';
import { changedFile, parseGroupList, type GroupList } from './saved';

const DOWNLOADS_AT_ONCE = 16;
const ATTEMPTS = 3;
const LIST_TIMEOUT_MS = 15_000;
const FILE_TIMEOUT_MS = 10 * 60_000;

export interface Site {
  origin: string;
  fetchImpl: typeof fetch;
}

/** Where a group's list is served. */
export const groupListUrl = (group: GroupName, key: string): string =>
  `/data/groups/${group}/${key}.json`;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Runs `attempt` until it does not throw, `ATTEMPTS` times at most. */
async function tried<T>(attempt: () => Promise<T>): Promise<T> {
  for (let left = ATTEMPTS - 1; ; left--) {
    try {
      return await attempt();
    } catch (e) {
      if (left === 0) throw e;
    }
  }
}

/**
 * The JSON the site stores at `url`; null when it answers 404 itself, asked past every cache. Any
 * other answer and a site that cannot be reached throw: neither says that nothing is published.
 */
export async function publishedJson(url: string, site: Site): Promise<unknown> {
  const address = `${site.origin.replace(/\/+$/, '')}${url}`;
  try {
    return await tried(async () => {
      const res = await site.fetchImpl(pastCaches(address), {
        signal: AbortSignal.timeout(LIST_TIMEOUT_MS)
      });
      if (res.status === 404) return null;
      if (res.status !== 200) throw new Error(`answered ${res.status}`);
      return (await res.json()) as unknown;
    });
  } catch (e) {
    throw new Error(`${address}: ${message(e)}`, { cause: e });
  }
}

/** The list of `group` published under `key`, without its files; null when there is none. */
export async function publishedList(
  group: GroupName,
  key: string,
  site: Site
): Promise<GroupList | null> {
  const url = groupListUrl(group, key);
  const json = await publishedJson(url, site);
  if (json === null) return null;
  try {
    return parseGroupList(json, group, key);
  } catch (e) {
    throw new Error(`${site.origin.replace(/\/+$/, '')}${url}: ${message(e)}`, { cause: e });
  }
}

async function download(file: AddressedFile, to: string, site: Site): Promise<void> {
  mkdirSync(dirname(to), { recursive: true });
  const res = await site.fetchImpl(pastCaches(`${site.origin.replace(/\/+$/, '')}${file.url}`), {
    signal: AbortSignal.timeout(FILE_TIMEOUT_MS)
  });
  if (res.status !== 200 || !res.body) throw new Error(`answered ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as ReadableStream), createWriteStream(to));
  const { sha256, bytes } = await hashFile(to);
  if (bytes !== file.bytes) throw new Error(`${bytes} bytes came, not ${file.bytes}`);
  if (sha256 !== file.sha256) throw new Error('its bytes do not match its sha256');
}

/**
 * Downloads the copy of `group` published under `key`: its files to `<dir>/files/`, its check
 * files to `<dir>/working/`, each held to its hash and size. Null only when the site answers 404
 * for the list; anything else that is not the whole copy throws, naming the files, and leaves
 * neither folder.
 */
export async function fetchPublished(
  group: GroupName,
  key: string,
  a: Site & { dir: string }
): Promise<GroupList | null> {
  const list = await publishedList(group, key, a);
  if (list === null) return null;
  const files = join(a.dir, 'files');
  const working = join(a.dir, 'working');
  const wanted = [
    ...list.files.map((f) => ({ ...f, to: join(files, f.name) })),
    ...list.checkFiles.map((f) => ({ ...f, to: join(working, f.name) }))
  ];
  try {
    for (const dir of [files, working]) mkdirSync(dir, { recursive: true });
    await transferAll(wanted, DOWNLOADS_AT_ONCE, (f) => tried(() => download(f, f.to, a)));
    // The fonts' address is their folder's, which no single one of them shows to be right.
    const names = list.files.map((f) => f.name);
    const changed = changedFile(list.files, await addressFiles(files, names));
    if (changed !== null) throw new Error(`${changed} is not what its address names`);
    return list;
  } catch (e) {
    rmSync(files, { recursive: true, force: true });
    rmSync(working, { recursive: true, force: true });
    throw e;
  }
}
