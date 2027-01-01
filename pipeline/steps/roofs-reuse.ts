import { existsSync } from 'node:fs';
import {
  ROOF_FITS_INDEXED,
  boxesKey,
  inputsFileOf,
  lockFileFor,
  reusableEntry,
  writeArtifactIndex
} from '../lib/boxes-index.js';
import { withKeyLock, type KeyLockDeps } from '../lib/key-lock.js';
import { readLock, verifyRaw, writeLock } from '../lib/lock.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { ROOF_FITS_ID, roofFitsInputsOf, rooferPinSha256 } from '../lib/roofs/artifact.js';
import { roofFitsCodeHash } from '../lib/version.js';
import { LIDAR_LOCK, readRasterLock } from '../sources/lidar.js';
import { roofsCommand, sampleLockProblem, type RoofsCommandOpts } from './roofs.js';

export interface RoofsReuseOpts extends RoofsCommandOpts {
  /** null: no skip and no index. */
  indexDir: string | null;
  lockDeps?: KeyLockDeps;
}

/**
 * roofsCommand, skipped when an earlier run with the same code, config, roofer, sample flag and
 * inputs left its files in raw: the lock entry is restored from the index and nothing is derived.
 * --force runs in full, then rewrites the index record.
 */
export async function roofsReusing(
  o: RoofsReuseOpts,
  run: (o: RoofsCommandOpts) => Promise<number> = roofsCommand
): Promise<number> {
  const { indexDir, lockDeps, ...cmd } = o;
  if (indexDir === null || !existsSync(o.lockPath) || sampleLockProblem(o)) return run(cmd);
  const out = o.out ?? ((l: string) => console.log(l));
  const lock = readLock(o.lockPath);
  // Outlines the command refuses are never built on: let it print the refusal.
  if (outlinesRefusal(lock, o.byName)) return run(cmd);
  const main = { sources: lock.sources.filter((s) => s.id !== ROOF_FITS_ID) };
  // Let the command print its usual errors.
  if ((await verifyRaw(main, o.rawDir, { byName: o.byName })).length > 0) return run(cmd);
  const rasterPath = o.lidarLockPath ?? (o.byName ? LIDAR_LOCK.fixture : LIDAR_LOCK.live);

  const keyNow = async (): Promise<string> =>
    boxesKey(
      roofFitsInputsOf(readLock(o.lockPath), readRasterLock(rasterPath), {
        code: await roofFitsCodeHash(o.repoRoot),
        roofer: rooferPinSha256(),
        sample: o.sample ?? false
      })
    );
  const key = await keyNow();
  return withKeyLock(
    lockFileFor(indexDir, key),
    async () => {
      // The locks may have changed while waiting: a key from before the wait is stale.
      if ((await keyNow()) !== key) return run(cmd);
      if (!o.force) {
        const entry = await reusableEntry(indexDir, key, o.rawDir, o.byName, ROOF_FITS_INDEXED);
        if (entry) {
          const now = readLock(o.lockPath);
          writeLock(o.lockPath, {
            sources: [...now.sources.filter((s) => s.id !== ROOF_FITS_ID), entry]
          });
          out(`roofs: reused ${key}`);
          out('roofs: complete');
          return 0;
        }
      }
      const code = await run(cmd);
      if (code !== 0) return code;
      const entry = readLock(o.lockPath).sources.find((s) => s.id === ROOF_FITS_ID);
      if (!entry) return code;
      const sha = inputsFileOf(entry, ROOF_FITS_INDEXED).sha256;
      if (sha === key) writeArtifactIndex(indexDir, key, entry);
      else out(`roofs: not indexed: the run's inputs ${sha} are not ${key}`);
      return code;
    },
    {
      ...lockDeps,
      onWait: (h) => out(`roofs: waiting for pid ${h.pid} on ${h.host} (${key.slice(0, 12)})`)
    }
  );
}
