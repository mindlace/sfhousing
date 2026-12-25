// The finished groups this machine keeps, each under its key in the shared cache, for every
// worktree: `<cache root>/products/<group>/<key>/` with `group.json`, `files/` and `working/`.
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { tempSibling } from '../lib/atomic';
import { BuildError } from '../lib/build-error';
import { cacheRoot } from '../lib/cache-root';
import {
  addressFiles,
  hashFile,
  isContentUrl,
  namesUnder,
  type AddressedFile
} from '../lib/content-address';
import { copyFiles } from '../lib/copy-file';
import type { GroupName } from './declare';
import type { MapPart, SimulationPart } from './part';

/**
 * A group's own list of what it made: what is published of it beside its files. It is never
 * replaced once it is published, so it holds nothing of the machine but what `packages` says.
 */
export interface GroupList {
  schema: 1;
  group: GroupName;
  key: string;
  files: AddressedFile[];
  /** The record check's files, by their names among the working files; none of the map's. */
  checkFiles: AddressedFile[];
  part: SimulationPart | MapPart;
  /**
   * What made the group that its key does not cover (docs/dev/pipeline.md): the installed version
   * of each package its code imports, `node`, `platform`, and the `tippecanoe` it ran.
   */
  packages: Record<string, string>;
}

/** Where a group's files are: the published ones and the working ones. */
export interface GroupFolders {
  outDir: string;
  workingDir: string;
}

export interface SavedGroup {
  dir: string;
  list: GroupList;
  /** Every working file is there: a copy that was published has only `checkFiles`. */
  hasWorkingFiles: boolean;
  /** The names under `working/`. */
  workingFiles: readonly string[];
}

/** The working files that are published with a group, for the record check. */
export const CHECK_FILES_OF: Record<GroupName, readonly string[]> = {
  simulation: ['project-histories.json', 'record-targets.json'],
  map: []
};

/** A path under a folder, never out of it. */
const nameSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/);
const hashedSchema = z.object({
  name: nameSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().nonnegative()
});
const addressedSchema = hashedSchema.extend({ url: z.string().refine(isContentUrl) });
const partSchema = z.looseObject({
  counts: z.record(z.string(), z.number()),
  warnings: z.array(z.string()),
  sharedWarnings: z.number().int().nonnegative(),
  timings: z.record(z.string(), z.number()),
  wrote: z.record(z.string(), z.boolean())
});
const PART_SCHEMAS = {
  simulation: partSchema.extend({
    chunks: z.array(z.looseObject({ cellId: z.string(), path: z.string() })),
    reencodeIdentical: z.boolean(),
    checks: z.array(z.looseObject({ id: z.string(), ok: z.boolean() }))
  }),
  map: partSchema.extend({
    overtureContrib: z.array(z.object({ dataset: z.string(), n: z.number() })),
    decks: z
      .object({
        bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
        lists: z.record(z.string(), z.array(z.unknown()))
      })
      .optional()
  })
};

/** `json` as the list of `group` under `key`; throws when it is anything else. */
export function parseGroupList(json: unknown, group: GroupName, key: string): GroupList {
  const schema = z.object({
    schema: z.literal(1),
    group: z.literal(group),
    key: z.literal(key),
    files: z.array(addressedSchema).min(1),
    checkFiles: z.array(addressedSchema),
    part: PART_SCHEMAS[group],
    packages: z.object({ node: z.string(), platform: z.string() }).catchall(z.string())
  });
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new Error(
      `not the list of ${group} ${key}: ${issue.path.join('.') || 'the file'}: ${issue.message}`
    );
  }
  const names = parsed.data.checkFiles.map((f) => f.name).sort();
  const wanted = [...CHECK_FILES_OF[group]].sort();
  if (names.join() !== wanted.join())
    throw new Error(
      `not the list of ${group} ${key}: its check files are ${names.join(', ') || 'none'}, ` +
        `not ${wanted.join(', ') || 'none'}`
    );
  // As it was read: a parsed copy has its fields in another order.
  return json as GroupList;
}

