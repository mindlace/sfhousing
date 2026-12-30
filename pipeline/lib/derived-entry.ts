// A lock entry that a command of the pipeline made (`outlines`, `boxes`, `roofs`, `decks`,
// `ground`, `fronts`, `solids`) apart from what it was made from: what the map is drawn from are
// its products. Node built-ins only, since the app's build loads this to compute the dataset
// version.
import type { Lock, LockEntry } from './lock.js';

/** Whether a command made the entry: every file of it has a `derived:` URL. */
export const isDerived = (e: LockEntry): boolean =>
  e.files.length > 0 && e.files.every((f) => f.url.startsWith('derived:'));

/** The name and sha256 of each of the entry's files but its record of the inputs, by name. */
export function productsOf({ id, files }: Pick<LockEntry, 'id' | 'files'>): [string, string][] {
  return files
    .filter((f) => f.name !== `${id}/inputs.json`)
    .map((f): [string, string] => [f.name, f.sha256])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * `entry`, a new run's, with the `retrievedAt` of the one it replaces in `lock` when the products
 * are the same. The dataset version takes its date from that day and the manifest prints it, so
 * another day for the same products would be another version.
 */
export function withKeptDay(lock: Lock, entry: LockEntry): LockEntry {
  const old = lock.sources.find((s) => s.id === entry.id);
  const same = old && JSON.stringify(productsOf(old)) === JSON.stringify(productsOf(entry));
  return same ? { ...entry, retrievedAt: old.retrievedAt } : entry;
}
