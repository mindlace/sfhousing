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
import { keptCodeHash } from '../lib/kept-code.js';
import { withKeyLock, type KeyLockDeps } from '../lib/key-lock.js';
import { readLock, verifyRaw, writeLock } from '../lib/lock.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { SOLIDS_ID, solidsInputsOf } from '../lib/solids/artifact.js';
import { shapesDirOf, shapesHash, shapesIn } from '../lib/towers/shapes-hash.js';
import { surveyLock } from '../lib/towers/site.js';
import { solidsCodeHash } from '../lib/version.js';
import {
  roofFitsProblem,
  solidsCommand,
  solidsWorkCode,
  type SolidsCommandOpts
} from './solids.js';

export interface SolidsReuseOpts extends SolidsCommandOpts {
  /** null: no skip and no index (the --fixture run). `force` runs in full and rewrites the record. */
  indexDir: string | null;
  lockDeps?: KeyLockDeps;
}

/**
 * solidsCommand, skipped when an earlier run with the same code, config, shapes and inputs left its
 * files in raw: the lock entry is restored from the index and nothing is derived. A lock whose
 * building-outlines, building-roof-fits or building-fronts entry the command refuses always goes
 * to the command. A run with a model that failed is not indexed, so that the next one makes it.
 */
export async function solidsReusing(
  o: SolidsReuseOpts,
  run: (o: SolidsCommandOpts) => Promise<number> = solidsCommand
): Promise<number> {
  // Stops when the works' code changed since the process loaded it, as in the wait for a turn.
  const code = o.code ?? solidsWorkCode(o.repoRoot);
  const { indexDir, lockDeps, ...rest } = o;
  const cmd = { ...rest, code };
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

  /** null when a shape file cannot be read: the command says why. */
  const keyNow = async (): Promise<string | null> => {
    let shapes: string;
    try {
      shapes = shapesHash(shapesIn(o.shapesDir ?? shapesDirOf(o.fixture)));
    } catch {
      return null;
    }
    const now = await solidsCodeHash(o.repoRoot);
    return boxesKey(solidsInputsOf(readLock(o.lockPath), surveyLock(o), now, shapes));
  };
  const key = await keyNow();
  if (key === null) return run(cmd);
  // The key holds the step's code as it is now: stops, as above, when that is not what runs.
  keptCodeHash(o.repoRoot, ['pipeline/steps/solids-reuse.ts']);
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The lock may have changed while waiting: a key from before the wait is stale.
      if ((await keyNow()) !== key) return run(cmd);
      if (!o.force) {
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
      let failed: string[] = [];
      const onFailedModels = (files: string[]) => {
        failed = files;
      };
      const exit = await run({ ...cmd, onFailedModels });
      if (exit !== 0) return exit;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === SOLIDS_ID);
      if (!entry) return exit;
      const sha = inputsFileOf(entry, SOLIDS_INDEXED).sha256;
      if (failed.length)
        out(
          `solids: not indexed: ${failed.length} model${failed.length > 1 ? 's' : ''} failed, ` +
            `and the next run makes ${failed.length > 1 ? 'them' : 'it'} again: ${failed.join(', ')}`
        );
      else if (sha === key) writeArtifactIndex(indexDir, key, entry);
      else out(`solids: not indexed: the run's inputs ${sha} are not ${key}`);
      return exit;
    },
    {
      ...lockDeps,
      onWait: (h) => out(`solids: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`)
    }
  );
}
