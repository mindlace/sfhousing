import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { DATASET_VERSION_RE } from '../../src/lib/data/dataset-version';
import { manifestFiles, parseManifest, type Manifest } from '../../src/lib/data/manifest';
import { FONT_STACKS, IMMUTABLE, STAGING_ORIGIN } from '../config';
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
/** manifest.json is published last, separately. */
const MANIFEST = 'manifest.json';
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const FIXTURE_RE = /^fixture-\d+$/;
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
  concurrency?: number;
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

/** Run `fn` over `items` with at most `n` in flight; resolves to the failures. */
async function pool<T>(
  items: T[],
  n: number,
  fn: (item: T) => Promise<void>
): Promise<{ item: T; error: unknown }[]> {
  const failures: { item: T; error: unknown }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (error) {
        failures.push({ item, error });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return failures;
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
 * must exist; and for a live version the lock being archived must be the lock that built it. Fixture
 * versions (`fixture-<n>`) archive nothing and are built from the committed mini lock, so the
 * lock check is skipped for them.
 */
export function datasetProblems(outDir: string, v: string, raw: unknown, lock: Lock): string[] {
  const problems: string[] = [];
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
    if (!FIXTURE_RE.test(v) && report.lockSha256 === undefined) {
      problems.push('report.json has no lockSha256: rebuild');
    } else if (!FIXTURE_RE.test(v) && report.lockSha256 !== lockSha256(lock)) {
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
  const prefix = `/data/${v}/`;
  const urls = manifestFiles(m, { stacks: Object.values(FONT_STACKS), ranges: ['0-255'] })
    .filter((f) => !f.optional && f.key !== 'scenarios.fzp.frontage')
    .map((f) => f.url);
  for (const u of urls) {
    const rel = u.slice(prefix.length);
    if (!u.startsWith(prefix) || !existsSync(join(outDir, rel))) {
      problems.push(`manifest names ${u} but ${outDir}/${rel} is missing`);
    }
  }
  return problems;
}

/** Spec §4.10: archives, then artifacts (8 at a time, retried), the manifest strictly last. */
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
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(a.outDir, 'manifest.json'), 'utf8'));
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
  const checks = FIXTURE_RE.test(v)
    ? []
    : CHECK_FILES.map((name) => ({ rel: checkPath(name), file: join(derivedDir ?? '', name) }));
  const absent = checks.filter((c) => derivedDir === null || !existsSync(c.file));
  if (absent.length > 0) {
    for (const c of absent)
      log(`refusing to upload: no ${c.file}, which the record check reads: rebuild`);
    return 1;
  }

  const rels = walk(a.outDir)
    .map((f) => relative(a.outDir, f).split(sep).join('/'))
    .filter((r) => r !== MANIFEST);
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

  const manifestKey = `data/${v}/manifest.json`;
  if (await a.target.exists(manifestKey)) {
    log(`version ${v} already published`);
    return 1;
  }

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
    const putArchive = async (t: (typeof lidarTodo)[number]) => {
      for (let attempt = 0; ; attempt++) {
        try {
          await a.target.put(t.archiveKey, t.src, 'application/octet-stream', PRIVATE);
          return;
        } catch (e) {
          if (attempt >= retries) throw e;
          await sleep(200 * 2 ** attempt);
        }
      }
    };
    log(`archive ${lidarTodo.length} LiDAR tile(s)`);
    const failed = await pool(lidarTodo, a.concurrency ?? 8, putArchive);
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

  const files = [...rels.map((rel) => ({ rel, file: join(a.outDir, rel) })), ...checks];
  const putWithRetry = async ({ rel, file }: (typeof files)[number]) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await a.target.put(`data/${v}/${rel}`, file, contentTypeFor(rel), IMMUTABLE);
        return;
      } catch (e) {
        if (attempt >= retries) throw e;
        await sleep(200 * 2 ** attempt);
      }
    }
  };
  const failures = await pool(files, a.concurrency ?? 8, putWithRetry);
  if (failures.length > 0) {
    for (const f of failures) log(`failed: ${f.item.rel}: ${(f.error as Error).message}`);
    log(`${failures.length} object(s) failed; manifest NOT published`);
    return 1;
  }

  await a.target.put(
    manifestKey,
    join(a.outDir, 'manifest.json'),
    contentTypeFor('manifest.json'),
    IMMUTABLE
  );
  log(`published ${files.length + 1} object(s) under data/${v}/`);
  log('next: npm run signoff (the dataset step checks staging serves this version)');
  log(`npm run pipeline -- verify ${v} --origin ${STAGING_ORIGIN}`);
  return 0;
}
