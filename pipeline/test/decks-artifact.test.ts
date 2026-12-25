import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FIXTURE_PROFILE } from '../config';
import { DECKS } from '../decks-config';
import { GROUND } from '../ground-config';
import {
  DECKS_FILES,
  DECKS_GATED,
  DECKS_ID,
  decksFileOf,
  decksInputsOf,
  decksLockProblem,
  decksMeasuredFileOf,
  decksUnseenFileOf,
  decksStaleWarnings,
  decksUpstreamVersion,
  parseDeckLines
} from '../lib/decks/artifact';
import type { DeckLine } from '../lib/decks/artifact';
import { canonicalJson, readLock, writeLock, type Lock, type LockEntry } from '../lib/lock';
import { DECKS_CODE_PATHS, decksCodeHash } from '../lib/version';
import { LIDAR_LOCK, readLidarLock } from '../sources/lidar';
import { BuildError, build, staleWarnings } from '../steps/build';
import { MINI } from './helpers';

const REPO = resolve(import.meta.dirname, '../..');
const CODE = 'c'.repeat(64);
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

const LINE: DeckLine = {
  id: 'w1+w2',
  structure: 'golden-gate-bridge',
  paint: 'highway',
  slab: true,
  rule: 'measured',
  stations: [
    [-122.42, 37.76, 29.2, 8, 7.5],
    [-122.419, 37.76, 30, 8, 7.5]
  ],
  approaches: [[[-122.4201, 37.76, 29.1]], []],
  square: [false, true],
  approachAtEdge: [false, false]
};

describe('bridge-decks artifact', () => {
  it('reads back what it wrote, and refuses a line of one station or an unknown paint or rule', () => {
    const lines = [LINE, { ...LINE, id: 'w3', structure: null, slab: false }];
    expect(parseDeckLines(JSON.parse(JSON.stringify(lines)))).toEqual(lines);
    const refused: [object, RegExp][] = [
      [{ stations: LINE.stations.slice(0, 1) }, /stations/],
      [{ paint: 'motorway' }, /paint/],
      [{ rule: 'guessed' }, /rule/]
    ];
    for (const [over, names] of refused)
      expect(() => parseDeckLines([LINE, { ...LINE, ...over }])).toThrow(names);
    expect(() => parseDeckLines({ lines })).toThrow();
  });

  it('finds the locked lines by name or by hash, and none without the entry', () => {
    const file = {
      url: `derived:${DECKS_FILES.decks}`,
      sha256: 'abc',
      bytes: 1,
      archiveKey: 'sources/abc.json',
      name: DECKS_FILES.decks
    };
    const entry: LockEntry = {
      id: DECKS_ID,
      files: [file],
      retrievedAt: '2026-10-10T00:00:00.000Z',
      upstreamVersion: '',
      rowCount: 1,
      license: 'ODbL-1.0',
      homepage: ''
    };
    expect(decksFileOf({ sources: [entry] }, '/raw', false)).toBe('/raw/abc');
    expect(decksFileOf({ sources: [entry] }, '/raw', true)).toBe('/raw/bridge-decks/decks.json');
    expect(decksFileOf({ sources: [] }, '/raw', true)).toBeNull();
    const measured = { ...file, name: DECKS_FILES.measured, sha256: 'def' };
    expect(
      decksMeasuredFileOf({ sources: [{ ...entry, files: [file, measured] }] }, '/raw', false)
    ).toBe('/raw/def');
    const unseen = { ...file, name: DECKS_FILES.unseen };
    expect(decksUnseenFileOf({ sources: [{ ...entry, files: [unseen] }] }, '/raw', true)).toBe(
      '/raw/bridge-decks/unseen.json'
    );
    expect(() => decksFileOf({ sources: [{ ...entry, files: [] }] }, '/raw', true)).toThrow(
      /lists no bridge-decks\/decks\.json/
    );
  });
});

const source = (id: string, seed: string): LockEntry => ({
  id,
  files: [{ url: 'u', sha256: sha(`${id}${seed}`), bytes: 1, archiveKey: 'k', name: 'f' }],
  retrievedAt: '2026-01-01T00:00:00Z',
  upstreamVersion: 'v',
  rowCount: 1,
  license: 'x',
  homepage: 'h'
});
const main = (seeds: { roads?: string; basemap?: string; usgs?: string } = {}): Lock => ({
  sources: [
    source('overture-roads', seeds.roads ?? 'a'),
    source('protomaps-basemap', seeds.basemap ?? 'a'),
    source('usgs-3dep-13', seeds.usgs ?? 'a')
  ]
});
const lidar = (seed = 'a'): Lock => ({ sources: [source('usgs-lidar-sf', seed)] });

/** `lock` with a decks entry derived from the locks as they were at first. */
const withDecks = (lock: Lock, from = decksInputsOf(main(), lidar(), CODE)): Lock => ({
  sources: [
    ...lock.sources,
    { ...source(DECKS_ID, ''), upstreamVersion: decksUpstreamVersion(from) }
  ]
});

