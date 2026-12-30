import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './atomic.js';
import { DECKS_FILES, DECKS_ID } from './decks/artifact.js';
import { FRONTS_FILES, FRONTS_ID } from './fronts/artifact.js';
import { GROUND_FILES, GROUND_ID } from './ground/artifact.js';
import { BOXES_FILES, BOXES_ID } from './lidar/artifact.js';
import { canonicalJson, verifyRaw, type LockEntry, type LockFile } from './lock.js';
import { OUTLINES_FILES, OUTLINES_ID } from './outlines/artifact.js';
import { ROOF_FITS_FILES, ROOF_FITS_ID } from './roofs/artifact.js';
import { SOLIDS_FILES, SOLIDS_ID } from './solids/artifact.js';

/** An artifact the index can hold: its lock id and the name of its inputs.json. */
export interface IndexedArtifact {
  id: string;
  inputsName: string;
}
export const BOXES_INDEXED: IndexedArtifact = { id: BOXES_ID, inputsName: BOXES_FILES.inputs };
export const SOLIDS_INDEXED: IndexedArtifact = { id: SOLIDS_ID, inputsName: SOLIDS_FILES.inputs };
export const ROOF_FITS_INDEXED: IndexedArtifact = {
  id: ROOF_FITS_ID,
  inputsName: ROOF_FITS_FILES.inputs
};
export const GROUND_INDEXED: IndexedArtifact = { id: GROUND_ID, inputsName: GROUND_FILES.inputs };
export const DECKS_INDEXED: IndexedArtifact = { id: DECKS_ID, inputsName: DECKS_FILES.inputs };
export const FRONTS_INDEXED: IndexedArtifact = { id: FRONTS_ID, inputsName: FRONTS_FILES.inputs };
export const OUTLINES_INDEXED: IndexedArtifact = {
  id: OUTLINES_ID,
  inputsName: OUTLINES_FILES.inputs
};

export interface BoxesIndexRecord {
  schema: 1;
  /** 64 hex. */
  key: string;
  /** entry.upstreamVersion, for people reading the dir. */
  upstreamVersion: string;
  /** entry.files' sha256, in entry order. */
  requires: string[];
  /** The artifact's exact lock entry. */
  entry: LockEntry;
}

/** sha256(canonicalJson(inputs) + '\n'): the sha256 of the inputs.json a full run writes. */
export function boxesKey(inputs: object): string {
  return createHash('sha256')
    .update(canonicalJson(inputs) + '\n')
    .digest('hex');
}

/** The artifact's inputs.json file of the entry; throws if absent. */
export function inputsFileOf(
  entry: LockEntry,
  artifact: IndexedArtifact = BOXES_INDEXED
): LockFile {
  const f = entry.files.find((x) => x.name === artifact.inputsName);
  if (!f) throw new Error(`${entry.id}: no ${artifact.inputsName} in the lock entry`);
  return f;
}

export const indexFile = (indexDir: string, key: string): string => join(indexDir, `${key}.json`);
export const lockFileFor = (indexDir: string, key: string): string => join(indexDir, `${key}.lock`);

export function writeArtifactIndex(indexDir: string, key: string, entry: LockEntry): void {
  const record: BoxesIndexRecord = {
    schema: 1,
    key,
    upstreamVersion: entry.upstreamVersion,
    requires: entry.files.map((f) => f.sha256),
    entry
  };
  mkdirSync(indexDir, { recursive: true });
  writeFileAtomic(indexFile(indexDir, key), JSON.stringify(record, null, 2) + '\n');
}

/** The same writer under its first name. */
export const writeBoxesIndex = writeArtifactIndex;

export function readBoxesIndex(indexDir: string, key: string): BoxesIndexRecord | null {
  try {
    const r = JSON.parse(readFileSync(indexFile(indexDir, key), 'utf8')) as BoxesIndexRecord;
    return r && typeof r === 'object' ? r : null;
  } catch {
    return null;
  }
}

/** The recorded entry when its record is sound and every file is in raw with its sha256. */
export async function reusableEntry(
  indexDir: string,
  key: string,
  rawDir: string,
  byName: boolean,
  artifact: IndexedArtifact = BOXES_INDEXED
): Promise<LockEntry | null> {
  const record = readBoxesIndex(indexDir, key);
  if (!record || record.schema !== 1 || record.key !== key) return null;
  const entry = record.entry;
  if (!entry || !Array.isArray(entry.files) || !Array.isArray(record.requires)) return null;
  if (entry.id !== artifact.id) return null;
  try {
    if (inputsFileOf(entry, artifact).sha256 !== key) return null;
  } catch {
    return null;
  }
  const shas = entry.files.map((f) => f.sha256);
  if (shas.length !== record.requires.length || shas.some((s, i) => s !== record.requires[i])) {
    return null;
  }
  const bad = await verifyRaw({ sources: [entry] }, rawDir, { byName });
  return bad.length === 0 ? entry : null;
}
