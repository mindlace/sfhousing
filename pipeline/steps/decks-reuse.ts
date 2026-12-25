import {
  DECKS_INDEXED,
  boxesKey,
  inputsFileOf,
  lockFileFor,
  reusableEntry,
  writeArtifactIndex
} from '../lib/boxes-index.js';
import { DECKS_ID } from '../lib/decks/artifact.js';
import { withKeyLock } from '../lib/key-lock.js';
import { readLock, writeLock } from '../lib/lock.js';
import {
  decksCommand,
  decksInputsNow,
  decksSourcesProblem,
  type DecksCommandOpts
} from './decks.js';

/**
 * decksCommand, skipped when an earlier run with the same code, config and inputs left its files
 * in raw: the lock entry is restored from the index and nothing is derived. `force` runs in full,
 * then rewrites the index record.
 */
export async function decksReusing(
  o: DecksCommandOpts & { indexDir: string; force: boolean }
): Promise<number> {
  const { indexDir, force, ...cmd } = o;
  // Let the command print its usual errors.
  if (await decksSourcesProblem(cmd)) return decksCommand(cmd);
  const keyNow = async (): Promise<string> => boxesKey(await decksInputsNow(cmd));
  const key = await keyNow();
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The locks may have changed while waiting: a key from before the wait is stale.
      if ((await keyNow()) !== key) return decksCommand(cmd);
      if (!force) {
        const entry = await reusableEntry(indexDir, key, o.rawDir, o.byName, DECKS_INDEXED);
        if (entry) {
          const others = readLock(o.lockPath).sources.filter((s) => s.id !== DECKS_ID);
          writeLock(o.lockPath, { sources: [...others, entry] });
          console.log(`decks: reused ${key}`);
          return 0;
        }
      }
      const code = await decksCommand(cmd);
      if (code !== 0) return code;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === DECKS_ID)!;
      const sha = inputsFileOf(entry, DECKS_INDEXED).sha256;
      if (sha === key) writeArtifactIndex(indexDir, key, entry);
      else console.log(`decks: not indexed: the run's inputs ${sha} are not ${key}`);
      return code;
    },
    {
      onWait: (h) =>
        console.log(`decks: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`)
    }
  );
}
