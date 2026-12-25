import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FIXTURE_PROFILE } from '../config';
import { GROUND } from '../ground-config';
import { DECKS_FILES } from '../lib/decks/artifact';
import {
  GROUND_FILES,
  GROUND_GATED,
  GROUND_ID,
  groundFarFileOf,
  groundFileOf,
  groundInputsOf,
  groundLockProblem,
  groundStaleWarnings,
  groundUpstreamVersion
} from '../lib/ground/artifact';
import { canonicalJson, readLock, writeLock, type Lock, type LockEntry } from '../lib/lock';
import { groundCodeHash } from '../lib/version';
import { BuildError, build, staleWarnings } from '../steps/build';
import { LIDAR_LOCK, readLidarLock } from '../sources/lidar';
import { MINI } from './helpers';

const REPO = resolve(import.meta.dirname, '../..');
const CODE = 'c'.repeat(64);
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

const entry = (id: string, seed: string): LockEntry => ({
  id,
  files: [{ url: 'u', sha256: sha(`${id}${seed}`), bytes: 1, archiveKey: 'k', name: 'f' }],
  retrievedAt: '2026-01-01T00:00:00Z',
  upstreamVersion: 'v',
  rowCount: 1,
  license: 'x',
  homepage: 'h'
});
/** The decks' entry, its lines and its other files of these seeds. */
const decksEntry = (lines: string, others = 'a'): LockEntry => {
  const [file] = entry('', '').files;
  const files = [
    { ...file, name: DECKS_FILES.decks, sha256: sha(lines) },
    { ...file, name: DECKS_FILES.inputs, sha256: sha(others) }
  ];
  return { ...entry('bridge-decks', ''), files };
};
const main = (seeds: { basemap?: string; usgs?: string; decks?: LockEntry } = {}): Lock => ({
  sources: [
    entry('protomaps-basemap', seeds.basemap ?? 'a'),
    entry('usgs-3dep-13', seeds.usgs ?? 'a'),
    seeds.decks ?? decksEntry('a')
  ]
});
const lidar = (seed = 'a'): Lock => ({ sources: [entry('usgs-lidar-sf', seed)] });

