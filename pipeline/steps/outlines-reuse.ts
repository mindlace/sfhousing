import { existsSync } from 'node:fs';
import {
  OUTLINES_INDEXED,
  boxesKey,
  inputsFileOf,
  lockFileFor,
  reusableEntry,
  writeArtifactIndex
} from '../lib/boxes-index.js';
import { withKeptDay } from '../lib/derived-entry.js';
import { withKeyLock, type KeyLockDeps } from '../lib/key-lock.js';
import { readLock, verifyRaw, writeLock } from '../lib/lock.js';
import { answersHash } from '../lib/outlines/answers.js';
import { OUTLINES_ID, outlinesInputsOf } from '../lib/outlines/artifact.js';
import { outlinesCodeHash } from '../lib/version.js';
import { readLidarLock } from '../sources/lidar.js';
import { outlinesCommand, sourcesRead, tablesOf, type OutlinesCommandOpts } from './outlines.js';

export interface OutlinesReuseOpts extends OutlinesCommandOpts {
  /** null: no skip and no index (the --fixture run). */
  indexDir: string | null;
  /** --force: run in full, then rewrite the index record. */
  force?: boolean;
  lockDeps?: KeyLockDeps;
}

/**
 * outlinesCommand, skipped when an earlier run with the same code, answers, moves and inputs left
 * its files in raw: the lock entry is restored from the index and nothing is derived. No report is
 * written then.
 */
export async function outlinesReusing(
  o: OutlinesReuseOpts,
  run: (o: OutlinesCommandOpts) => Promise<number> = outlinesCommand
): Promise<number> {
  const { indexDir, force, lockDeps, ...cmd } = o;
  if (indexDir === null || !existsSync(o.lockPath)) return run(cmd);
  const out = o.out ?? ((l: string) => console.log(l));
  const lidarLock = readLidarLock(o.lidarLockPath);
  const bad = [
    ...(await verifyRaw(sourcesRead(readLock(o.lockPath)), o.rawDir, { byName: o.byName })),
    ...(lidarLock ? await verifyRaw(lidarLock, o.rawDir, { byName: o.byName }) : [])
  ];
  // Let the command print its usual errors.
  if (bad.length > 0) return run(cmd);

  const keyNow = async (): Promise<string> => {
    const { answers, moves } = tablesOf(o);
    return boxesKey(
      outlinesInputsOf(
        readLock(o.lockPath),
        readLidarLock(o.lidarLockPath),
        answersHash(answers, moves),
        await outlinesCodeHash(o.repoRoot)
      )
    );
  };
  const key = await keyNow();
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The locks may have changed while waiting: a key from before the wait is stale.
      if ((await keyNow()) !== key) return run(cmd);
      if (!force) {
        const entry = await reusableEntry(indexDir, key, o.rawDir, o.byName, OUTLINES_INDEXED);
        if (entry) {
          const now = readLock(o.lockPath);
          writeLock(o.lockPath, {
            sources: [...now.sources.filter((s) => s.id !== OUTLINES_ID), withKeptDay(now, entry)]
          });
          out(`outlines: reused ${key}`);
          return 0;
        }
      }
      const code = await run(cmd);
      if (code !== 0) return code;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === OUTLINES_ID);
      if (!entry) return code;
      const sha = inputsFileOf(entry, OUTLINES_INDEXED).sha256;
      if (sha === key) writeArtifactIndex(indexDir, key, entry);
      else out(`outlines: not indexed: the run's inputs ${sha} are not ${key}`);
      return code;
    },
    {
      ...lockDeps,
      onWait: (h) => out(`outlines: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`)
    }
  );
}
