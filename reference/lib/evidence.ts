import { join } from 'node:path';
import { CannotRun } from './cannot-run';
import type { Claim } from './claim';
import type { EvidenceInputs } from './key';
import { readBuckets, readJson, type FileEntry } from './store';

export interface SourceEntry {
  id: string;
  rows: number;
  claims: number;
  skipped: Record<string, number>;
  redacted: Record<string, number>;
  notes: Record<string, number>;
  /** The sha256 of each locked file read, in order; a hand file's own. */
  raw: string[];
  files: FileEntry[];
}
export interface EvidenceManifest {
  form: 2;
  key: string;
  inputs: EvidenceInputs;
  sources: SourceEntry[];
}

/** <dataDir>/evidence */
export function evidenceDir(dataDir: string): string {
  return join(dataDir, 'evidence');
}

export const MANIFEST = 'manifest.json';

/** The manifest, or null when there is none (the build's own read). */
export function readManifestOrNull(dataDir: string): EvidenceManifest | null {
  return readJson<EvidenceManifest>(join(evidenceDir(dataDir), MANIFEST));
}

/** CannotRun 'no evidence under reference/data: run npx tsx reference/cli.ts build' when absent. */
export function readEvidenceManifest(dataDir: string): EvidenceManifest {
  const m = readManifestOrNull(dataDir);
  if (!m)
    throw new CannotRun('no evidence under reference/data: run npx tsx reference/cli.ts build');
  return m;
}

/** Every committed claim, source by source in manifest order, each bucket's claims by id. */
export function* allClaims(
  dataDir: string,
  o: { sources?: string[]; except?: string[] } = {}
): Generator<Claim> {
  const m = readEvidenceManifest(dataDir);
  for (const s of m.sources) {
    if (o.sources && !o.sources.includes(s.id)) continue;
    if (o.except?.includes(s.id)) continue;
    yield* readBuckets(join(evidenceDir(dataDir), s.id), s.files) as Generator<Claim>;
  }
}

/**
 * Sources of floor area and use. The questions on pairs, homes and new structures were asked
 * without them, and their answers are found by the hash of what was shown, so what builds those
 * questions reads the evidence without these.
 */
export const SPACE_SOURCES: readonly string[] = [
  'datasf-permits-use',
  'datasf-planning-floor-area',
  'hand-office-allocations',
  'hand-offices-lost'
];

/** `allClaims` without SPACE_SOURCES. */
export function claimsBeforeSpace(dataDir: string): Generator<Claim> {
  return allClaims(dataDir, { except: [...SPACE_SOURCES] });
}