describe('what the decks were derived from', () => {
  it('records the code, the config with the grid, and each source, none for one not locked', () => {
    const inputs = decksInputsOf({ sources: [source('overture-roads', 'a')] }, null, CODE);
    expect(inputs).toEqual({
      code: CODE,
      config: sha(canonicalJson({ ...DECKS, grid: GROUND.grid })),
      sources: {
        'overture-roads': sha(sha('overture-roadsa')),
        'protomaps-basemap': 'none',
        'usgs-3dep-13': 'none',
        'usgs-lidar-sf': 'none'
      }
    });
    expect(decksUpstreamVersion(inputs)).toMatch(
      /^decks\/2 code=c{12} config=\w{12} overture-roads=\w{12} protomaps-basemap=none usgs-3dep-13=none usgs-lidar-sf=none$/
    );
  });

  it('new roads or a new basemap stop the build; new LiDAR, code or config only warns', () => {
    expect(DECKS_GATED).toEqual(['overture-roads', 'protomaps-basemap']);
    expect(decksLockProblem(withDecks(main()))).toBeNull();
    expect(decksStaleWarnings(withDecks(main()), lidar(), CODE)).toEqual([]);

    for (const [seeds, id] of [
      [{ roads: 'b' }, 'overture-roads'],
      [{ basemap: 'b' }, 'protomaps-basemap']
    ] as const) {
      expect(decksLockProblem(withDecks(main(seeds)))).toMatch(
        new RegExp(
          `^bridge-decks was derived from ${id} \\w{12}, the lock has \\w{12}: run npm run pipeline -- decks$`
        )
      );
      expect(decksStaleWarnings(withDecks(main(seeds)), lidar(), CODE)).toEqual([]);
    }
    expect(decksLockProblem(withDecks({ sources: [] }))).toMatch(
      /overture-roads \w{12}, the lock has none; .*protomaps-basemap \w{12}, the lock has none/
    );

    const older = { ...decksInputsOf(main(), lidar(), CODE), config: 'e'.repeat(64) };
    const warns: [Lock, Lock, string, RegExp][] = [
      [
        withDecks(main()),
        lidar('b'),
        CODE,
        /^bridge-decks was derived from usgs-lidar-sf \w{12}, the LiDAR lock has \w{12}: run npm run pipeline -- decks to refresh$/
      ],
      [withDecks(main({ usgs: 'b' })), lidar(), CODE, /usgs-3dep-13 \w{12}, the lock has \w{12}/],
      [withDecks(main()), lidar(), 'd'.repeat(64), /decks code c{12}, this tree has d{12}/],
      [withDecks(main(), older), lidar(), CODE, /DECKS config e{12}, this tree has \w{12}/]
    ];
    for (const [lock, lidarLock, code, names] of warns) {
      expect(decksLockProblem(lock)).toBeNull();
      expect(decksStaleWarnings(lock, lidarLock, code)).toEqual([expect.stringMatching(names)]);
    }

    expect(decksLockProblem(main())).toBeNull();
    expect(decksStaleWarnings(main(), lidar('b'), CODE)).toEqual([]);
  });

  it('stops on an entry in another format', () => {
    const odd = { sources: [...main().sources, source(DECKS_ID, '')] };
    expect(decksLockProblem(odd)).toMatch(/not decks\/2: v: run npm run pipeline -- decks$/);
    expect(decksStaleWarnings(odd, lidar(), CODE)).toEqual([]);

    // decks.json had no approachAtEdge then
    const [now] = withDecks({ sources: [] }).sources;
    const before = { ...now, upstreamVersion: now.upstreamVersion.replace(/^decks\/2/, 'decks/1') };
    expect(decksLockProblem({ sources: [...main().sources, before] })).toMatch(
      /not decks\/2: decks\/1 code=.*: run npm run pipeline -- decks$/
    );
  });

  it('never reads ground-surface', () => {
    const inputs = decksInputsOf(main(), lidar(), CODE);
    expect(Object.keys(inputs.sources)).not.toContain('ground-surface');
    const surface = source('ground-surface', 'a');
    expect(decksInputsOf({ sources: [...main().sources, surface] }, lidar(), CODE)).toEqual(inputs);
    expect(DECKS_CODE_PATHS.length).toBeGreaterThan(5);
    expect(DECKS_CODE_PATHS.filter((p) => /ground/.test(p))).toEqual([]);
  });
});

describe('build and the bridge-decks lock entry', () => {
  const mini = () => readLock(join(MINI, 'sources.lock.json'));
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("the mini fixture's is current: locked by the decks code of this tree", async () => {
    expect(decksLockProblem(mini())).toBeNull();
    const code = await decksCodeHash(REPO);
    expect(decksStaleWarnings(mini(), readLidarLock(LIDAR_LOCK.fixture), code)).toEqual([]);
  });

  it('warns on another LiDAR lock', async () => {
    const at = decksInputsOf(mini(), readLidarLock(LIDAR_LOCK.fixture), await decksCodeHash(REPO));
    const others = mini().sources.filter((s) => s.id !== DECKS_ID);
    const lock = withDecks({ sources: others }, at);
    const warnings = async (raster: string) =>
      (await staleWarnings(lock, raster, REPO)).filter((w) => w.startsWith(DECKS_ID));
    expect(await warnings(LIDAR_LOCK.fixture)).toEqual([]);
    expect(await warnings(LIDAR_LOCK.live)).toEqual([expect.stringContaining('usgs-lidar-sf')]);
  });

  it('stops before writing anything when the basemap moved', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sfh-build-decks-'));
    dirs.push(root);
    cpSync(MINI, root, { recursive: true });
    const lockPath = join(root, 'sources.lock.json');
    // no files: the raw check passes and the gate is what stops the build
    const [decks] = withDecks({ sources: [] }).sources;
    const kept = mini().sources.filter((s) => s.id !== DECKS_ID);
    writeLock(lockPath, { sources: [...kept, { ...decks, files: [] }] });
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
    await expect(run).rejects.toThrow(/bridge-decks was derived from .*protomaps-basemap/);
    expect(existsSync(join(root, 'out/fixture-0'))).toBe(false);
  });
});
