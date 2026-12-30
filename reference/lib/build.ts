import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BuildError } from '../../pipeline/lib/build-error';
import { readLock, verifyRaw, type Lock, type LockEntry } from '../../pipeline/lib/lock';
import {
  BUILD_LOCK_PATH,
  locate,
  readCatalogue,
  readReferenceLock,
  type Catalogue,
  type SourceSpec
} from './catalogue';
import { CannotRun } from './cannot-run';
import { citedPermitNumbers, commit, thingKey, type Claim } from './claim';
import { readDayRules, type DayRules } from './days';
import {
  evidenceDir,
  MANIFEST,
  readManifestOrNull,
  type EvidenceManifest,
  type SourceEntry
} from './evidence';
import { evidenceInputs, handFiles, keyOf, retrievedDayOf } from './key';
import { EXTRACT_SOURCES, type ReaderEntry, type ReadInput } from './reader';
import { redact } from './redact';
import { ListedNames, readPrivateNames } from './redact-names';
import { redactWithProse } from './redact-prose';
import { prepare, writeJson, writePrepared, yearOf, type Prepared } from './store';

export interface Inputs {
  catalogue: Catalogue;
  buildLock: Lock;
  refLock: Lock;
  days: DayRules;
}

export function loadInputs(repoRoot: string): Inputs {
  let buildLock: Lock;
  try {
    buildLock = readLock(join(repoRoot, BUILD_LOCK_PATH));
  } catch (e) {
    throw new CannotRun(`${BUILD_LOCK_PATH}: cannot read (${(e as Error).message})`);
  }
  return {
    catalogue: readCatalogue(repoRoot, buildLock),
    buildLock,
    refLock: readReferenceLock(repoRoot),
    days: readDayRules(repoRoot)
  };
}

/** The lock entry of a source whose files the record holds; null for a hand source. */
function entryOf(spec: SourceSpec, inputs: Inputs): LockEntry | null {
  return spec.held === 'hand' ? null : locate(spec, inputs.buildLock, inputs.refLock);
}

/**
 * The sources a build reads: those with a reader, other than documents held for their bytes and
 * files a later step reads (both `claims: false`).
 */
function readSources(inputs: Inputs, readers: ReaderEntry[]): SourceSpec[] {
  return inputs.catalogue.sources.filter(
    (s) => s.claims !== false && readers.some((r) => r.id === s.id)
  );
}

/**
 * Each catalogue source that makes claims and has no reader, and each reader with no catalogue
 * source, as one line apiece; [] when they match.
 */
export function unmatched(catalogue: Catalogue, readers: ReaderEntry[]): string[] {
  const noReader = catalogue.sources
    .filter((s) => s.claims !== false && !readers.some((r) => r.id === s.id))
    .map((s) => `${s.id}: a source with no reader`);
  const noSource = readers
    .filter((r) => !catalogue.sources.some((s) => s.id === r.id))
    .map((r) => `${r.id}: a reader with no catalogue source`);
  return [...noReader, ...noSource];
}

export interface BuildOptions {
  repoRoot: string;
  dataDir: string;
  rawDir: string;
  inputs: Inputs;
  readers: ReaderEntry[];
  force?: boolean;
  out: (l: string) => void;
}

/** The manifest when it holds the key and every file it names exists; null otherwise. */
function upToDate(dataDir: string, key: string): EvidenceManifest | null {
  const m = readManifestOrNull(dataDir);
  if (!m || m.key !== key) return null;
  const dir = evidenceDir(dataDir);
  const whole = m.sources.every((s) =>
    s.files.every((f) => existsSync(join(dir, s.id, `${f.bucket}.ndjson.br`)))
  );
  return whole ? m : null;
}

const pairs = (m: Record<string, number>): string =>
  Object.entries(m)
    .map(([reason, n]) => `${reason}=${n}`)
    .join(' ');

/** The bucket a claim is filed in, by its reader's split. */
function bucketOf(split: ReaderEntry['split'], c: Claim): string {
  if (split === 'none') return 'all';
  if (split === 'about-year') return yearOf(c.about.id);
  return yearOf(c.row.key ?? '');
}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** The sha256 of each file a source's reader reads: its locked files, or the hand file's own. */
function rawOf(repoRoot: string, spec: SourceSpec, entry: LockEntry | null): string[] {
  if (entry) return entry.files.map((f) => f.sha256);
  return handFiles(repoRoot, spec).map((f) => sha256(readFileSync(join(repoRoot, f))));
}

/**
 * Builds the evidence into <dataDir>/evidence. Every reader runs and its claims are prepared
 * before anything is written; a bucket whose rows did not change is left alone; the manifest is
 * written last.
 */
