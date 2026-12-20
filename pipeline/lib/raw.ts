import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { moveIntoPlace, writeFileAtomic } from './atomic';
import { archiveKeyFor, rawPath, sha256File, type LockFile } from './lock';

/** Save bytes as `<rawDir>/<sha256>` and describe them as a lock file. */
export function storeBytes(rawDir: string, name: string, url: string, bytes: Uint8Array): LockFile {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  mkdirSync(rawDir, { recursive: true });
  const dest = join(rawDir, sha256);
  if (!existsSync(dest)) writeFileAtomic(dest, bytes);
  return { url, sha256, bytes: bytes.length, archiveKey: archiveKeyFor(sha256, name), name };
}

/** Move a finished file to `<rawDir>/<sha256>` and describe it as a lock file. */
export async function storeFile(
  rawDir: string,
  name: string,
  url: string,
  file: string
): Promise<LockFile> {
  const sha256 = await sha256File(file);
  const bytes = statSync(file).size;
  mkdirSync(rawDir, { recursive: true });
  const dest = join(rawDir, sha256);
  if (existsSync(dest)) rmSync(file, { force: true });
  else moveIntoPlace(file, dest);
  return { url, sha256, bytes, archiveKey: archiveKeyFor(sha256, name), name };
}

/**
 * A derived artifact's file (url `derived:<name>`) into raw: by name at `<rawDir>/<name>` (the mini
 * fixture, whose raw files are committed by name), else moved to `<rawDir>/<sha256>` (storeFile).
 */
export async function storeDerivedFile(
  rawDir: string,
  byName: boolean,
  name: string,
  file: string
): Promise<LockFile> {
  const url = `derived:${name}`;
  if (!byName) return storeFile(rawDir, name, url, file);
  const sha256 = await sha256File(file);
  const f: LockFile = {
    url,
    sha256,
    bytes: statSync(file).size,
    archiveKey: archiveKeyFor(sha256, name),
    name
  };
  const dest = rawPath(rawDir, f, true);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(file, dest);
  return f;
}
