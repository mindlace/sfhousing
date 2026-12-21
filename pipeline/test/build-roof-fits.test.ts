import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FIXTURE_PROFILE } from '../config';
import { readLock, writeLock, type Lock, type LockEntry } from '../lib/lock';
import { ROOF_FITS_ID, roofFitsInputsOf, roofFitsUpstreamVersion } from '../lib/roofs/artifact';
import { roofFitsCodeHash } from '../lib/version';
import { LIDAR_LOCK, readRasterLock } from '../sources/lidar';
import { BuildError, build, roofFitsSampleProblem, staleWarnings } from '../steps/build';
import { MINI } from './helpers';

const REPO = resolve(import.meta.dirname, '../..');

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The mini's lock with its building-roof-fits entry derived from this tree, sample or not. */
async function lockWithFits(sample: boolean): Promise<Lock> {
  const lock = readLock(join(MINI, 'sources.lock.json'));
  const others = lock.sources.filter((s) => s.id !== ROOF_FITS_ID && s.id !== 'building-solids');
  const fits: LockEntry = {
    ...lock.sources.find((s) => s.id === ROOF_FITS_ID)!,
    upstreamVersion: roofFitsUpstreamVersion(
      roofFitsInputsOf({ sources: others }, readRasterLock(LIDAR_LOCK.fixture), {
        code: await roofFitsCodeHash(REPO),
        roofer: '',
        sample
      })
    )
  };
  return { sources: [...others, fits] };
}

const fitsWarnings = (w: string[]): string[] => w.filter((l) => l.startsWith(ROOF_FITS_ID));

describe('build and the building-roof-fits lock entry', () => {
  it('warns when the fits were derived under another ROOF_FITS config, and not otherwise', async () => {
    const lock = await lockWithFits(false);
    expect(fitsWarnings(await staleWarnings(lock, LIDAR_LOCK.fixture, REPO))).toEqual([]);
    const fits = lock.sources.find((s) => s.id === ROOF_FITS_ID)!;
    fits.upstreamVersion = fits.upstreamVersion.replace(
      /config=[0-9a-f]{12}/,
      'config=000000000000'
    );
    expect(fitsWarnings(await staleWarnings(lock, LIDAR_LOCK.fixture, REPO))).toEqual([
      expect.stringMatching(
        /^building-roof-fits were derived from ROOF_FITS config 0{12}, this tree has [0-9a-f]{12}: run npm run pipeline -- roofs to refresh$/
      )
    ]);
  });

  it('refuses a sample fits entry unless the build is a scratch build', async () => {
    const sample = await lockWithFits(true);
    expect(roofFitsSampleProblem(sample, false)).toBe(
      'building-roof-fits is a sample run: build it only from a scratch lock (--lock <path>)'
    );
    expect(roofFitsSampleProblem(sample, true)).toBeNull();
    expect(roofFitsSampleProblem(await lockWithFits(false), false)).toBeNull();
    expect(roofFitsSampleProblem({ sources: [] }, false)).toBeNull();
  });

  it('stops before writing anything on a sample fits entry in a build that is not scratch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sfh-build-sample-'));
    dirs.push(root);
    cpSync(MINI, root, { recursive: true });
    const lockPath = join(root, 'sources.lock.json');
    const lock = readLock(lockPath);
    const fits = lock.sources.find((s) => s.id === ROOF_FITS_ID)!;
    fits.upstreamVersion = fits.upstreamVersion.replace('sample=0', 'sample=1');
    writeLock(lockPath, lock);
    const outRoot = join(root, 'out');
    const run = build({
      lockPath,
      rawDir: join(root, 'raw'),
      rawByName: true,
      outRoot,
      derivedRoot: join(outRoot, 'derived'),
      datasetVersion: 'fixture-0',
      builtAt: '2026-10-10T00:00:00.000Z',
      profile: FIXTURE_PROFILE,
      skipTiles: true
    });
    await expect(run).rejects.toBeInstanceOf(BuildError);
    await expect(run).rejects.toThrow(/building-roof-fits is a sample run/);
    expect(existsSync(join(outRoot, 'fixture-0'))).toBe(false);
  });
});