/** `lock` with a ground entry derived from the locks as they were at first. */
const withGround = (lock: Lock, from = groundInputsOf(main(), lidar(), CODE)): Lock => ({
  sources: [
    ...lock.sources,
    { ...entry(GROUND_ID, ''), upstreamVersion: groundUpstreamVersion(from) }
  ]
});

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('ground-surface artifact', () => {
  it('covers 18 x 18 tiles with the numbers of the plan', () => {
    expect(GROUND).toEqual({
      grid: { x0: 5231 * 256, y0: 12658 * 256, width: 4608, height: 4608 },
      far: { zoom: 11, x0: 320 * 256, y0: 784 * 256, width: 4096, height: 4096, maskZoom: 10 },
      abutmentM: 2,
      shadowM: 4,
      rimCells: 2,
      lowShare: 0.1,
      scanDepth: 7,
      surveyGapM: 60,
      blendM: 100,
      seaM: 1,
      lakeRimShare: 0.1,
      streetsUnder: [
        {
          name: 'Blanken Avenue',
          line: [
            [-122.395901, 37.710897],
            [-122.395088, 37.711006]
          ],
          widthM: 12
        }
      ]
    });
    expect(GROUND_GATED).toEqual(['protomaps-basemap', 'usgs-3dep-13', 'bridge-decks']);
  });

  it('records the code, the config and each source, none for one not locked', () => {
    const inputs = groundInputsOf({ sources: [entry('protomaps-basemap', 'a')] }, null, CODE);
    expect(inputs).toEqual({
      code: CODE,
      config: sha(canonicalJson(GROUND)),
      sources: {
        'protomaps-basemap': sha(sha('protomaps-basemapa')),
        'usgs-3dep-13': 'none',
        'bridge-decks': 'none',
        'usgs-lidar-sf': 'none'
      }
    });
    expect(groundUpstreamVersion(inputs)).toMatch(
      /^ground\/1 code=c{12} config=\w{12} protomaps-basemap=\w{12} usgs-3dep-13=none bridge-decks=none usgs-lidar-sf=none$/
    );
  });

  it('gates on the basemap and the USGS file, warns on the rest', () => {
    expect(groundLockProblem(withGround(main()))).toBeNull();
    expect(groundStaleWarnings(withGround(main()), lidar(), CODE)).toEqual([]);

    expect(groundLockProblem(withGround(main({ basemap: 'b' })))).toMatch(
      /^ground-surface was derived from protomaps-basemap \w{12}, the lock has \w{12}: run npm run pipeline -- ground$/
    );
    expect(groundLockProblem(withGround(main({ usgs: 'b' })))).toMatch(/usgs-3dep-13/);
    expect(groundLockProblem(withGround({ sources: [] }))).toMatch(
      /protomaps-basemap \w{12}, the lock has none; .*usgs-3dep-13 \w{12}, the lock has none/
    );
    expect(groundStaleWarnings(withGround(main({ basemap: 'b' })), lidar(), CODE)).toEqual([]);

    expect(groundStaleWarnings(withGround(main()), lidar('b'), CODE)).toEqual([
      expect.stringMatching(
        /^ground-surface was derived from usgs-lidar-sf \w{12}, the LiDAR lock has \w{12}: run npm run pipeline -- ground to refresh$/
      )
    ]);
    expect(groundStaleWarnings(withGround(main()), lidar(), 'd'.repeat(64))).toEqual([
      expect.stringMatching(/ground code c{12}, this tree has d{12}/)
    ]);
    const older = { ...groundInputsOf(main(), lidar(), CODE), config: 'e'.repeat(64) };
    expect(groundStaleWarnings(withGround(main(), older), lidar(), CODE)).toEqual([
      expect.stringMatching(/GROUND config e{12}, this tree has \w{12}/)
    ]);

    expect(groundLockProblem(main())).toBeNull();
    expect(groundStaleWarnings(main(), lidar('b'), CODE)).toEqual([]);
  });

  it('a new bridge-decks stops the build until ground is run again', () => {
    const moved = main({ decks: decksEntry('b') });
    expect(groundLockProblem(withGround(moved))).toMatch(
      /^ground-surface was derived from bridge-decks \w{12}, the lock has \w{12}: run npm run pipeline -- ground$/
    );
    expect(groundLockProblem(withGround(moved, groundInputsOf(moved, lidar(), CODE)))).toBeNull();
    // the same lines from another run of decks are the same ground
    expect(groundLockProblem(withGround(main({ decks: decksEntry('a', 'b') })))).toBeNull();
    // an artifact from before the ground read the decks
    const [ground] = withGround({ sources: [] }).sources;
    const upstreamVersion = ground.upstreamVersion.replace(/ bridge-decks=\w+/, '');
    const before = { sources: [...main().sources, { ...ground, upstreamVersion }] };
    expect(groundLockProblem(before)).toMatch(
      /lacks 'bridge-decks': run npm run pipeline -- ground$/
    );
  });

  it('stops on an entry in another format', () => {
    const odd = { sources: [...main().sources, entry(GROUND_ID, '')] };
    expect(groundLockProblem(odd)).toMatch(/not ground\/1: v: run npm run pipeline -- ground$/);
    expect(groundStaleWarnings(odd, lidar(), CODE)).toEqual([]);
  });

  it('finds the grid file by lock entry', () => {
    const ground = entry(GROUND_ID, '');
    ground.files = [{ ...ground.files[0], name: GROUND_FILES.ground, sha256: 'abc' }];
    expect(groundFileOf({ sources: [ground] }, '/raw', false)).toBe('/raw/abc');
    expect(groundFileOf({ sources: [ground] }, '/raw', true)).toBe(
      '/raw/ground-surface/ground.bin'
    );
    expect(groundFileOf(main(), '/raw', false)).toBeNull();
    expect(() => groundFileOf({ sources: [entry(GROUND_ID, '')] }, '/raw', false)).toThrow(
      /lists no ground-surface\/ground\.bin/
    );
  });
});