/** Names the first of `files` that `now`, the same files hashed again, does not match. */
export function changedFile(
  files: readonly { name: string; sha256: string; bytes: number; url?: string }[],
  now: readonly { name: string; sha256: string; bytes: number; url?: string }[]
): string | null {
  const byName = new Map(now.map((f) => [f.name, f]));
  const other = files.find((f) => {
    const is = byName.get(f.name);
    return !is || is.sha256 !== f.sha256 || is.bytes !== f.bytes || is.url !== f.url;
  });
  return other?.name ?? null;
}

/**
 * A saved copy that cannot be used, and why: it is not what was saved, or it did not arrive whole
 * in the folder it was copied to.
 */
export class DamagedGroupError extends BuildError {
  /** The copy was replaced or removed while it was read, and nothing is known to be wrong. */
  readonly moved: boolean;
  constructor(message: string, opts: ErrorOptions & { moved?: boolean } = {}) {
    super(message, opts);
    this.moved = opts.moved ?? false;
  }
}

/** A whole copy whose files did not arrive in a folder: the message names it and what failed. */
class NotCopiedError extends Error {}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const productsDir = (): string => join(cacheRoot(), 'products');
const groupDir = (group: GroupName, key: string): string => join(productsDir(), group, key);
/** Held by the build that makes the group, so that a second build waits and uses the result. */
export const groupLockFile = (group: GroupName, key: string): string =>
  join(productsDir(), group, `.${key}.lock`);

const foldersIn = (dir: string): GroupFolders => ({
  outDir: join(dir, 'files'),
  workingDir: join(dir, 'working')
});

const recordSchema = z.object({
  list: z.unknown(),
  hasWorkingFiles: z.boolean(),
  working: z.array(hashedSchema)
});

/** What `group.json` holds. */
export interface SavedRecord {
  list: GroupList;
  hasWorkingFiles: boolean;
  /** Every file under `working/`. */
  working: z.infer<typeof hashedSchema>[];
}

const hashOf = (json: string): string => createHash('sha256').update(json).digest('hex');

/** The text of `group.json`: the record, and last the sha256 of the record's own JSON. */
export const recordText = (record: SavedRecord): string =>
  JSON.stringify({ ...record, sha256: hashOf(JSON.stringify(record)) });

/** The record in a copy's folder; throws unless it is the one that was saved. */
function readRecord(dir: string, group: GroupName, key: string): SavedRecord {
  const text = readFileSync(join(dir, 'group.json'), 'utf8');
  const { sha256, ...content } = JSON.parse(text) as Record<string, unknown>;
  if (sha256 !== hashOf(JSON.stringify(content)))
    throw new Error('group.json does not have the hash it was saved with');
  const record = recordSchema.parse(content);
  const list = parseGroupList(record.list, group, key);
  const missing = list.checkFiles.find((f) => !record.working.some((w) => w.name === f.name));
  if (missing) throw new Error(`${missing.name} is not among its working files`);
  return { ...record, list };
}

/** Throws unless the files in `at` are those of `record`. */
async function holdTo(record: SavedRecord, at: GroupFolders): Promise<void> {
  const names = record.list.files.map((f) => f.name);
  const working: SavedRecord['working'] = [];
  for (const { name } of record.working)
    working.push({ name, ...(await hashFile(join(at.workingDir, name))) });
  const changed =
    changedFile(record.list.files, await addressFiles(at.outDir, names)) ??
    changedFile(record.working, working);
  if (changed !== null) throw new Error(`${changed} does not have the bytes that were saved`);
}

