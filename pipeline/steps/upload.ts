import {
  constants,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { keyOfUrl } from '../../src/lib/data/address';
import { DATASET_VERSION_RE } from '../../src/lib/data/dataset-version';
import {
  manifestFiles,
  parseManifest,
  type GlyphSet,
  type Manifest
} from '../../src/lib/data/manifest';
import { FONT_STACKS } from '../config/map';
import { IMMUTABLE, STAGING_ORIGIN } from '../config/publish';
import type { GroupName } from '../groups/declare';
import { listProblems } from '../groups/list-problems';
import { groupListUrl, publishedList, type Site } from '../groups/published';
import { changedFile, savedGroup, type GroupList } from '../groups/saved';
import { buildMode } from '../lib/build-mode';
import { cacheRoot } from '../lib/cache-root';
import { addressFiles, isContentUrl, type AddressedFile } from '../lib/content-address';
import {
  PUTS_AT_ONCE,
  TransferError,
  pool,
  sendMissing,
  servedSize,
  transferAll,
  type SizeOf
} from '../lib/content-upload';
import { dirtyLines, keyFilesDirty } from '../lib/version';
import {
  lockSha256,
  rawPath,
  verifyRaw,
  type Lock,
  type LockEntry,
  type LockFile
} from '../lib/lock';
import { contentTypeFor, type R2Target } from '../lib/r2';
import { checksFiles, checksKey, listHash, otherChecksNote, recordedPass } from './checks';
import { differingFiles, differingResults } from './compare';
import { towerChecksKey, towerFilesDirty, towersPassed } from './tower-checks';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const PRIVATE = 'private, no-store';
/** manifest.json is published last, and report.json just before it. */
const MANIFEST = 'manifest.json';
const REPORT = 'report.json';
/** One range of each font stands for them all: an address by content is their whole folder's. */
const GLYPHS: GlyphSet = { stacks: Object.values(FONT_STACKS), ranges: ['0-255'] };
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
/** A key segment must match the platform's route contract and must not be a dotfile. */
const badKey = (key: string): boolean =>
  key.split('/').some((seg) => !SEGMENT_RE.test(seg) || seg.startsWith('.'));

export interface UploadArgs {
  outDir: string;
  datasetVersion: string;
  lock: Lock;
  /**
   * The LiDAR lock (pipeline/lidar.lock.json), or null/absent. Its tiles are archived like the
   * main lock's files, but guarded by one marker key (see `lidarMarkerKey`) instead of a probe per
   * tile: `R2Target.exists` downloads the object, and the tiles total gigabytes.
   */
  lidarLock?: Lock | null;
  rawDir: string;
  target: R2Target;
  /** The size of what R2 holds at an address by content; default asks staging. */
  sizeOf?: SizeOf;
  /** How the published groups' lists are asked for (default: the network, from staging). */
  fetchImpl?: typeof fetch;
  retries?: number;
  log?: (s: string) => void;
  /**
   * Repo root for the dirty-tree guard: when set (and not `local`), an upload is refused while
   * files the dataset version covers have uncommitted changes: the version would match no commit.
   * For a live version so do the files of its checks and of the towers' tests, whose pass no commit
   * would explain.
   */
  repoRoot?: string;
  /**
   * Local R2 (fixtures, dev loads): exempt from the dirty-tree guard, the scratch refusal and the
   * recorded passes of the checks and the towers.
   */
  local?: boolean;
  /** Backoff wait; injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Written after every tile of a LiDAR lock is archived; its presence skips all tile uploads. */
export function lidarMarkerKey(lidarLock: Lock): string {
  return `sources/lidar-lock-${lockSha256(lidarLock)}.json`;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
    .sort();
}

interface BuildReport {
  invariants?: { id?: unknown; ok?: unknown }[];
  tilesSkipped?: unknown;
  lockSha256?: unknown;
}

/**
 * Spec §4.9 "any failure -> nothing uploaded": the reasons `outDir` is not a publishable
 * dataset. report.json must exist with every invariant ok and tiles built; every file the
 * manifest names (chunks, both PMTiles, neighborhoods, transit, `0-255.pbf` per font stack)
 * must exist, named by content in a live version and by its readable path in a fixture; and for a
 * live version the lock being archived must be the lock that built it. Fixture versions
 * (`fixture-<n>`) archive nothing and are built from the committed mini lock, so the lock check is
 * skipped for them.
 */
export function datasetProblems(outDir: string, v: string, raw: unknown, lock: Lock): string[] {
  const problems: string[] = [];
  const live = buildMode(v) === 'live';
  let report: BuildReport | undefined;
  try {
    report = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as BuildReport;
  } catch (e) {
    problems.push(`cannot read ${outDir}/report.json (${(e as Error).message})`);
  }
  if (report) {
    const inv = Array.isArray(report.invariants) ? report.invariants : [];
    if (inv.length === 0) problems.push('report.json has no invariant results');
    for (const r of inv) if (r.ok !== true) problems.push(`invariant ${String(r.id)} failed`);
    if (report.tilesSkipped === undefined)
      problems.push('report.json has no tilesSkipped: rebuild');
    else if (report.tilesSkipped !== false)
      problems.push('built with --skip-tiles (V11 tiles skipped)');
    if (live && report.lockSha256 === undefined) {
      problems.push('report.json has no lockSha256: rebuild');
    } else if (live && report.lockSha256 !== lockSha256(lock)) {
      problems.push(
        `current lock (sha256 ${lockSha256(lock).slice(0, 12)}) is not the lock that built ${v} (${String(report.lockSha256).slice(0, 12)})`
      );
    }
  }
  let m: Manifest;
  try {
    m = parseManifest(raw);
  } catch (e) {
    problems.push((e as Error).message);
    return problems;
  }
  if (live && !m.groups)
    problems.push('manifest names no groups, whose lists an upload publishes: rebuild');
  for (const { key, name, url, optional } of manifestFiles(m, GLYPHS)) {
    if (isContentUrl(url) !== live)
      problems.push(
        `manifest names ${name} by ${url}, not by its ${live ? 'content' : 'readable path'}: rebuild`
      );
    const needed = !optional && key !== 'scenarios.fzp.frontage';
    if (needed && !existsSync(join(outDir, name)))
      problems.push(`manifest names ${url} but ${outDir}/${name} is missing`);
  }
  return problems;
}

/** Whether the report in `outDir` names another lock than `lock` as the one it was built from. */
function isOfOtherLock(outDir: string, lock: Lock): boolean {
  try {
    const text = readFileSync(join(outDir, REPORT), 'utf8');
    const built = (JSON.parse(text) as BuildReport | null)?.lockSha256;
    return typeof built === 'string' && built !== lockSha256(lock);
  } catch {
    return false;
  }
}

/** A file to publish, with the folder it is in. */
type SourceFile = AddressedFile & { dir: string };

/** One of the version's two groups, as it is published. */
interface Group {
  name: GroupName;
  list: GroupList;
  /** What the list names: its files, in the built folder, and its check files, kept with it. */
  files: SourceFile[];
  /** The folder it is kept in on this machine. */
  kept: string;
}

/** What to raise for a new key, by group. */
const REVISIONS: Record<GroupName, string> = {
  simulation: 'SIMULATION_REVISION (pipeline/config/simulation.ts)',
  map: 'MAP_REVISION (pipeline/config/map.ts)'
};

/**
 * The two groups of the live version in `outDir`, whose files are `names`, from the copies kept
 * under the keys of its manifest `m`. Throws an error that has a line a problem: a copy that is
 * not there or not whole, a list with a path of this machine, a file that the manifest, the lists
 * and the folder do not all give the same address, and one that is in no group.
 */
async function groupsOf(
  outDir: string,
  names: readonly string[],
  m: Manifest,
  keys: NonNullable<Manifest['groups']>
): Promise<Group[]> {
  const groupOf = async (name: GroupName): Promise<Group> => {
    const key = keys[name];
    const saved = await savedGroup(name, key);
    if (!saved)
      throw new Error(`${name} ${key} is not saved on this machine, so there is no list: rebuild`);
    const { list, dir } = saved;
    const text = JSON.stringify(list);
    // A list stays public as it is, for good.
    const machine = [REPO_ROOT, cacheRoot(), homedir(), tmpdir()];
    const own = machine.find((path) => text.includes(path));
    if (own) throw new Error(`the list of ${name} ${key} holds ${own}, a path of this machine`);
    const files = [
      ...list.files.map((f) => ({ ...f, dir: outDir })),
      ...list.checkFiles.map((f) => ({ ...f, dir: join(dir, 'working') }))
    ];
    return { name, list, files, kept: dir };
  };
  const [simulation, map] = [await groupOf('simulation'), await groupOf('map')];
  const listed = [...simulation.list.files, ...map.list.files];
  const own = new Set(listed.map((f) => f.name));
  const problems = [
    ...listProblems(m, { simulation: simulation.list, map: map.list }),
    ...names.filter((name) => !own.has(name)).map((name) => `${name} is in neither group's list`)
  ];
  if (problems.length > 0) throw new Error(problems.map((p) => `${p}: rebuild`).join('\n'));
  const changed = changedFile(listed, await addressFiles(outDir, [...names]));
  if (changed !== null)
    throw new Error(`${changed} does not have the bytes the manifest's address promises: rebuild`);
  return [simulation, map];
}

/** What one line names of the results that differ. */
const RESULTS_NAMED = 3;

/**
 * Whether the list of `group` is published, asked past every cache. Throws when that cannot be
 * learned, and when the published one has other files: the manifest would name files that are not
 * there, and what is published stays as it is. Says so when only what it reports is other.
 */
async function isPublished(
  group: Group,
  site: Site,
  log: (line: string) => void
): Promise<boolean> {
  const { name, list, kept } = group;
  const published = await publishedList(name, list.key, site);
  if (!published) return false;
  const other = differingFiles(list, published);
  if (other.length === 0) {
    const results = differingResults(list, published);
    const more = results.length - RESULTS_NAMED;
    const named = results.slice(0, RESULTS_NAMED).join('; ') + (more > 0 ? `; ${more} more` : '');
    if (results.length > 0)
      log(
        `${name} ${list.key}: the published list has the same files but reports ` +
          `${results.length} count(s), warning(s) or check(s) otherwise than this build: ${named}`
      );
    return true;
  }
  throw new Error(
    `${name} ${list.key} is published with other files than this build has: ${other.join(', ')}. ` +
      `When the change is meant, raise ${REVISIONS[name]}, commit it and build. When it is not, ` +
      `delete ${kept} and build without --force or --fresh, which takes the published copy`
  );
}

/**
 * Copies `f` to `copy` and holds the copy to the bytes `f`'s address promises: what is
 * put is the copy, so a change to the built file meanwhile cannot reach an address for good.
 */
async function copyChecked(f: SourceFile, copy: string): Promise<void> {
  copyFileSync(join(f.dir, f.name), copy, constants.COPYFILE_FICLONE);
  const [copied] = await addressFiles(dirname(copy), [basename(copy)]);
  if (copied.sha256 !== f.sha256) throw new Error('changed since the upload checked it: rebuild');
}

/** Whether a line of `verifyRaw` is of a file that is there with other bytes. */
const isDamage = (problem: string): boolean => problem.includes('sha256 mismatch');
const REPAIR_DOC = 'docs/dev/pipeline.md, "A damaged raw file"';

/**
 * What is wrong with the raw files of both locks, each read in full whatever its mark says: the
 * dataset was made from them. A file that is not on this machine is left to `archiveSources`.
 */
async function damagedRaw(a: UploadArgs): Promise<string[]> {
  const sources = [...a.lock.sources, ...(a.lidarLock?.sources ?? [])];
  const problems = await verifyRaw({ sources }, a.rawDir, { full: true });
  return problems.filter(isDamage);
}

/**
 * Puts the lock's files that the private archive lacks, none over one that is there, and gives how
 * many; null when it refused or failed, and has said why. Of the LiDAR lock it puts every tile that
 * is in the raw cache, archived or not, until the lock's marker says that all are there.
 *
 * `published` is for a version that is published, whose upload may have no build. The build would
 * have held the lock's files to their sha256s, so that is done here, for all of them before any is
 * put. The LiDAR lock is left out, since nothing here holds its tiles to theirs: they go with the
 * upload of a new version.
 */
async function archiveSources(
  a: UploadArgs,
  o: { log: (s: string) => void; putWithRetry: R2Target['put']; published?: boolean }
): Promise<number | null> {
  const { log, putWithRetry, published } = o;
  // LiDAR tiles: no per-tile probe. Without the marker, a tile absent from the raw cache is
  // probed (it must already be archived); anything else refuses with nothing sent.
  const lidar = published ? null : (a.lidarLock ?? null);
  const marker = lidar ? lidarMarkerKey(lidar) : null;
  const lidarMarked = marker !== null && (await a.target.exists(marker));
  const lidarTodo: { id: string; name: string; archiveKey: string; src: string }[] = [];
  if (lidar && !lidarMarked) {
    const missing: string[] = [];
    for (const entry of lidar.sources) {
      for (const f of entry.files) {
        const src = rawPath(a.rawDir, f);
        if (existsSync(src))
          lidarTodo.push({ id: entry.id, name: f.name, archiveKey: f.archiveKey, src });
        else if (!(await a.target.exists(f.archiveKey))) missing.push(`${entry.id}: ${f.name}`);
      }
    }
    if (missing.length > 0) {
      for (const m of missing)
        log(`refusing to upload: ${m} is neither archived nor in the raw cache`);
      return null;
    }
  }

  const todo: { entry: LockEntry; file: LockFile }[] = [];
  for (const entry of a.lock.sources)
    for (const file of entry.files)
      if (!(await a.target.exists(file.archiveKey))) todo.push({ entry, file });
  if (published) {
    const missing = todo.map(({ entry, file }) => ({ ...entry, files: [file] }));
    const problems = [
      ...todo
        .filter(({ file }) => badKey(file.archiveKey))
        .map(({ entry, file }) => `${entry.id}: invalid key '${file.archiveKey}'`),
      ...(await verifyRaw({ sources: missing }, a.rawDir, { full: true }))
    ];
    if (problems.length > 0) {
      for (const p of problems) log(`refusing to archive: ${p}`);
      if (problems.some(isDamage))
        log(
          `the archive has no copy of a damaged file: delete it from ${a.rawDir} and run the step ` +
            `that made it again with --force. See ${REPAIR_DOC}`
        );
      return null;
    }
  }
  for (const { file } of todo) {
    log(`archive ${file.archiveKey}`);
    await a.target.put(
      file.archiveKey,
      rawPath(a.rawDir, file),
      'application/octet-stream',
      PRIVATE
    );
  }

  if (lidar && marker && !lidarMarked) {
    log(`archive ${lidarTodo.length} LiDAR tile(s)`);
    const failed = await pool(lidarTodo, PUTS_AT_ONCE, (t) =>
      putWithRetry(t.archiveKey, t.src, 'application/octet-stream', PRIVATE)
    );
    if (failed.length > 0) {
      for (const f of failed) log(`failed: ${f.item.archiveKey}: ${(f.error as Error).message}`);
      log(`${failed.length} LiDAR tile(s) failed; no marker, nothing else uploaded`);
      return null;
    }
    const dir = mkdtempSync(join(tmpdir(), 'sfh-lidar-marker-'));
    try {
      const file = join(dir, 'marker.json');
      writeFileSync(file, JSON.stringify({ lockSha256: lockSha256(lidar) }));
      await a.target.put(marker, file, 'application/json', PRIVATE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return todo.length;
}

/**
 * Spec §4.10. The order: the private archives; the dataset's files, 8 at a time and retried; the
 * report; the manifest strictly last, so that a version is never visible half-uploaded. A live
 * version's files go by content, a group at a time and only those R2 does not hold, the record
 * check's with the simulation's, and then the group's list. A list that is published says that all
 * its files are there, so its group is skipped. A run that failed can be run again.
 *
 * A version that is published stays as it is, but the lock may have moved since without moving it
 * (`solids` with the same products records its new code): its files are archived all the same,
 * with no build in `outDir` or an older one. The LiDAR lock's are not.
 */
export async function upload(a: UploadArgs): Promise<number> {
  const log = a.log ?? ((s: string) => console.log(s));
  const sleep = a.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = a.retries ?? 3;
  const v = a.datasetVersion;
  const putWithRetry = async (...object: Parameters<R2Target['put']>): Promise<void> => {
    for (let attempt = 0; ; attempt++) {
      try {
        await a.target.put(...object);
        return;
      } catch (e) {
        if (attempt >= retries) throw e;
        await sleep(200 * 2 ** attempt);
      }
    }
  };
  if (!DATASET_VERSION_RE.test(v)) {
    log(`refusing to upload: invalid dataset version '${v}'`);
    return 1;
  }
  if (a.repoRoot !== undefined && !a.local) {
    const dirty = await keyFilesDirty(a.repoRoot);
    if (dirty.length > 0) {
      log('refusing to upload: uncommitted changes to files the dataset version covers, so it');
      log('matches no commit. Commit them, rebuild, then upload:');
      for (const d of dirty) log(d);
      return 1;
    }
    const unexplained =
      buildMode(v) === 'live'
        ? [
            ...new Set([
              ...(await dirtyLines(a.repoRoot, checksFiles(a.repoRoot), [])),
              ...(await towerFilesDirty(a.repoRoot))
            ])
          ]
        : [];
    if (unexplained.length > 0) {
      log(
        'refusing to upload: uncommitted changes to files of the checks or the towers, so no commit'
      );
      log('would show why they passed. Commit them, then upload:');
      for (const d of unexplained) log(d);
      return 1;
    }
  }
  const versionKey = (name: string) => `data/${v}/${name}`;
  /** Whether `v` is published; when it is, archives the lock's files and says both. */
  const isThere = async (): Promise<boolean> => {
    if (!(await a.target.exists(versionKey(MANIFEST)))) return false;
    if (!a.local) {
      const archived = await archiveSources(a, { log, putWithRetry, published: true });
      if (archived === null) return true;
      log(`archived ${archived} file(s) of the lock`);
    }
    log(`version ${v} already published`);
    return true;
  };
  let manifestBytes: Buffer;
  let raw: unknown;
  try {
    manifestBytes = readFileSync(join(a.outDir, MANIFEST));
    raw = JSON.parse(manifestBytes.toString('utf8'));
  } catch (e) {
    if (!a.local && !existsSync(join(a.outDir, MANIFEST)) && (await isThere())) return 1;
    log(`refusing to upload: cannot read ${a.outDir}/manifest.json (${(e as Error).message})`);
    return 1;
  }
  const local = (raw as { datasetVersion?: unknown } | null)?.datasetVersion;
  if (local !== v) {
    log(`refusing to upload: ${a.outDir}/manifest.json is version '${String(local)}', not '${v}'`);
    return 1;
  }
  if ((raw as { scratch?: unknown }).scratch === true && !a.local) {
    log(`refusing to upload: ${v} was built from a scratch lock`);
    return 1;
  }
  const problems = datasetProblems(a.outDir, v, raw, a.lock);
  const live = buildMode(v) === 'live';
  if (problems.length > 0) {
    // a build of the lock before a run that left the version as it is: no build is needed for it
    if (live && !a.local && isOfOtherLock(a.outDir, a.lock) && (await isThere())) return 1;
    for (const p of problems) log(`refusing to upload: ${p}`);
    return 1;
  }

  const rels = walk(a.outDir)
    .map((f) => relative(a.outDir, f).split(sep).join('/'))
    .filter((r) => r !== MANIFEST);
  const names = rels.filter((r) => r !== REPORT);
  const bad = [
    ...rels.filter(badKey),
    ...[...a.lock.sources, ...(a.lidarLock?.sources ?? [])]
      .flatMap((e) => e.files.map((f) => f.archiveKey))
      .filter(badKey)
  ];
  if (bad.length > 0) {
    for (const k of bad) log(`refusing to upload: invalid key segment in '${k}'`);
    return 1;
  }

  let groups: Group[] = [];
  const toSend: Group[] = [];
  const site = { origin: STAGING_ORIGIN, fetchImpl: a.fetchImpl ?? fetch };
  const refuse = (e: unknown): number => {
    for (const line of (e as Error).message.split('\n')) log(`refusing to upload: ${line}`);
    return 1;
  };
  if (live) {
    try {
      const m = parseManifest(raw);
      groups = await groupsOf(a.outDir, names, m, m.groups!);
      if (!a.local) {
        const { list } = groups.find((group) => group.name === 'simulation')!;
        const checksRoot = a.repoRoot ?? REPO_ROOT;
        const pass = recordedPass(checksKey(checksRoot, list.key), listHash(list));
        if (!pass)
          throw new Error(
            'no pass of the record check, effect audit and reach check is recorded on this ' +
              `machine for these files of simulation ${list.key} with this code: run npm run ` +
              `pipeline -- checks ${v}`
          );
        const note = otherChecksNote(pass, checksRoot);
        if (note !== null) log(note);
        if (!towersPassed(towerChecksKey(checksRoot)))
          throw new Error(
            'no pass of the tests of every tower is recorded on this machine for these towers, ' +
              `this code and this lock: run npm run pipeline -- checks ${v}`
          );
      }
    } catch (e) {
      return refuse(e);
    }
  }

  if (await isThere()) return 1;

  try {
    for (const group of groups) {
      const { name, list, files } = group;
      if (a.local || !(await isPublished(group, site, log))) toSend.push(group);
      else log(`${name} ${list.key}: already published, none of its ${files.length} files is sent`);
    }
  } catch (e) {
    return refuse(e);
  }

  if (live && !a.local) {
    const damaged = await damagedRaw(a);
    for (const p of damaged) log(`refusing to upload: ${p}`);
    if (damaged.length > 0) {
      log('the dataset may be made from the damaged bytes, so restoring the file is not enough:');
      log(`1. delete it from ${a.rawDir}, where its name is the expected sha256`);
      log('2. npm run pipeline -- fetch --restore (with --lidar for a file of the LiDAR lock)');
      log('3. run again with --force the steps that read it');
      log('4. npm run pipeline -- build --fresh, then checks <v> and upload <v>');
      log(`see ${REPAIR_DOC}`);
      return 1;
    }
  }

  /** A public file of the dataset: `name` gives its type. */
  const putPublic = (key: string, name: string, file: string): Promise<void> =>
    putWithRetry(key, file, contentTypeFor(name), IMMUTABLE);

  if ((await archiveSources(a, { log, putWithRetry })) === null) return 1;

  const putVersioned = (items: readonly { name: string; file: string }[]): Promise<void> =>
    transferAll(items, PUTS_AT_ONCE, (f) => putPublic(versionKey(f.name), f.name, f.file));
  const built = (name: string) => ({ name, file: join(a.outDir, name) });
  /** A live version's file, from a copy of its own that no edit of the build reaches. */
  const putAddressed = async (f: SourceFile): Promise<void> => {
    const dir = mkdtempSync(join(work, 'file-'));
    try {
      const copy = join(dir, 'copy.bin');
      await copyChecked(f, copy);
      await putPublic(keyOfUrl(f.url), f.name, copy);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const sizeOf: SizeOf = a.local
    ? async () => null
    : (a.sizeOf ?? servedSize(STAGING_ORIGIN, site.fetchImpl));
  const work = mkdtempSync(join(tmpdir(), 'sfh-upload-'));
  const total = { sent: 0, present: 0, bytes: 0 };
  /** Sends what R2 does not hold of the group's files and then, all of them there, its list. */
  const putGroup = async (group: Group): Promise<void> => {
    const { name, list, files } = group;
    const did = await sendMissing(files, { sizeOf, put: putAddressed });
    total.sent += did.sent;
    total.present += did.present;
    total.bytes += did.bytes;
    // Another upload may have published the key meanwhile: a list is never put over another.
    if (!a.local && (await isPublished(group, site, log))) return;
    const file = join(work, `${name}.json`);
    writeFileSync(file, JSON.stringify(list));
    await putPublic(keyOfUrl(groupListUrl(name, list.key)), `${name}.json`, file);
  };
  try {
    if (live) {
      for (const group of groups)
        if (!toSend.includes(group)) total.present += new Set(group.files.map((f) => f.url)).size;
      // A group that fails does not stop the other, so that a second run has less left.
      const problems: string[] = [];
      for (const group of toSend) {
        try {
          await putGroup(group);
        } catch (e) {
          if (e instanceof TransferError) problems.push(...e.problems);
          else problems.push(`list of ${group.name} ${group.list.key}: ${(e as Error).message}`);
        }
      }
      if (problems.length > 0) throw new TransferError(problems);
    } else {
      await putVersioned(names.map(built));
      total.sent = names.length;
      total.bytes = names.reduce((sum, name) => sum + statSync(join(a.outDir, name)).size, 0);
    }
    await putVersioned([built(REPORT)]);
    const manifestFile = join(work, MANIFEST);
    writeFileSync(manifestFile, manifestBytes);
    await putVersioned([{ name: MANIFEST, file: manifestFile }]);
  } catch (e) {
    if (!(e instanceof TransferError)) throw e;
    for (const problem of e.problems) log(`failed: ${problem}`);
    log(`${e.problems.length} file(s) failed; manifest NOT published. Run it again for the rest`);
    return 1;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  log(`published data/${v}/${MANIFEST}`);
  log(`next: npm run pipeline -- verify ${v} --origin ${STAGING_ORIGIN}`);
  log('then: npm run signoff (the dataset step checks staging serves this version)');
  log(
    `${total.sent} file(s) sent (${(total.bytes / 1e6).toFixed(1)} MB), ` +
      `${total.present} already there`
  );
  return 0;
}