export async function buildEvidence(o: BuildOptions): Promise<{
  key: string;
  manifest: EvidenceManifest;
  reused: boolean;
  written: string[];
}> {
  const { inputs } = o;
  const mismatch = unmatched(inputs.catalogue, o.readers);
  if (mismatch.length > 0) {
    throw new CannotRun(
      `the catalogue and the readers do not match:\n${mismatch.map((m) => `  ${m}`).join('\n')}`
    );
  }
  const reading = readSources(inputs, o.readers);

  // Every locked source that is read must be on disk and match its lock.
  const entries = new Map<string, LockEntry | null>();
  for (const spec of reading) entries.set(spec.id, entryOf(spec, inputs));
  const locked = [...entries.values()].filter((e): e is LockEntry => e !== null);
  const problems = await verifyRaw({ sources: locked }, o.rawDir);
  if (problems.length > 0) {
    throw new CannotRun(
      `cannot read the record's sources:\n${problems.map((p) => `  ${p}`).join('\n')}`
    );
  }

  const keyIn = evidenceInputs(o.repoRoot, inputs);
  const key = keyOf(keyIn);
  const current = upToDate(o.dataDir, key);
  if (current && !o.force) {
    o.out(`evidence ${key} is up to date`);
    return { key, manifest: current, reused: true, written: [] };
  }

  // First phase: read, commit, redact and prepare every source. Nothing is on disk yet.
  const permits = new Set<string>();
  const extractPermits = new Set<string>();
  const held = new Set<string>();
  const named = new Set<string>();
  const extracts: readonly string[] = EXTRACT_SOURCES;
  let privateNames: ListedNames | undefined;
  const done: { entry: Omit<SourceEntry, 'files'>; prepared: Prepared[] }[] = [];
  for (const reader of o.readers) {
    const spec = reading.find((s) => s.id === reader.id);
    if (!spec) continue;
    const entry = entries.get(spec.id) ?? null;
    const input: ReadInput = {
      spec,
      entry,
      rawDir: o.rawDir,
      repoRoot: o.repoRoot,
      ctx: {
        source: spec.id,
        // A hand source has no retrieval day: no value from the clock reaches a reader.
        retrievedDay: retrievedDayOf(entry),
        days: inputs.days,
        measure: spec.measure
      },
      scope: { permits, extractPermits, held, named }
    };
    let result;
    try {
      result = await reader.read(input);
    } catch (e) {
      if (e instanceof BuildError) throw new CannotRun(e.message);
      throw e;
    }
    // Every row read is a claim or a counted skip (the first global constraint).
    const claimed = new Set(result.claims.map((c) => `${c.row.file}:${c.row.row}`)).size;
    const skippedRows = Object.values(result.skipped).reduce((a, b) => a + b, 0);
    if (claimed + skippedRows !== result.rows) {
      throw new CannotRun(
        `${spec.id}: ${claimed} rows with a claim + ${skippedRows} skipped != ${result.rows} rows read`
      );
    }
    const given = commit(result.claims);
    const cleared = (reader.contacts ? redactWithProse : redact)(given);
    const { counts } = cleared;
    let { claims } = cleared;
    if (reader.names) {
      privateNames ??= new ListedNames(readPrivateNames(o.repoRoot));
      const listed = privateNames.redact(given, claims);
      claims = listed.claims;
      counts.listedName = listed.count;
    }
    const notes = result.notes ?? {};
    const buckets = new Map<string, Claim[]>();
    for (const c of claims) {
      const b = bucketOf(reader.split, c);
      const list = buckets.get(b);
      if (list) list.push(c);
      else buckets.set(b, [c]);
    }
    done.push({
      entry: {
        id: spec.id,
        rows: result.rows,
        claims: claims.length,
        skipped: result.skipped,
        redacted: counts,
        notes,
        raw: rawOf(o.repoRoot, spec, entry)
      },
      prepared: prepare(buckets)
    });
    const skipped = pairs(result.skipped);
    const redacted = Object.values(counts).some((n) => n > 0) ? ` redacted ${pairs(counts)}` : '';
    const noted = Object.keys(notes).length > 0 ? ` notes ${pairs(notes)}` : '';
    o.out(
      `${spec.id} rows ${result.rows} claims ${claims.length}${skipped ? ` skipped ${skipped}` : ''}${redacted}${noted}`
    );
    if ((notes['not-asked'] ?? 0) > 0)
      o.out(`run npx tsx reference/cli.ts fetch --refresh ${spec.id}`);
    // Every permit some claim is about, from any reader that scopes; a permit only a link names is
    // not. The two extracts' permits apart; every permit number named, and every permit, case and
    // building held, from every reader.
    for (const c of claims) {
      if (['permit', 'case', 'building'].includes(c.about.type)) held.add(thingKey(c.about));
      if (c.about.type !== 'permit') continue;
      if (reader.scopes !== false) permits.add(c.about.id);
      if (extracts.includes(spec.id)) extractPermits.add(c.about.id);
    }
    for (const id of citedPermitNumbers(claims).ids) named.add(id);
  }
  privateNames?.end();

  // Second phase, only when every reader ran: each source's changed buckets, the folder of a
  // source no longer read removed, the manifest last.
  const dir = evidenceDir(o.dataDir);
  const old = readManifestOrNull(o.dataDir);
  const written: string[] = [];
  const sources: SourceEntry[] = [];
  for (const { entry, prepared } of done) {
    const before = old?.sources.find((s) => s.id === entry.id)?.files ?? [];
    const w = writePrepared(join(dir, entry.id), prepared, before);
    written.push(...w.written.map((b) => `${entry.id}/${b}`));
    sources.push({ ...entry, files: w.files });
  }
  if (existsSync(dir)) {
    const kept = new Set(sources.map((s) => s.id));
    for (const name of readdirSync(dir).sort()) {
      if (kept.has(name) || !statSync(join(dir, name)).isDirectory()) continue;
      rmSync(join(dir, name), { recursive: true, force: true });
    }
  }
  const manifest: EvidenceManifest = { form: 2, key, inputs: keyIn, sources };
  writeJson(join(dir, MANIFEST), manifest);
  return { key, manifest, reused: false, written };
}
