import { describe, expect, it } from 'vitest';
import {
  OUTLINES_FILES,
  OUTLINES_GATED,
  OUTLINES_ID,
  outlinesFileOf,
  outlinesHash,
  outlinesInputsOf,
  outlinesLockProblem,
  outlinesStaleWarnings,
  outlinesUpstreamVersion
} from '../lib/outlines/artifact';
import type { Lock, LockEntry } from '../lib/lock';

const entry = (id: string, digit: string): LockEntry => ({
  id,
  files: [
    { url: `https://x/${id}`, sha256: digit.repeat(64), bytes: 1, archiveKey: id, name: `${id}.x` }
  ],
  retrievedAt: '2026-10-10T00:00:00.000Z',
  upstreamVersion: 'x',
  rowCount: 1,
  license: 'x',
  homepage: 'https://x'
});
const code = 'c'.repeat(64);
const answers = 'a'.repeat(64);
const lidar: Lock = { sources: [entry('usgs-lidar-sf', '5')] };
const sources: Lock = {
  sources: [
    entry('datasf-footprints', '1'),
    entry('datasf-neighborhoods', '2'),
    entry('datasf-parcels', '3'),
    entry('overture-buildings', '4'),
    entry('protomaps-basemap', '6')
  ]
};
const lock: Lock = {
  sources: [
    ...sources.sources,
    {
      ...entry(OUTLINES_ID, '7'),
      files: Object.values(OUTLINES_FILES).map((name, i) => ({
        url: `derived:${name}`,
        sha256: String(8 + i).repeat(64),
        bytes: 1,
        archiveKey: name,
        name
      })),
      upstreamVersion: outlinesUpstreamVersion(outlinesInputsOf(sources, lidar, answers, code))
    }
  ]
};
/** The lock with other files of one source. */
const withOther = (from: Lock, id: string): Lock => ({
  sources: from.sources.map((s) => (s.id === id ? { ...entry(id, '0') } : s))
});
const without = (from: Lock, id: string): Lock => ({
  sources: from.sources.filter((s) => s.id !== id)
});

describe('the outlines entry of a lock', () => {
  it('is stopped by other sources or answers, and only warned of other code', () => {
    expect(outlinesLockProblem(withOther(lock, 'datasf-footprints'), answers)).toMatch(
      /datasf-footprints .* run npm run pipeline -- outlines$/
    );
    expect(outlinesLockProblem(lock, 'other')).toMatch(/other answers/);
    expect(outlinesLockProblem(lock, answers)).toBeNull();
    expect(outlinesStaleWarnings(lock, lidar, answers, code)).toEqual([]);
    expect(outlinesStaleWarnings(lock, lidar, answers, 'f'.repeat(64))).toHaveLength(1);
  });

  it('is stopped by each gated source, also one that is gone, and names every one', () => {
    for (const id of OUTLINES_GATED) {
      expect(outlinesLockProblem(withOther(lock, id), answers)).toContain(id);
      expect(outlinesLockProblem(without(lock, id), answers)).toContain(id);
    }
    const both = OUTLINES_GATED.reduce(withOther, lock);
    expect(outlinesLockProblem(both, 'other')?.split('; ')).toHaveLength(3);
  });

  it.each(['datasf-parcels', 'datasf-neighborhoods', 'protomaps-basemap'])(
    'is only warned of another %s',
    (id) => {
      const other = withOther(lock, id);
      expect(outlinesLockProblem(other, answers)).toBeNull();
      const warnings = outlinesStaleWarnings(other, lidar, answers, code);
      expect(warnings).toEqual([expect.stringContaining(id)]);
    }
  );

  it('is only warned of another survey, read from the LiDAR lock', () => {
    const warnings = outlinesStaleWarnings(lock, withOther(lidar, 'usgs-lidar-sf'), answers, code);
    expect(warnings).toEqual([expect.stringMatching(/usgs-lidar-sf .* the LiDAR lock has/)]);
    expect(outlinesStaleWarnings(lock, null, answers, code)).toHaveLength(1);
  });

  it('is refused when its record cannot be read', () => {
    const broken: Lock = {
      sources: lock.sources.map((s) =>
        s.id === OUTLINES_ID ? { ...s, upstreamVersion: 'outlines/0 code=1' } : s
      )
    };
    expect(outlinesLockProblem(broken, answers)).toMatch(/is not outlines\/1.* -- outlines$/);
    expect(outlinesStaleWarnings(broken, lidar, answers, code)).toEqual([]);
  });

  it('says nothing of a lock without one', () => {
    expect(outlinesLockProblem(sources, answers)).toBeNull();
    expect(outlinesStaleWarnings(sources, lidar, answers, code)).toEqual([]);
  });

  it('has the hash of the outlines alone, not of the record of its inputs', () => {
    const again: Lock = {
      sources: lock.sources.map((s) => ({
        ...s,
        files: s.files.map((f) =>
          f.name === OUTLINES_FILES.inputs ? { ...f, sha256: 'e'.repeat(64) } : f
        )
      }))
    };
    expect(outlinesHash(again)).toBe(outlinesHash(lock));
    expect(outlinesHash(lock)).toBe('8'.repeat(64));
    expect(outlinesHash(sources)).toBe('');
  });

  it('gives the file by its hash or by its name, and throws without one', () => {
    expect(outlinesFileOf(lock, '/raw', false)).toBe(`/raw/${'8'.repeat(64)}`);
    expect(outlinesFileOf(lock, '/raw', true)).toBe('/raw/building-outlines/outlines.parquet');
    expect(() => outlinesFileOf(sources, '/raw', true)).toThrow(
      'no building-outlines in the lock: run npm run pipeline -- outlines'
    );
  });
});
