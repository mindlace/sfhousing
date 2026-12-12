import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  renameSync,
  rmSync
} from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { tempSibling, writeFileAtomic } from '../../pipeline/lib/atomic';
import { cacheRoot } from '../../pipeline/lib/cache-root';
import { evidenceSchema, type Evidence } from './claim';
import type { KeyInputs } from './key';

export function evidenceRoot(root?: string): string {
  return join(root ?? cacheRoot(), 'reference', 'evidence');
}
export function evidenceDir(key: string, root?: string): string {
  return join(evidenceRoot(root), key);
}

export interface SourceCount {
  id: string;
  rows: number;
  claims: number;
  skipped: Record<string, number>;
}
export interface EvidenceManifest {
  key: string;
  inputs: KeyInputs;
  sources: SourceCount[];
  builtAt: string;
}

const fileOf = (dir: string, source: string): string => join(dir, `${source}.ndjson.gz`);

/** One JSON line per item, gzipped; every item is checked against the form first. */
export async function writeEvidence(dir: string, source: string, items: Evidence[]): Promise<void> {
  for (const item of items) {
    const parsed = evidenceSchema.safeParse(item);
    if (!parsed.success) {
      throw new Error(`${source}: item ${item.id} is not valid evidence: ${parsed.error.message}`);
    }
  }
  const dest = fileOf(dir, source);
  const tmp = tempSibling(dest);
  try {
    await pipeline(
      Readable.from(items.map((i) => JSON.stringify(i) + '\n')),
      createGzip(),
      createWriteStream(tmp)
    );
    renameSync(tmp, dest);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export async function* readEvidence(dir: string, source: string): AsyncIterable<Evidence> {
  const file = createReadStream(fileOf(dir, source));
  const gunzip = createGunzip();
  file.on('error', (e) => gunzip.destroy(e));
  const lines = createInterface({ input: file.pipe(gunzip), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line !== '') yield JSON.parse(line) as Evidence;
  }
}

export function writeManifest(dir: string, m: EvidenceManifest): void {
  writeFileAtomic(join(dir, 'manifest.json'), JSON.stringify(m, null, 2) + '\n');
}

export function readManifest(dir: string): EvidenceManifest | null {
  const p = join(dir, 'manifest.json');
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as EvidenceManifest) : null;
}
