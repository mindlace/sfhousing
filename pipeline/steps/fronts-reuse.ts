import {
  FRONTS_INDEXED,
  boxesKey,
  inputsFileOf,
  lockFileFor,
  reusableEntry,
  writeArtifactIndex
} from '../lib/boxes-index.js';
import { FRONTS_ID, frontsInputsOf } from '../lib/fronts/artifact.js';
import { withKeyLock } from '../lib/key-lock.js';
import { readLock, writeLock } from '../lib/lock.js';
import { frontsCodeHash } from '../lib/version.js';
import { frontsCommand, frontsProblem, type FrontsCommandOpts } from './fronts.js';

/**
 * frontsCommand, skipped when an earlier run with the same code, config, inputs and hidden blocks
 * left its files in raw: the lock entry is restored from the index and nothing is derived. `force`
 * runs in full, then rewrites the index record. No `indexDir`, as on the mini fixture: always runs.
 */
export async function frontsReusing(
  o: FrontsCommandOpts & { indexDir: string | null; force?: boolean }
): Promise<number> {
  const { indexDir, force, ...cmd } = o;
  // Let the command print its usual errors.
  if (indexDir === null || (await frontsProblem(cmd))) return frontsCommand(cmd);
  const out = o.out ?? ((l: string) => console.log(l));
  const keyNow = async (): Promise<string> =>
    boxesKey(frontsInputsOf(readLock(o.lockPath), await frontsCodeHash(o.repoRoot), o.hide));
  const key = await keyNow();
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The lock may have changed while waiting: a key from before the wait is stale.
      if ((await keyNow()) !== key) return frontsCommand(cmd);
      if (!force) {
        const entry = await reusableEntry(indexDir, key, o.rawDir, o.byName, FRONTS_INDEXED);
        if (entry) {
          const others = readLock(o.lockPath).sources.filter((s) => s.id !== FRONTS_ID);
          writeLock(o.lockPath, { sources: [...others, entry] });
          out(`fronts: reused ${key}`);
          return 0;
        }
      }
      const code = await frontsCommand(cmd);
      if (code !== 0) return code;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === FRONTS_ID)!;
      const sha = inputsFileOf(entry, FRONTS_INDEXED).sha256;
      if (sha === key) writeArtifactIndex(indexDir, key, entry);
      else out(`fronts: not indexed: the run's inputs ${sha} are not ${key}`);
      return code;
    },
    { onWait: (h) => out(`fronts: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`) }
  );
}
