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
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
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
import { buildMode } from '../lib/build-mode';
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
import { codePathsDirty } from '../lib/version';
import { lockSha256, rawPath, type Lock } from '../lib/lock';
import { contentTypeFor, type R2Target } from '../lib/r2';

const PRIVATE = 'private, no-store';
/**
 * The two build files the record check reads (`scripts/record-check.ts --version`), written under
 * `pipeline/.cache/derived/<v>/` and published under `data/<v>/checks/`. The manifest does not name
 * them: the app never asks for them.
 */
export const CHECK_FILES = ['record-targets.json', 'project-histories.json'] as const;
/** A check file's path under `data/<v>/`. */
export const checkPath = (name: (typeof CHECK_FILES)[number]): string => `checks/${name}`;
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
  /** Where the build wrote CHECK_FILES; default `<repoRoot>/pipeline/.cache/derived/<v>`. */
  derivedDir?: string;
  target: R2Target;
  /** The size of what R2 holds at an address by content; default asks staging. */
  sizeOf?: SizeOf;
  retries?: number;
  log?: (s: string) => void;
  /**
   * Repo root for the dirty-tree guard: when set (and not `local`), an upload is refused while
   * the code-hash paths have uncommitted changes, since the built version would match no commit.
   */
  repoRoot?: string;
  /** Local R2 (fixtures, dev loads): exempt from the dirty-tree guard and the scratch refusal. */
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

/**
 * The address by content of each of `names`, files under `outDir`. Throws when the manifest names
 * one by another file's address, as after a change made since the build.
 */
async function addressedFiles(
  outDir: string,
  names: string[],
  m: Manifest
): Promise<AddressedFile[]> {
  const files = await addressFiles(outDir, names);
  const urlOf = new Map(files.map((f) => [f.name, f.url]));
  for (const { name, url } of manifestFiles(m, GLYPHS))
    if (urlOf.get(name) !== url)
      throw new Error(`${name} does not have the bytes the manifest's ${url} promises: rebuild`);
  return files;
}

/**
 * Copies `f` of `outDir` to `copy` and holds the copy to the bytes `f`'s address promises: what is
 * put is the copy, so a change to the built file meanwhile cannot reach an address for good.
 */
async function copyChecked(outDir: string, f: AddressedFile, copy: string): Promise<void> {
  copyFileSync(join(outDir, f.name), copy, constants.COPYFILE_FICLONE);
  const [copied] = await addressFiles(dirname(copy), [basename(copy)]);
  if (copied.sha256 !== f.sha256) throw new Error('changed since the upload checked it: rebuild');
}

/**
 * Spec §4.10. The order: the private archives; the dataset's files, 8 at a time and retried (a
 * live version's by content, only those R2 does not hold); the record check's files; the report;
 * the manifest strictly last, so that a version is never visible half-uploaded. A run that failed
 * can be run again.
 */
export async function upload(a: UploadArgs): Promise<number> {
  const log = a.log ?? ((s: string) => console.log(s));
  const sleep = a.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retries = a.retries ?? 3;
  const v = a.datasetVersion;
  if (!DATASET_VERSION_RE.test(v)) {
    log(`refusing to upload: invalid dataset version '${v}'`);
    return 1;
  }
  if (a.repoRoot !== undefined && !a.local) {
    const dirty = await codePathsDirty(a.repoRoot);
    if (dirty.length > 0) {
      log('refusing to upload: uncommitted changes under the code-hash paths, so this dataset');
      log('version matches no commit. Commit them, rebuild, then upload:');
      for (const d of dirty) log(d);
      return 1;
    }
  }
  let manifestBytes: Buffer;
  let raw: unknown;
  try {
    manifestBytes = readFileSync(join(a.outDir, MANIFEST));
    raw = JSON.parse(manifestBytes.toString('utf8'));
  } catch (e) {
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
  if (problems.length > 0) {
    for (const p of problems) log(`refusing to upload: ${p}`);
    return 1;
  }

  // Fixture versions publish none: record-check takes theirs from the command line.
  const derivedDir =
    a.derivedDir ?? (a.repoRoot ? join(a.repoRoot, 'pipeline/.cache/derived', v) : null);
  const live = buildMode(v) === 'live';
  const checks = live
    ? CHECK_FILES.map((name) => ({ name: checkPath(name), file: join(derivedDir ?? '', name) }))
    : [];
  const absent = checks.filter((c) => derivedDir === null || !existsSync(c.file));
  if (absent.length > 0) {
    for (const c of absent)
      log(`refusing to upload: no ${c.file}, which the record check reads: rebuild`);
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

  const versionKey = (name: string) => `data/${v}/${name}`;
  if (await a.target.exists(versionKey(MANIFEST))) {
    log(`version ${v} already published`);
    return 1;
  }

  let files: AddressedFile[] = [];
  if (live) {
    try {
      files = await addressedFiles(a.outDir, names, parseManifest(raw));
    } catch (e) {
      log(`refusing to upload: ${(e as Error).message}`);
      return 1;
    }
  }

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
  /** A public file of the dataset: `name` gives its type. */
  const putPublic = (key: string, name: string, file: string): Promise<void> =>
    putWithRetry(key, file, contentTypeFor(name), IMMUTABLE);

  // LiDAR tiles: no per-tile probe. Without the marker, a tile absent from the raw cache is
  // probed (it must already be archived); anything else refuses with nothing sent.
  const lidar = a.lidarLock ?? null;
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
      return 1;
    }
  }

  for (const entry of a.lock.sources) {
    for (const f of entry.files) {
      if (await a.target.exists(f.archiveKey)) continue;
      log(`archive ${f.archiveKey}`);
      await a.target.put(f.archiveKey, rawPath(a.rawDir, f), 'application/octet-stream', PRIVATE);
    }
  }

  if (lidar && marker && !lidarMarked) {
    log(`archive ${lidarTodo.length} LiDAR tile(s)`);
    const failed = await pool(lidarTodo, PUTS_AT_ONCE, (t) =>
      putWithRetry(t.archiveKey, t.src, 'application/octet-stream', PRIVATE)
    );
    if (failed.length > 0) {
      for (const f of failed) log(`failed: ${f.item.archiveKey}: ${(f.error as Error).message}`);
      log(`${failed.length} LiDAR tile(s) failed; no marker, nothing else uploaded`);
      return 1;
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

  const putVersioned = (items: readonly { name: string; file: string }[]): Promise<void> =>
    transferAll(items, PUTS_AT_ONCE, (f) => putPublic(versionKey(f.name), f.name, f.file));
  const built = (name: string) => ({ name, file: join(a.outDir, name) });
  /** A live version's file, from a copy of its own that no edit of the build reaches. */
  const putAddressed = async (f: AddressedFile): Promise<void> => {
    const dir = mkdtempSync(join(work, 'file-'));
    try {
      const copy = join(dir, 'copy.bin');
      await copyChecked(a.outDir, f, copy);
      await putPublic(keyOfUrl(f.url), f.name, copy);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const work = mkdtempSync(join(tmpdir(), 'sfh-upload-'));
  let total: { sent: number; present: number; bytes: number };
  try {
    if (live) {
      total = await sendMissing(files, {
        sizeOf: a.local ? async () => null : (a.sizeOf ?? servedSize(STAGING_ORIGIN)),
        put: putAddressed
      });
    } else {
      await putVersioned(names.map(built));
      const bytes = names.reduce((sum, name) => sum + statSync(join(a.outDir, name)).size, 0);
      total = { sent: names.length, present: 0, bytes };
    }
    await putVersioned(checks);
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
