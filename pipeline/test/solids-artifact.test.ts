import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BOXES_INDEXED,
  reusableEntry,
  SOLIDS_INDEXED,
  writeArtifactIndex
} from '../lib/boxes-index.js';
import { canonicalJson, type Lock, type LockEntry } from '../lib/lock.js';
import { OUTLINES_FILES, OUTLINES_ID } from '../lib/outlines/artifact.js';
import {
  SOLIDS_FILES,
  SOLIDS_GATED,
  SOLIDS_ID,
  SOLIDS_RECORDED,
  parseSolidsUpstreamVersion,
  solidsConfigHash,
  solidsFilesOf,
  solidsInputsOf,
  solidsLiveProblem,
  solidsLockProblem,
  solidsStaleWarnings,
  solidsUpstreamVersion
} from '../lib/solids/artifact.js';
import { sharedCache } from '../lib/cache-root.js';
import { SOLIDS, TOWERS } from '../solids-config.js';

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const code = 'c'.repeat(64);
const shapes = '5'.repeat(64);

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

const everySource = Object.fromEntries(SOLIDS_RECORDED.map((id) => [id, 'a']));
const survey = lockWith({ 'usgs-lidar-sf': 'a' });

/** A lock whose solids entry was derived from `everySource`, then `moved` changed. */
function lockWithStaleSolids(moved: string): Lock {
  const derived = solidsInputsOf(lockWith(everySource), survey, code, shapes);
  const solids: LockEntry = {
    ...sourceEntry(SOLIDS_ID, 'x'),
    upstreamVersion: solidsUpstreamVersion(derived)
  };
  const now = lockWith({ ...everySource, [moved]: 'b' });
  return { sources: [...now.sources, solids] };
}