/** The copy of `group` under `key` once `check` has passed on its record; null when none is kept. */
async function keptCopy(
  group: GroupName,
  key: string,
  check: (record: SavedRecord, own: GroupFolders) => Promise<void>
): Promise<SavedGroup | null> {
  const dir = groupDir(group, key);
  // Every save makes a folder of its own, so another number means another copy.
  const folder = () => statSync(dir, { throwIfNoEntry: false })?.ino;
  const read = folder();
  if (read === undefined) return null;
  try {
    const record = readRecord(dir, group, key);
    await check(record, foldersIn(dir));
    const { list, hasWorkingFiles } = record;
    return { dir, list, hasWorkingFiles, workingFiles: record.working.map((f) => f.name) };
  } catch (e) {
    // A full disk says nothing about the copy.
    if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw e;
    if (folder() !== read)
      throw new DamagedGroupError(
        `the saved copy ${dir} was replaced or removed while it was read`,
        {
          cause: e,
          moved: true
        }
      );
    if (e instanceof NotCopiedError)
      throw new DamagedGroupError(`the saved copy ${dir} could not be copied to ${e.message}`, {
        cause: e.cause
      });
    throw new DamagedGroupError(`the saved copy ${dir} is damaged: ${messageOf(e)}`, { cause: e });
  }
}

/**
 * The copy of `group` kept under `key`, every file of it checked against its hash; null when none
 * is kept. Throws a `DamagedGroupError`, which names the copy and what is wrong, when it is not
 * whole, and one that is `moved` when another build replaced the copy meanwhile.
 */
export function savedGroup(group: GroupName, key: string): Promise<SavedGroup | null> {
  return keptCopy(group, key, holdTo);
}

/**
 * Copies the files of the saved group to the folders `to`, and checks what arrived there against
 * its hashes: another build may replace the copy meanwhile. When they do not arrive and the copy
 * is whole, the error says that the folder failed. Otherwise as `savedGroup`.
 */
export function takeGroup(
  group: GroupName,
  key: string,
  to: GroupFolders
): Promise<SavedGroup | null> {
  return keptCopy(group, key, async (record, from) => {
    try {
      copyGroup(record, from, to);
      await holdTo(record, to);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOSPC') throw e;
      // It throws when the copy itself is at fault.
      await holdTo(record, from);
      throw new NotCopiedError(`${dirname(to.outDir)}: ${messageOf(e)}`, { cause: e });
    }
  });
}

function copyGroup(
  record: Pick<SavedRecord, 'list'> & { working: readonly { name: string }[] },
  from: GroupFolders,
  to: GroupFolders
): void {
  for (const dir of [to.outDir, to.workingDir]) mkdirSync(dir, { recursive: true });
  const names = record.list.files.map((f) => f.name);
  copyFiles(from.outDir, to.outDir, names);
  copyFiles(
    from.workingDir,
    to.workingDir,
    record.working.map((f) => f.name)
  );
}

/**
 * Keeps a finished group: the files `list` names, from `from.outDir`, and every working file. It
 * is written beside its place and renamed, so a build that stops leaves no half a copy there; one
 * already kept under the key is replaced. `hasWorkingFiles` is false for a published copy.
 */
export async function saveGroup(
  list: GroupList,
  from: GroupFolders & { hasWorkingFiles?: boolean }
): Promise<SavedGroup> {
  const dir = groupDir(list.group, list.key);
  const hidden = join(dirname(dir), `.${list.key}`);
  const [written, replaced] = [tempSibling(hidden), tempSibling(hidden)];
  try {
    const to = foldersIn(written);
    const names = namesUnder(from.workingDir);
    copyGroup({ list, working: names.map((name) => ({ name })) }, from, to);
    const working: SavedRecord['working'] = [];
    for (const name of names)
      working.push({ name, ...(await hashFile(join(to.workingDir, name))) });
    const record = { list, hasWorkingFiles: from.hasWorkingFiles ?? true, working };
    writeFileSync(join(written, 'group.json'), recordText(record));
    if (existsSync(dir)) renameSync(dir, replaced);
    renameSync(written, dir);
  } finally {
    rmSync(written, { recursive: true, force: true });
    rmSync(replaced, { recursive: true, force: true });
  }
  const saved = await savedGroup(list.group, list.key);
  if (!saved) throw new BuildError(`${dir} is gone just after it was saved`);
  return saved;
}
