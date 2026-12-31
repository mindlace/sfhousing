import { existsSync } from 'node:fs';
import {
  boxesKey,
  inputsFileOf,
  lockFileFor,
  reusableEntry,
  writeBoxesIndex
} from '../lib/boxes-index.js';
import { BOXES_WORK_CODE } from '../lib/boxes/work.js';
import { withKeptDay } from '../lib/derived-entry.js';
import { keptCodeHash } from '../lib/kept-code.js';
import { withKeyLock, type KeyLockDeps } from '../lib/key-lock.js';
import { BOXES_ID, boxesInputsOf } from '../lib/lidar/artifact.js';
import { readLock, verifyRaw, writeLock } from '../lib/lock.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { boxesCodeHash } from '../lib/version.js';
import { readLidarLock } from '../sources/lidar.js';
import { boxesCommand, type BoxesCommandOpts } from './boxes.js';

export interface BoxesReuseOpts extends BoxesCommandOpts {
  /** null: no skip and no index (the --fixture run). `force` runs in full and rewrites the record. */
  indexDir: string | null;
  lockDeps?: KeyLockDeps;
}

/**
 * boxesCommand, skipped when an earlier run with the same code, config and inputs left its
 * files in raw: the lock entry is restored from the index and nothing is derived.
 */
export async function boxesReusing(
  o: BoxesReuseOpts,
  run: (o: BoxesCommandOpts) => Promise<number> = boxesCommand
): Promise<number> {
  // Stops when the work's code changed since the process loaded it, as in the wait for a turn.
  const code = o.code ?? keptCodeHash(o.repoRoot, BOXES_WORK_CODE);
  const { indexDir, lockDeps, ...rest } = o;
  const cmd = { ...rest, code };
  // A probe writes nothing: a hit here would rewrite the lock and print no verdicts.
  if (o.probe || indexDir === null || !existsSync(o.lockPath)) return run(cmd);
  const out = o.out ?? ((l: string) => console.log(l));
  const lock = readLock(o.lockPath);
  // Outlines the command refuses are never built on: let it print the refusal.
  if (outlinesRefusal(lock, o.byName)) return run(cmd);
  const lidarLock = readLidarLock(o.lidarLockPath);
  const main = { sources: lock.sources.filter((s) => s.id !== BOXES_ID) };
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  const badLidar = lidarLock ? await verifyRaw(lidarLock, o.rawDir, { byName: o.byName }) : [];
  // Let the command print its usual errors.
  if (bad.length + badLidar.length > 0) return run(cmd);

  const key = boxesKey(boxesInputsOf(lock, lidarLock, await boxesCodeHash(o.repoRoot)));
  // The key holds the step's code as it is now: stops, as above, when that is not what runs.
  keptCodeHash(o.repoRoot, ['pipeline/steps/boxes-reuse.ts']);
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The locks may have changed while waiting: a key from before the wait is stale.
      const nowKey = boxesKey(
        boxesInputsOf(
          readLock(o.lockPath),
          readLidarLock(o.lidarLockPath),
          await boxesCodeHash(o.repoRoot)
        )
      );
      if (nowKey !== key) return run(cmd);
      if (!o.force) {
        const entry = await reusableEntry(indexDir, key, o.rawDir, o.byName);
        if (entry) {
          // The lock may have changed while waiting; keep its other entries.
          const now = readLock(o.lockPath);
          writeLock(o.lockPath, {
            sources: [...now.sources.filter((s) => s.id !== BOXES_ID), withKeptDay(now, entry)]
          });
          out(`boxes: reused ${key}`);
          return 0;
        }
      }
      const exit = await run(cmd);
      if (exit !== 0) return exit;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === BOXES_ID);
      if (!entry) return exit;
      const sha = inputsFileOf(entry).sha256;
      if (sha === key) writeBoxesIndex(indexDir, key, entry);
      else out(`boxes: not indexed: the run's inputs ${sha} are not ${key}`);
      return exit;
    },
    {
      ...lockDeps,
      onWait: (h) => out(`boxes: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`)
    }
  );
}
