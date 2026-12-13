import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { moveIntoPlace, tempSibling } from '../../pipeline/lib/atomic';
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
import { commit } from './claim';
import { readDayRules, type DayRules } from './days';
import { keyInputs, referenceKey, retrievedDayOf } from './key';
import type { ReaderEntry, ReadInput } from './reader';
import {
  evidenceDir,
  writeEvidence,
  writeManifest,
  readManifest,
  type EvidenceManifest,
  type SourceCount
} from './store';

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

/** The sources a build reads: those with a reader, other than documents held for their bytes. */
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

/** Every catalogue source with its lock entry; one not yet fetched (or a hand source) has none. */
function lockedSources(inputs: Inputs): { id: string; entry: LockEntry | null }[] {
  return inputs.catalogue.sources.map((spec) => {
    const lock = spec.held === 'build' ? inputs.buildLock : inputs.refLock;
    return { id: spec.id, entry: lock.sources.find((s) => s.id === spec.id) ?? null };
  });
}

/** The key over every catalogue source, documents and hand sources included. */
export function currentKey(repoRoot: string, inputs: Inputs, _readers: ReaderEntry[]): string {
  return referenceKey(keyInputs(repoRoot, lockedSources(inputs)));
}

export interface BuildOptions {
  repoRoot: string;
  cacheRoot: string;
  rawDir: string;
  inputs: Inputs;
  readers: ReaderEntry[];
  force?: boolean;
  out: (l: string) => void;
}

/** A key folder's manifest when every source file it names is there; null otherwise. */
function trusted(dir: string): EvidenceManifest | null {
  const m = readManifest(dir);
  if (!m) return null;
  return m.sources.every((s) => existsSync(join(dir, `${s.id}.ndjson.gz`))) ? m : null;
}

const skippedText = (skipped: Record<string, number>): string =>
  Object.entries(skipped)
    .map(([reason, n]) => `${reason}=${n}`)
    .join(' ');

export async function buildEvidence(o: BuildOptions): Promise<{
  key: string;
  dir: string;
  manifest: EvidenceManifest;
  reused: boolean;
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
  const held = [...entries.values()].filter((e): e is LockEntry => e !== null);
  const problems = await verifyRaw({ sources: held }, o.rawDir);
  if (problems.length > 0) {
    throw new CannotRun(
      `cannot read the record's sources:\n${problems.map((p) => `  ${p}`).join('\n')}`
    );
  }

  const keyIn = keyInputs(o.repoRoot, lockedSources(inputs));
  const key = referenceKey(keyIn);
  const dir = evidenceDir(key, o.cacheRoot);

  const existing = trusted(dir);
  if (existing && !o.force) {
    o.out(`evidence ${key} is up to date`);
    return { key, dir, manifest: existing, reused: true };
  }
  // A key folder with no manifest, or with a file its manifest names missing, is rebuilt.
  const replace = o.force === true || existsSync(dir);

  mkdirSync(dirname(dir), { recursive: true });
  const tmp = tempSibling(dir);
  mkdirSync(tmp);
  try {
    const permits = new Set<string>();
    const counts: SourceCount[] = [];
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
        scope: { permits }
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
      await writeEvidence(tmp, spec.id, commit(result.claims));
      counts.push({
        id: spec.id,
        rows: result.rows,
        claims: result.claims.length,
        skipped: result.skipped
      });
      const skipped = skippedText(result.skipped);
      o.out(
        `${spec.id} rows ${result.rows} claims ${result.claims.length}${skipped ? ` skipped ${skipped}` : ''}`
      );
      // Every permit some claim is about, from any reader; a permit only a link names is not.
      for (const c of result.claims) if (c.about.type === 'permit') permits.add(c.about.id);
    }
    const manifest: EvidenceManifest = {
      key,
      inputs: keyIn,
      sources: counts,
      builtAt: new Date().toISOString()
    };
    writeManifest(tmp, manifest);
    if (replace) rmSync(dir, { recursive: true, force: true });
    try {
      moveIntoPlace(tmp, dir);
    } catch (e) {
      // Another build of the same key finished first: its folder is the evidence.
      const other = replace ? null : trusted(dir);
      if (!other) throw e;
      o.out(`evidence ${key} is up to date`);
      return { key, dir, manifest: other, reused: true };
    }
    return { key, dir, manifest, reused: false };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