describe('building-solids artifact', () => {
  it('names the config and its thresholds', () => {
    expect(SOLIDS).toEqual({
      coverageMin: 0.98,
      insideSteps: 1,
      pieceTriangleCap: 65_536,
      simplifySteps: 2,
      holeFillMaxEdges: 8,
      holeFillMaxAreaM2: 1
    });
    expect(TOWERS).toEqual({
      triangles: 25_000,
      pastFootprintM: 8,
      boundaryM: 2,
      overlapLookM2: 5,
      volumeShare: 0.001,
      regionStepM: 0.5
    });
    const both = canonicalJson({ solids: SOLIDS, towers: TOWERS });
    expect(solidsConfigHash()).toBe(sha(both));
    expect(SOLIDS_GATED).toEqual([
      'building-outlines',
      'building-boxes',
      'overture-buildings',
      'datasf-parcels',
      'protomaps-basemap',
      'building-roof-fits',
      'building-fronts',
      'ground-surface'
    ]);
  });

  it('round-trips the upstream version', () => {
    const i = solidsInputsOf(
      lockWith({ 'building-boxes': 'a', 'datasf-parcels': 'b' }),
      survey,
      code,
      shapes
    );
    const text = solidsUpstreamVersion(i);
    expect(text.startsWith('solids/5 code=cccccccccccc config=')).toBe(true);
    expect(text).toContain('overture-buildings=-');
    const parsed = parseSolidsUpstreamVersion(text);
    expect(parsed.sources['datasf-parcels']).toBe(i.sources['datasf-parcels'].slice(0, 12));
    expect(parsed.sources).not.toHaveProperty('overture-buildings');
    expect(parsed.code).toBe('c'.repeat(12));
    expect(parsed.shapes).toBe('5'.repeat(12));
    expect(text).toMatch(/ config=\w{12} shapes=5{12} /);
  });

  it('refuses another version format', () => {
    expect(() => parseSolidsUpstreamVersion('boxes/3 code=-')).toThrow(/solids\/5/);
    expect(() => parseSolidsUpstreamVersion('solids/5 code=zz')).toThrow(/bad field/);
  });

  it('stops build on a gated source that moved', () => {
    expect(solidsLockProblem(lockWithStaleSolids('datasf-parcels'))).toMatch(
      /building-solids were derived from datasf-parcels \w{12}, the lock has \w{12}: run npm run pipeline -- solids$/
    );
    expect(solidsLockProblem(lockWith(everySource))).toBeNull();
  });

  it('only warns on the code, the config and the other sources', () => {
    const lock = lockWithStaleSolids('datasf-landuse-2023');
    expect(solidsStaleWarnings(lock, survey, code, shapes)).toHaveLength(1);
    expect(solidsStaleWarnings(lock, survey, code, shapes)[0]).toMatch(
      /derived from datasf-landuse-2023 .*: run npm run pipeline -- solids to refresh$/
    );
    expect(solidsLockProblem(lock)).toBeNull();
    expect(solidsStaleWarnings(lock, survey, 'd'.repeat(64), shapes)).toHaveLength(2);
    expect(solidsStaleWarnings(lockWith(everySource), survey, code, shapes)).toEqual([]);
  });

  it('warns when the hand-made shapes are others, and refuses nothing', () => {
    const lock = lockWithStaleSolids('datasf-landuse-2023');
    lock.sources = [...lockWith(everySource).sources, lock.sources[lock.sources.length - 1]];
    expect(solidsStaleWarnings(lock, survey, code, shapes)).toEqual([]);
    expect(solidsStaleWarnings(lock, survey, code, '6'.repeat(64))).toEqual([
      'building-solids was made with other hand-made shapes: run npm run pipeline -- solids'
    ]);
    expect(solidsLockProblem(lock)).toBeNull();
  });

  it('warns when the survey the reviews were made on has moved', () => {
    const inputs = solidsInputsOf(lockWith(everySource), survey, code, shapes);
    const locked = (upstreamVersion: string): Lock => ({
      sources: [
        ...lockWith(everySource).sources,
        { ...sourceEntry(SOLIDS_ID, 'x'), upstreamVersion }
      ]
    });
    const lock = locked(solidsUpstreamVersion(inputs));
    expect(solidsStaleWarnings(lock, survey, code, shapes)).toEqual([]);
    const moved = lockWith({ 'usgs-lidar-sf': 'b' });
    const warning = expect.stringMatching(
      /derived from usgs-lidar-sf \w{12}, the LiDAR lock has \w{12}: run npm run pipeline -- solids to refresh$/
    );
    expect(solidsStaleWarnings(lock, moved, code, shapes)).toEqual([warning]);
    expect(solidsLockProblem(lock)).toBeNull();
    // one made without a survey: a warning too, never a refusal
    const without = locked(
      solidsUpstreamVersion(solidsInputsOf(lockWith(everySource), null, code, shapes))
    );
    expect(solidsLockProblem(without)).toBeNull();
    expect(solidsStaleWarnings(without, survey, code, shapes)).toEqual([
      expect.stringContaining('derived from usgs-lidar-sf -, the LiDAR lock has')
    ]);
  });

  it('ships no fronts made without the LiDAR', () => {
    const made = (lidar: Lock | null, without: string[] = []): Lock => {
      const lock = lockWith(everySource);
      const upstreamVersion = solidsUpstreamVersion(solidsInputsOf(lock, lidar, code, shapes));
      const sources = lock.sources.filter((s) => !without.includes(s.id));
      return { sources: [...sources, { ...sourceEntry(SOLIDS_ID, 'x'), upstreamVersion }] };
    };
    expect(solidsLiveProblem(made(null))).toMatch(/fetch --restore --lidar, then .* solids$/);
    expect(solidsLiveProblem(made(survey))).toBeNull();
    // no house has a front: the LiDAR chose nothing
    expect(solidsLiveProblem(made(null, ['building-fronts']))).toBeNull();
    // none, and one that solidsLockProblem reports
    expect(solidsLiveProblem(lockWith(everySource))).toBeNull();
    const odd = { sources: [...lockWith(everySource).sources, sourceEntry(SOLIDS_ID, 'x')] };
    expect(solidsLiveProblem(odd)).toBeNull();
  });

  it('names the config by both of its parts', () => {
    const lock = lockWith(everySource);
    const upstreamVersion = solidsUpstreamVersion({
      ...solidsInputsOf(lock, survey, code, shapes),
      config: 'e'.repeat(64)
    });
    lock.sources.push({ ...sourceEntry(SOLIDS_ID, 'x'), upstreamVersion });
    expect(solidsStaleWarnings(lock, survey, code, shapes)).toEqual([
      expect.stringContaining('derived from SOLIDS and TOWERS config eeeeeeeeeeee, this tree has')
    ]);
  });

  it('finds its three parquet files by lock entry', () => {
    const entry = sourceEntry(SOLIDS_ID, 'x');
    entry.files = Object.values(SOLIDS_FILES).map((name) => ({
      ...entry.files[0],
      name,
      sha256: sha(name)
    }));
    expect(solidsFilesOf({ sources: [entry] }, '/raw', true)).toEqual({
      buildings: `/raw/${SOLIDS_FILES.buildings}`,
      pieces: `/raw/${SOLIDS_FILES.pieces}`,
      fronts: `/raw/${SOLIDS_FILES.fronts}`
    });
    expect(solidsFilesOf({ sources: [] }, '/raw', true)).toBeNull();
  });

  it('puts its index beside the boxes one', () => {
    expect(sharedCache('/c').solidsIndex).toBe('/c/solids-index');
  });
});

describe('the shared artifact index', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'solids-index-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reuses a recorded solids entry only for its own id', async () => {
    const raw = join(dir, 'raw');
    mkdirSync(join(raw, 'building-solids'), { recursive: true });
    const inputs = '{"schema":1}\n';
    const contents = {
      [SOLIDS_FILES.buildings]: 'b',
      [SOLIDS_FILES.pieces]: 'p',
      [SOLIDS_FILES.fronts]: 'f',
      [SOLIDS_FILES.inputs]: inputs
    };
    for (const [name, text] of Object.entries(contents)) writeFileSync(join(raw, name), text);
    const base = sourceEntry(SOLIDS_ID, 'x');
    const entry: LockEntry = {
      ...base,
      files: Object.entries(contents).map(([name, text]) => ({
        ...base.files[0],
        name,
        sha256: sha(text),
        bytes: text.length
      }))
    };
    const key = sha(inputs);
    const idx = join(dir, 'idx');
    writeArtifactIndex(idx, key, entry);
    expect(await reusableEntry(idx, key, raw, true, SOLIDS_INDEXED)).toEqual(entry);
    expect(await reusableEntry(idx, key, raw, true, BOXES_INDEXED)).toBeNull();
    expect(await reusableEntry(idx, key, raw, true)).toBeNull();
  });
});
