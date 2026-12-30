import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ROOF_FITS_INDEXED } from '../lib/boxes-index.js';
import { sharedCache } from '../lib/cache-root.js';
import type { Lock, LockEntry } from '../lib/lock.js';
import { OUTLINES_FILES, OUTLINES_ID } from '../lib/outlines/artifact.js';
import {
  ROOF_FITS_FILES,
  ROOF_FITS_GATED,
  ROOF_FITS_ID,
  ROOF_FITS_RECORDED,
  parseRoofFitsUpstreamVersion,
  roofFitsConfigHash,
  roofFitsFileOf,
  roofFitsInputsOf,
  roofFitsLockProblem,
  roofFitsStaleWarnings,
  roofFitsUpstreamVersion
} from '../lib/roofs/artifact.js';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const code = 'c'.repeat(64);
const roofer = 'e'.repeat(64);

/** The outlines are recorded by their table alone, which is found by its name. */
const nameOf = (id: string): string => (id === OUTLINES_ID ? OUTLINES_FILES.outlines : 'f');

const sourceEntry = (id: string, seed: string): LockEntry => ({
  id,
  files: [{ url: 'u', sha256: sha(`${id}${seed}`), bytes: 1, archiveKey: 'k', name: nameOf(id) }],
  retrievedAt: '2026-01-01T00:00:00Z',
  upstreamVersion: 'v',
  rowCount: 1,
  license: 'x',
  homepage: 'h'
});

const lockWith = (seeds: Record<string, string>): Lock => ({
  sources: Object.entries(seeds).map(([id, seed]) => sourceEntry(id, seed))
});

const mainSources = {
  'building-outlines': 'a',
  'building-boxes': 'a',
  'overture-buildings': 'a'
};
const rasterSources = { 'usgs-lidar-sf': 'a', 'sf-irg-2023': 'a' };

/** A main lock whose roof-fits entry was derived from the seeds above, then `moved` changed. */
function lockWithStaleFits(moved?: string): Lock {
  const derived = roofFitsInputsOf(lockWith(mainSources), lockWith(rasterSources), {
    code,
    roofer,
    sample: false
  });
  const fits: LockEntry = {
    ...sourceEntry(ROOF_FITS_ID, 'x'),
    upstreamVersion: roofFitsUpstreamVersion(derived)
  };
  const now = lockWith(moved ? { ...mainSources, [moved]: 'b' } : mainSources);
  return { sources: [...now.sources, fits] };
}

describe('building-roof-fits artifact', () => {
  it('gates on the outlines, boxes and footprints and records the LiDAR and the photos', () => {
    expect(ROOF_FITS_GATED).toEqual(['building-outlines', 'building-boxes', 'overture-buildings']);
    expect(ROOF_FITS_RECORDED).toEqual([
      'building-outlines',
      'building-boxes',
      'overture-buildings',
      'usgs-lidar-sf',
      'sf-irg-2023'
    ]);
    expect(roofFitsConfigHash()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('round-trips the upstream version with sample 0 and 1', () => {
    for (const sample of [false, true]) {
      const i = roofFitsInputsOf(lockWith(mainSources), lockWith({ 'usgs-lidar-sf': 'a' }), {
        code,
        roofer,
        sample
      });
      const text = roofFitsUpstreamVersion(i);
      expect(text).toMatch(
        new RegExp(`^roof-fits/2 code=c{12} config=[0-9a-f]{12} roofer=e{12} sample=${+sample} `)
      );
      expect(text).toContain('sf-irg-2023=-');
      const parsed = parseRoofFitsUpstreamVersion(text);
      expect(parsed.sample).toBe(sample);
      expect(parsed.code).toBe('c'.repeat(12));
      expect(parsed.roofer).toBe('e'.repeat(12));
      expect(parsed.sources['usgs-lidar-sf']).toBe(i.sources['usgs-lidar-sf'].slice(0, 12));
      expect(parsed.sources).not.toHaveProperty('sf-irg-2023');
    }
  });

  it('refuses another version format', () => {
    expect(() => parseRoofFitsUpstreamVersion('solids/1 code=-')).toThrow(/roof-fits\/2/);
    expect(() => parseRoofFitsUpstreamVersion('roof-fits/2 sample=2')).toThrow(/bad field/);
  });

  it('is a problem when a gated source differs', () => {
    expect(roofFitsLockProblem(lockWithStaleFits('building-boxes'))).toMatch(
      /building-roof-fits were derived from building-boxes \w{12}, the lock has \w{12}: run npm run pipeline -- roofs$/
    );
    expect(roofFitsLockProblem(lockWithStaleFits())).toBeNull();
    expect(roofFitsLockProblem(lockWith(mainSources))).toBeNull();
  });

  it('only warns on a code or config change, and on the raster sources and the roofer pin', () => {
    const lock = lockWithStaleFits();
    expect(roofFitsStaleWarnings(lock, code)).toEqual([]);
    const moved = roofFitsStaleWarnings(lock, 'd'.repeat(64));
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatch(
      /from roof-fit code c{12}, this tree has d{12}: run npm run pipeline -- roofs to refresh$/
    );
    expect(roofFitsLockProblem(lock)).toBeNull();
    const rasterLock = lockWith({ ...rasterSources, 'sf-irg-2023': 'b' });
    expect(roofFitsStaleWarnings(lock, code, { rasterLock })).toEqual([
      expect.stringMatching(/from sf-irg-2023 \w{12}, the raster lock has \w{12}: run npm/)
    ]);
    expect(roofFitsStaleWarnings(lock, code, { roofer: 'f'.repeat(64) })).toHaveLength(1);
  });

  it('finds its parquet by lock entry and puts its index beside the others', () => {
    const entry = sourceEntry(ROOF_FITS_ID, 'x');
    entry.files = Object.values(ROOF_FITS_FILES).map((name) => ({
      ...entry.files[0],
      name,
      sha256: sha(name)
    }));
    expect(roofFitsFileOf({ sources: [entry] }, '/raw', true)).toBe(`/raw/${ROOF_FITS_FILES.fits}`);
    expect(roofFitsFileOf({ sources: [] }, '/raw', true)).toBeNull();
    expect(ROOF_FITS_INDEXED).toEqual({ id: ROOF_FITS_ID, inputsName: ROOF_FITS_FILES.inputs });
    expect(sharedCache('/c').roofsIndex).toBe('/c/roofs-index');
    expect(sharedCache('/c').roofsWork).toBe('/c/roofs-work');
  });
});
