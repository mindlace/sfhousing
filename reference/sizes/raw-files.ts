/** The raw files a lock names, each checked against its sha256 before it is read. */
import { verifyRaw, type Lock, type LockEntry } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { readLotRows, readOutlines } from '../lots/file';
import { LOT_SOURCES } from '../lots/key';
import { lotFile, type LotFile } from '../lots/map';

/** How to get a file of the build's lock. */
export const BUILD_RESTORE = 'run npm run pipeline -- fetch --restore';

export function entryOf(lock: Lock, id: string): LockEntry {
  const entry = lock.sources.find((s) => s.id === id);
  if (!entry) throw new CannotRun(`${id}: not in the build lock; run npm run pipeline -- fetch`);
  return entry;
}

/** CannotRun naming every file that is missing or not as locked; `restore` says how to get it. */
export async function checkRaw(
  sources: LockEntry[],
  rawDir: string,
  restore: string
): Promise<void> {
  const problems = await verifyRaw({ sources }, rawDir);
  if (problems.length === 0) return;
  const lines = problems.map((p) => `  ${p}`).join('\n');
  throw new CannotRun(`cannot read the raw files:\n${lines}\n  ${restore}`);
}

/** The City's lot file of the build's lock: what `mapLot` puts a parcel on today's lot with. */
export async function cityLots(lock: Lock, rawDir: string): Promise<LotFile> {
  const [rows, outlines] = [LOT_SOURCES.rows, LOT_SOURCES.outlines].map((id) => entryOf(lock, id));
  await checkRaw([rows, outlines], rawDir, BUILD_RESTORE);
  return lotFile(await readLotRows(rows, rawDir), readOutlines(outlines, rawDir).outlines);
}
