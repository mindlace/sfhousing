import { existsSync } from 'node:fs';
import {
  SOLIDS_INDEXED,
  boxesKey,
  inputsFileOf,
  lockFileFor,
  reusableEntry,
  writeArtifactIndex
} from '../lib/boxes-index.js';
import { withKeptDay } from '../lib/derived-entry.js';
import { frontsLockProblem } from '../lib/fronts/artifact.js';
import { withKeyLock, type KeyLockDeps } from '../lib/key-lock.js';
import { readLock, verifyRaw, writeLock } from '../lib/lock.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { SOLIDS_ID, solidsInputsOf } from '../lib/solids/artifact.js';
import { surveyLock } from '../lib/towers/site.js';
import { solidsCodeHash } from '../lib/version.js';
import { roofFitsProblem, solidsCommand, type SolidsCommandOpts } from './solids.js';

export interface SolidsReuseOpts extends SolidsCommandOpts {
  /** null: no skip and no index (the --fixture run). */
  indexDir: string | null;
  /** --force: run in full, then rewrite the index record. */
  force?: boolean;
  lockDeps?: KeyLockDeps;
}

/**
 * solidsCommand, skipped when an earlier run with the same code, config and inputs left its
 * files in raw: the lock entry is restored from the index and nothing is derived. A lock whose
 * building-outlines, building-roof-fits or building-fronts entry the command refuses always goes
 * to the command.
 */
export async function solidsReusing(
  o: SolidsReuseOpts,
  run: (o: SolidsCommandOpts) => Promise<number> = solidsCommand
): Promise<number> {
  const { indexDir, force, lockDeps, ...cmd } = o;
  if (indexDir === null || !existsSync(o.lockPath)) return run(cmd);
  const out = o.out ?? ((l: string) => console.log(l));
  const lock = readLock(o.lockPath);
  // An entry the command refuses is never reused: let it print the refusal.
  const refused =
    outlinesRefusal(lock, o.byName) ?? roofFitsProblem(lock, cmd) ?? frontsLockProblem(lock);
  if (refused) return run(cmd);
  const main = { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) };
  // Let the command print its usual errors.
  if ((await verifyRaw(main, o.rawDir, { byName: o.byName })).length > 0) return run(cmd);

  const keyNow = async (): Promise<string> =>
    boxesKey(solidsInputsOf(readLock(o.lockPath), surveyLock(o), await solidsCodeHash(o.repoRoot)));
  const key = await keyNow();
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The lock may have changed while waiting: a key from before the wait is stale.
      if ((await keyNow()) !== key) return run(cmd);
      if (!force) {
        const entry = await reusableEntry(indexDir, key, o.rawDir, o.byName, SOLIDS_INDEXED);
        if (entry) {
          // The lock may have changed while waiting; keep its other entries.
          const now = readLock(o.lockPath);
          writeLock(o.lockPath, {
            sources: [...now.sources.filter((s) => s.id !== SOLIDS_ID), withKeptDay(now, entry)]
          });
          out(`solids: reused ${key}`);
          return 0;
        }
      }
      const code = await run(cmd);
      if (code !== 0) return code;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === SOLIDS_ID);
      if (!entry) return code;
      const sha = inputsFileOf(entry, SOLIDS_INDEXED).sha256;
      if (sha === key) writeArtifactIndex(indexDir, key, entry);
      else out(`solids: not indexed: the run's inputs ${sha} are not ${key}`);
      return code;
    },
    {
      ...lockDeps,
      onWait: (h) => out(`solids: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`)
    }
  );
}