describe('the far grid of the artifact', () => {
  it('is found by lock entry, and is null in an artifact locked before there was one', () => {
    const ground = entry(GROUND_ID, '');
    const files = [
      { ...ground.files[0], name: GROUND_FILES.ground, sha256: 'abc' },
      { ...ground.files[0], name: GROUND_FILES.far, sha256: 'def' }
    ];
    const lock = { sources: [{ ...ground, files }] };
    expect(groundFarFileOf(lock, '/raw', false)).toBe('/raw/def');
    expect(groundFarFileOf(lock, '/raw', true)).toBe('/raw/ground-surface/far.bin');
    const before = { sources: [{ ...ground, files: files.slice(0, 1) }] };
    expect(groundFileOf(before, '/raw', false)).toBe('/raw/abc');
    expect(groundFarFileOf(before, '/raw', false)).toBeNull();
    expect(groundFarFileOf(main(), '/raw', false)).toBeNull();
  });

  it('is no gate: an artifact without it builds, with a warning for the config', () => {
    // GROUND as it was hashed before `far`
    const { far: _far, ...before } = GROUND;
    const older = { ...groundInputsOf(main(), lidar(), CODE), config: sha(canonicalJson(before)) };
    const lock = withGround(main(), older);
    expect(groundLockProblem(lock)).toBeNull();
    expect(groundStaleWarnings(lock, lidar(), CODE)).toEqual([
      expect.stringMatching(
        /GROUND config \w{12}, this tree has \w{12}: run npm run pipeline -- ground/
      )
    ]);
  });
});

describe('build and the ground-surface lock entry', () => {
  const mini = () => readLock(join(MINI, 'sources.lock.json'));

  it('warns on another LiDAR lock, and not on this tree', async () => {
    const at = groundInputsOf(
      mini(),
      readLidarLock(LIDAR_LOCK.fixture),
      await groundCodeHash(REPO)
    );
    const lock = withGround(mini(), at);
    const warnings = async (raster: string) =>
      (await staleWarnings(lock, raster, REPO)).filter((w) => w.startsWith(GROUND_ID));
    expect(await warnings(LIDAR_LOCK.fixture)).toEqual([]);
    expect(await warnings(LIDAR_LOCK.live)).toEqual([expect.stringContaining('usgs-lidar-sf')]);
  });

  it.each(['protomaps-basemap', 'bridge-decks'])(
    'stops before writing anything when %s moved',
    async (id) => {
      const root = mkdtempSync(join(tmpdir(), 'sfh-build-ground-'));
      dirs.push(root);
      cpSync(MINI, root, { recursive: true });
      const lockPath = join(root, 'sources.lock.json');
      // no files: the raw check passes and the gate is what stops the build
      const now = groundInputsOf(mini(), readLidarLock(LIDAR_LOCK.fixture), CODE);
      const older = { ...now, sources: { ...now.sources, [id]: sha('older') } };
      const [ground] = withGround({ sources: [] }, older).sources;
      const kept = mini().sources.filter((s) => s.id !== GROUND_ID);
      writeLock(lockPath, { sources: [...kept, { ...ground, files: [] }] });
      const run = build({
        lockPath,
        rawDir: join(root, 'raw'),
        rawByName: true,
        outRoot: join(root, 'out'),
        derivedRoot: join(root, 'out/derived'),
        datasetVersion: 'fixture-0',
        builtAt: '2026-10-10T00:00:00.000Z',
        profile: FIXTURE_PROFILE,
        skipTiles: true
      });
      await expect(run).rejects.toBeInstanceOf(BuildError);
      await expect(run).rejects.toThrow(`ground-surface was derived from ${id}`);
      expect(existsSync(join(root, 'out/fixture-0'))).toBe(false);
    }
  );
});
