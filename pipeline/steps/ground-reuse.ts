import {
  GROUND_INDEXED,
  boxesKey,
  inputsFileOf,
  lockFileFor,
  reusableEntry,
  writeArtifactIndex
} from '../lib/boxes-index.js';
import { GROUND_ID } from '../lib/ground/artifact.js';
import { withKeyLock } from '../lib/key-lock.js';
import { readLock, writeLock } from '../lib/lock.js';
import {
  groundCommand,
  groundInputsNow,
  groundSourcesProblem,
  type GroundCommandOpts
} from './ground.js';

/**
 * groundCommand, skipped when an earlier run with the same code, config and inputs left its files
 * in raw: the lock entry is restored from the index and nothing is derived. `force` runs in full,
 * then rewrites the index record.
 */
export async function groundReusing(
  o: GroundCommandOpts & { indexDir: string; force: boolean }
): Promise<number> {
  const { indexDir, force, ...cmd } = o;
  // Let the command print its usual errors.
  if (await groundSourcesProblem(cmd)) return groundCommand(cmd);
  const keyNow = async (): Promise<string> => boxesKey(await groundInputsNow(cmd));
  const key = await keyNow();
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The locks may have changed while waiting: a key from before the wait is stale.
      if ((await keyNow()) !== key) return groundCommand(cmd);
      if (!force) {
        const entry = await reusableEntry(indexDir, key, o.rawDir, o.byName, GROUND_INDEXED);
        if (entry) {
          const others = readLock(o.lockPath).sources.filter((s) => s.id !== GROUND_ID);
          writeLock(o.lockPath, { sources: [...others, entry] });
          console.log(`ground: reused ${key}`);
          return 0;
        }
      }
      const code = await groundCommand(cmd);
      if (code !== 0) return code;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === GROUND_ID)!;
      const sha = inputsFileOf(entry, GROUND_INDEXED).sha256;
      if (sha === key) writeArtifactIndex(indexDir, key, entry);
      else console.log(`ground: not indexed: the run's inputs ${sha} are not ${key}`);
      return code;
    },
    {
      onWait: (h) =>
        console.log(`ground: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`)
    }
  );
}
