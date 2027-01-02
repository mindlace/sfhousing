import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroupName } from '../groups/declare';
import { groupListUrl } from '../groups/published';
import { saveGroup, savedGroup, type GroupList } from '../groups/saved';
import { addressFiles, namesUnder } from '../lib/content-address';
import { copyFiles } from '../lib/copy-file';
import { lockSha256, verifyRaw, type Lock } from '../lib/lock';
import type { R2Target } from '../lib/r2';
import { checksKey, checksMadeWith, listHash, passFile, recordPass } from '../steps/checks';
import { contentAddress } from '../steps/manifest';
import { recordTowersPass, towerChecksKey, towersPassFile } from '../steps/tower-checks';
import { datasetProblems, upload } from '../steps/upload';
import { MADE_WITH, newCache, resaved } from './helpers/fake-groups';
import { tempRepo } from './helpers/temp-repo';
import { TOWER_TREE, writeTowerTree } from './helpers/tower-tree';

/** The map's list a read of the kept group gives in place of its own. */
const edits = vi.hoisted(() => ({ list: null as GroupList | null }));
vi.mock('../groups/saved', async (original) => {
  const real = await original<typeof import('../groups/saved')>();
  return {
    ...real,
    savedGroup: async (group: GroupName, key: string) => {
      const kept = await real.savedGroup(group, key);
      return kept && group === 'map' && edits.list ? { ...kept, list: edits.list } : kept;
    }
  };
});

const ownCache = process.env.SFH_CACHE_DIR;
beforeEach(() => {
  newCache();
});
afterEach(() => {
  process.env.SFH_CACHE_DIR = ownCache;
  edits.list = null;
});

function fakeTarget(existing: string[] = [], failKeys: Record<string, number> = {}) {
  const calls: string[] = [];
  const store = new Set(existing);
  /** What staging serves of what was put, by URL. */
  const sizes = new Map<string, number>();
  const bodies = new Map<string, Buffer | string>();
  const t: R2Target = {
    exists: async (k) => {
      calls.push(`exists ${k}`);
      return store.has(k);
    },
    put: async (k, file) => {
      if ((failKeys[k] ?? 0) > 0) {
        failKeys[k]--;
        throw new Error('flaky');
      }
      calls.push(`put ${k}`);
      store.add(k);
      sizes.set(`/${k}`, statSync(file).size);
      bodies.set(`/${k}`, readFileSync(file));
    },
    get: async () => false
  };
  const sizeOf = async (url: string) => sizes.get(url) ?? null;
  const fetchImpl: typeof fetch = async (input) => {
    const body = bodies.get(new URL(String(input)).pathname);
    return body === undefined
      ? new Response('', { status: 404 })
      : new Response(typeof body === 'string' ? body : new Uint8Array(body));
  };
  return { t, calls, store, sizes, sizeOf, bodies, fetchImpl };
}
const STACKS = ['NotoSans-Regular', 'NotoSans-Medium', 'NotoSans-Italic'];
const ok = (id: string) => ({ id, ok: true, detail: '' });
/** A minimal publishable dataset: every file the manifest names, all invariants passing. */
function outDir(
  v = 'fixture-7',
  report: Record<string, unknown> = {},
  manifestExtra: Record<string, unknown> = {}
) {
  const d = mkdtempSync(join(tmpdir(), 'sfh-up-'));
  mkdirSync(join(d, 'parcels'));
  writeFileSync(join(d, 'parcels', '50_25.json'), '{}');
  writeFileSync(join(d, 'neighborhoods.geojson'), '{}');
  writeFileSync(join(d, 'transit.json'), '{}');
  mkdirSync(join(d, 'scenarios', 'fzp'), { recursive: true });
  for (const f of ['parcels.bin', 'projects.json', 'calibration.json', 'policy.bin']) {
    writeFileSync(join(d, 'scenarios', 'fzp', f), 'x');
  }
  writeFileSync(join(d, 'buildings.pmtiles'), 'b');
  writeFileSync(join(d, 'basemap.pmtiles'), 'm');
  for (const s of STACKS) {
    mkdirSync(join(d, 'fonts', s), { recursive: true });
    writeFileSync(join(d, 'fonts', s, '0-255.pbf'), 'g');
  }
  writeFileSync(
    join(d, 'report.json'),
    JSON.stringify({
      invariants: ['V1', 'V11', 'V13'].map(ok),
      tilesSkipped: false,
      lockSha256: lockSha256(lock),
      ...report
    })
  );
  const base = `/data/${v}`;
  writeFileSync(
    join(d, 'manifest.json'),
    JSON.stringify({
      datasetVersion: v,
      builtAt: '2026-10-10T00:00:00.000Z',
      sources: [],
      chunks: [
        { cellId: '50_25', bbox: [0, 0, 1, 1], url: `${base}/parcels/50_25.json`, parcelCount: 1 }
      ],
      buildingsTiles: `${base}/buildings.pmtiles`,
      basemapTiles: `${base}/basemap.pmtiles`,
      glyphs: `${base}/fonts/{fontstack}/{range}.pbf`,
      neighborhoods: `${base}/neighborhoods.geojson`,
      transit: `${base}/transit.json`,
      scenarios: {
        fzp: {
          parcels: `${base}/scenarios/fzp/parcels.bin`,
          projects: `${base}/scenarios/fzp/projects.json`,
          calibration: `${base}/scenarios/fzp/calibration.json`,
          policy: `${base}/scenarios/fzp/policy.bin`
        }
      },
      ...manifestExtra
    })
  );
  return d;
}
const lock: Lock = { sources: [] };
const LIVE = '2026-10-10-abcdef12';
const KEYS = { simulation: '0123456789abcdef', map: 'fedcba9876543210' };
const LIST_URLS = {
  simulation: groupListUrl('simulation', KEYS.simulation),
  map: groupListUrl('map', KEYS.map)
};
const IN_SIMULATION = /^(parcels|scenarios)\/|^(neighborhoods|transit)\./;
const CHECK_TEXTS = { 'project-histories.json': '{"h":1}', 'record-targets.json': '{"r":1}' };

/** Keeps the files of `dir` as the finished groups of its version, and gives both lists. */
async function keepGroups(dir: string): Promise<Record<GroupName, GroupList>> {
  const names = namesUnder(dir).filter((n) => n !== 'manifest.json' && n !== 'report.json');
  const kept = async (group: GroupName): Promise<GroupList> => {
    const made = mkdtempSync(join(tmpdir(), 'sfh-made-'));
    const from = { outDir: join(made, 'files'), workingDir: join(made, 'working') };
    mkdirSync(from.workingDir);
    writeFileSync(join(from.workingDir, 'large.parquet'), 'never published');
    const own = names.filter((n) => IN_SIMULATION.test(n) === (group === 'simulation'));
    copyFiles(dir, from.outDir, own);
    const checks = group === 'simulation' ? Object.entries(CHECK_TEXTS) : [];
    for (const [name, text] of checks) writeFileSync(join(from.workingDir, name), text);
    const base = { counts: {}, warnings: [], sharedWarnings: 0, timings: {} };
    const list: GroupList = {
      schema: 1,
      group,
      key: KEYS[group],
      files: await addressFiles(from.outDir, own),
      checkFiles: await addressFiles(
        from.workingDir,
        checks.map(([name]) => name)
      ),
      part:
        group === 'map'
          ? { ...base, overtureContrib: [], wrote: { meshTiles: false, ground: false } }
          : {
              ...base,
              chunks: [],
              reencodeIdentical: true,
              checks: [],
              wrote: { transit: true, scenarios: true, policy: true, options: false, cars: false }
            },
      packages: MADE_WITH
    };
    return (await saveGroup(list, from)).list;
  };
  return { simulation: await kept('simulation'), map: await kept('map') };
}

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const CHECKS_KEY = checksKey(REPO_ROOT, KEYS.simulation);
const TOWERS_KEY = towerChecksKey(REPO_ROOT);

/**
 * A publishable live dataset, as a live build writes it, its two groups kept in the cache and its
 * checks and the towers' recorded as passed.
 */
async function liveDir(
  report: Record<string, unknown> = {},
  manifestExtra: Record<string, unknown> = {},
  extraFiles: Record<string, string> = {}
) {
  const d = outDir(LIVE, report, { groups: KEYS, ...manifestExtra });
  for (const [name, text] of Object.entries(extraFiles)) writeFileSync(join(d, name), text);
  writeFileSync(join(d, 'fonts', 'OFL.txt'), 'licence');
  const address = await contentAddress(d, LIVE);
  const file = join(d, 'manifest.json');
  const text = readFileSync(file, 'utf8');
  const named = new RegExp(`"/data/${LIVE}/([^"]+)"`, 'g');
  writeFileSync(
    file,
    text.replace(named, (_, name: string) => `"${address(name)}"`)
  );
  const { simulation } = await keepGroups(d);
  recordPass(CHECKS_KEY, {
    files: listHash(simulation),
    packages: checksMadeWith(REPO_ROOT),
    simulation: KEYS.simulation,
    version: LIVE
  });
  recordTowersPass(TOWERS_KEY);
  return d;
}
const opts = (target: R2Target, extra = {}) => ({
  outDir: outDir(),
  datasetVersion: 'fixture-7',
  lock,
  rawDir: '/nonexistent',
  target,
  sizeOf: async () => null,
  fetchImpl: async () => new Response('', { status: 404 }),
  sleep: async () => {},
  log: () => {},
  ...extra
});

describe('upload', () => {
  it('refuses a non-local upload from a dirty code tree, before touching the target', async () => {
    const { dir } = tempRepo();
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    const { t, calls } = fakeTarget();
    const logs: string[] = [];
    const log = (s: string) => logs.push(s);
    expect(await upload(opts(t, { repoRoot: dir, log }))).toBe(1);
    expect(calls).toEqual([]);
    expect(logs.join('\n')).toContain('pipeline/a.ts');
  });
  it('--local is exempt from the dirty-tree guard, and a clean tree uploads', async () => {
    const { dir } = tempRepo();
    writeFileSync(join(dir, 'pipeline/a.ts'), 'export const a = 2;\n');
    expect(await upload(opts(fakeTarget().t, { repoRoot: dir, local: true }))).toBe(0);
    const clean = tempRepo();
    expect(await upload(opts(fakeTarget().t, { repoRoot: clean.dir }))).toBe(0);
  });
  it('refuses a dataset built from a scratch lock, sending nothing', async () => {
    const { t, calls } = fakeTarget();
    const logs: string[] = [];
    const o = opts(t, {
      outDir: outDir('fixture-7', {}, { scratch: true }),
      log: (s: string) => logs.push(s)
    });
    expect(await upload(o)).toBe(1);
    expect(calls).toEqual([]);
    expect(logs).toEqual(['refusing to upload: fixture-7 was built from a scratch lock']);
  });
  it('--local uploads a dataset built from a scratch lock', async () => {
    const { t, store } = fakeTarget();
    const o = opts(t, { outDir: outDir('fixture-7', {}, { scratch: true }), local: true });
    expect(await upload(o)).toBe(0);
    expect(store.has('data/fixture-7/manifest.json')).toBe(true);
  });
  it('V13: aborts before any put when the version is already published', async () => {
    const { t, calls } = fakeTarget(['data/fixture-7/manifest.json']);
    expect(await upload(opts(t))).toBe(1);
    expect(calls).toEqual(['exists data/fixture-7/manifest.json']);
  });
  describe('of a version that is published, when the lock has moved', () => {
    const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
    /** A lock of two files, both in the raw cache. */
    function lockOf(...texts: string[]) {
      const rawDir = mkdtempSync(join(tmpdir(), 'sfh-raw-'));
      const files = texts.map((text) => {
        const sha = sha256(text);
        writeFileSync(join(rawDir, sha), text);
        const archiveKey = `sources/${sha}.json`;
        return { url: 'derived:x', sha256: sha, bytes: text.length, archiveKey, name: text };
      });
      const entry = {
        retrievedAt: '',
        upstreamVersion: '',
        rowCount: 0,
        license: '',
        homepage: ''
      };
      return { rawDir, lock: { sources: [{ id: 's', files, ...entry }] }, files };
    }
    const manifest = `data/${LIVE}/manifest.json`;
    const none = () => join(mkdtempSync(join(tmpdir(), 'sfh-none-')), LIVE);
    const run = async (existing: string[], extra: object) => {
      const { t, calls, store } = fakeTarget([manifest, ...existing]);
      const logs: string[] = [];
      const o = opts(t, { datasetVersion: LIVE, log: (l: string) => logs.push(l), ...extra });
      const code = await upload(o);
      return { code, logs, store, puts: calls.filter((c) => c.startsWith('put')) };
    };

    it.each([
      ['with no build', none],
      // its report names the lock from before
      ['with the build of the old lock', () => outDir(LIVE)]
    ])('archives what the archive lacks, %s', async (_, dir) => {
      const { files, ...l } = lockOf('products', 'inputs');
      const [products, inputs] = files.map((f) => f.archiveKey);
      const { code, logs, puts } = await run([products], { ...l, outDir: dir() });
      expect(puts).toEqual([`put ${inputs}`]);
      expect(logs).toEqual([
        `archive ${inputs}`,
        'archived 1 file(s) of the lock',
        `version ${LIVE} already published`
      ]);
      expect(code).toBe(1);
    });

    it('sends nothing when nothing is missing', async () => {
      const { files, ...l } = lockOf('products', 'inputs');
      const { code, logs, puts } = await run(
        files.map((f) => f.archiveKey),
        { ...l, outDir: none() }
      );
      expect(puts).toEqual([]);
      expect(logs).toEqual(['archived 0 file(s) of the lock', `version ${LIVE} already published`]);
      expect(code).toBe(1);
    });

    it('names a file that is not in the raw cache, or not as locked, and sends none', async () => {
      const { files, ...l } = lockOf('products', 'inputs', 'other');
      writeFileSync(join(l.rawDir, files[1].sha256), 'changed');
      rmSync(join(l.rawDir, files[2].sha256));
      const { code, logs, puts } = await run([], { ...l, outDir: none() });
      expect(puts).toEqual([]);
      expect(logs.join('\n')).toMatch(
        /s: sha256 mismatch for inputs [^]*s: missing raw file other /
      );
      expect(code).toBe(1);
    });

    it('--local archives nothing for it', async () => {
      const { files, ...l } = lockOf('inputs');
      expect(files).toHaveLength(1);
      const { code, puts } = await run([], { ...l, outDir: outDir(LIVE), local: true });
      expect([code, puts]).toEqual([1, []]);
    });

    it('with no build, a version that is not published is refused with nothing sent', async () => {
      const { files, ...l } = lockOf('inputs');
      expect(files).toHaveLength(1);
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const o = { ...l, datasetVersion: LIVE, outDir: none(), log: (s: string) => logs.push(s) };
      expect(await upload(opts(t, o))).toBe(1);
      expect(calls).toEqual([`exists ${manifest}`]);
      expect(logs).toEqual([expect.stringMatching(/^refusing to upload: cannot read .*manifest/)]);
    });
  });
  it('puts the manifest last and retries a flaky object', async () => {
    const { t, calls } = fakeTarget([], { 'data/fixture-7/parcels/50_25.json': 2 });
    expect(await upload(opts(t))).toBe(0);
    const puts = calls.filter((c) => c.startsWith('put'));
    expect(puts[puts.length - 1]).toBe('put data/fixture-7/manifest.json');
    expect(puts).toContain('put data/fixture-7/parcels/50_25.json');
    const rep = puts.indexOf('put data/fixture-7/report.json');
    expect(rep).toBeGreaterThanOrEqual(0);
    expect(rep).toBeLessThan(puts.indexOf('put data/fixture-7/manifest.json'));
  });
  it('never puts the manifest when an artifact keeps failing', async () => {
    const { t, store } = fakeTarget([], { 'data/fixture-7/neighborhoods.geojson': 99 });
    expect(await upload(opts(t))).toBe(1);
    expect(store.has('data/fixture-7/manifest.json')).toBe(false);
  });
  it('refuses a mismatched or invalid version', async () => {
    const { t, calls } = fakeTarget();
    expect(await upload(opts(t, { datasetVersion: 'fixture-8' }))).toBe(1);
    expect(await upload(opts(t, { datasetVersion: 'v1' }))).toBe(1);
    expect(calls).toEqual([]);
  });
  it.each(['my notes.txt', '.DS_Store', 'x/ y.json'])(
    'rejects the invalid key %s with zero puts',
    async (name) => {
      const { t, calls } = fakeTarget();
      const o = opts(t);
      if (name.includes('/')) mkdirSync(join(o.outDir, 'x'));
      writeFileSync(join(o.outDir, name), '');
      expect(await upload(o)).toBe(1);
      expect(calls.filter((c) => c.startsWith('put'))).toEqual([]);
    }
  );
  it('rejects an invalid archive key with zero puts', async () => {
    const { t, calls } = fakeTarget();
    const lk = {
      sources: [
        {
          id: 's',
          files: [{ url: 'u', sha256: 'a', bytes: 1, archiveKey: 'sources/a b', name: 'a' }],
          retrievedAt: '',
          upstreamVersion: '',
          rowCount: 0,
          license: '',
          homepage: ''
        }
      ]
    };
    expect(await upload(opts(t, { lock: lk }))).toBe(1);
    expect(calls.filter((c) => c.startsWith('put'))).toEqual([]);
  });
  it('archives lock files missing from R2 before the artifacts, skipping present ones', async () => {
    const rawDir = mkdtempSync(join(tmpdir(), 'sfh-raw-'));
    writeFileSync(join(rawDir, 'aaa'), 'x');
    writeFileSync(join(rawDir, 'bbb'), 'y');
    const f = (sha: string) => ({
      url: 'u',
      sha256: sha,
      bytes: 1,
      archiveKey: `sources/${sha}.geojson`,
      name: sha
    });
    const lk = {
      sources: [
        {
          id: 's',
          files: [f('aaa'), f('bbb')],
          retrievedAt: '',
          upstreamVersion: '',
          rowCount: 0,
          license: '',
          homepage: ''
        }
      ]
    };
    const { t, calls } = fakeTarget(['sources/bbb.geojson']);
    expect(await upload(opts(t, { lock: lk, rawDir }))).toBe(0);
    const puts = calls.filter((c) => c.startsWith('put'));
    expect(puts[0]).toBe('put sources/aaa.geojson');
    expect(puts).not.toContain('put sources/bbb.geojson');
  });
  it('datasetProblems names a missing gross.bin the manifest lists', () => {
    const d = outDir();
    const raw = JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
    raw.scenarios.fzp.gross = '/data/fixture-7/scenarios/fzp/gross.bin';
    const problems = datasetProblems(d, 'fixture-7', raw, lock);
    expect(problems).toEqual([expect.stringContaining('scenarios/fzp/gross.bin is missing')]);
    writeFileSync(join(d, 'scenarios', 'fzp', 'gross.bin'), 'x');
    expect(datasetProblems(d, 'fixture-7', raw, lock)).toEqual([]);
  });
  describe('refuses an unpublishable dataset with zero puts and no V13 probe', () => {
    const refuses = async (o: ReturnType<typeof opts>, asked: string[] = []) => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      expect(await upload({ ...o, target: t, log: (s: string) => logs.push(s) })).toBe(1);
      expect(calls).toEqual(asked);
      return logs.join('\n');
    };
    it('a failed invariant', async () => {
      const o = opts(fakeTarget().t, {
        outDir: outDir('fixture-7', {
          invariants: [ok('V1'), { id: 'V11', ok: false, detail: 'over budget' }]
        })
      });
      expect(await refuses(o)).toContain('invariant V11 failed');
    });
    it('a missing report.json', async () => {
      const o = opts(fakeTarget().t);
      rmSync(join(o.outDir, 'report.json'));
      expect(await refuses(o)).toContain('report.json');
    });
    it('a --skip-tiles build', async () => {
      const o = opts(fakeTarget().t, { outDir: outDir('fixture-7', { tilesSkipped: true }) });
      expect(await refuses(o)).toContain('--skip-tiles');
    });
    it('a report without tilesSkipped (pre-dates the flag)', async () => {
      const o = opts(fakeTarget().t, { outDir: outDir('fixture-7', { tilesSkipped: undefined }) });
      expect(await refuses(o)).toContain('no tilesSkipped');
    });
    it.each([
      'buildings.pmtiles',
      'basemap.pmtiles',
      'neighborhoods.geojson',
      'transit.json',
      'scenarios/fzp/parcels.bin',
      'scenarios/fzp/projects.json',
      'scenarios/fzp/calibration.json',
      'scenarios/fzp/policy.bin',
      'parcels/50_25.json',
      'fonts/NotoSans-Italic/0-255.pbf'
    ])('a missing referenced file %s', async (rel) => {
      const o = opts(fakeTarget().t);
      rmSync(join(o.outDir, rel));
      expect(await refuses(o)).toContain(`${rel} is missing`);
    });
    // asked only whether it is published: the lock's files are archived then
    it('a live version whose current lock is not the lock that built it', async () => {
      const other: Lock = {
        sources: [
          {
            id: 's',
            files: [],
            retrievedAt: '2026-10-10T00:00:00.000Z',
            upstreamVersion: '',
            rowCount: 0,
            license: '',
            homepage: ''
          }
        ]
      };
      const o = opts(fakeTarget().t, {
        outDir: await liveDir(),
        datasetVersion: LIVE,
        lock: other
      });
      expect(await refuses(o, [`exists data/${LIVE}/manifest.json`])).toContain(
        'is not the lock that built'
      );
    });
  });
  it('uploads a live version built from the current lock', async () => {
    const { t, calls } = fakeTarget();
    const o = opts(t, {
      outDir: await liveDir(),
      datasetVersion: LIVE
    });
    expect(await upload(o)).toBe(0);
    expect(calls[calls.length - 1]).toBe(`put data/${LIVE}/manifest.json`);
  });
  it('a fixture version keeps its readable keys, and asks for no sizes', async () => {
    const { t, calls } = fakeTarget();
    const sizeOf = async () => {
      throw new Error('asked');
    };
    expect(await upload(opts(t, { sizeOf }))).toBe(0);
    const keys = calls.filter((c) => c.startsWith('put')).map((c) => c.slice('put '.length));
    expect(keys).toContain('data/fixture-7/scenarios/fzp/parcels.bin');
    expect(keys.filter((k) => !k.startsWith('data/fixture-7/'))).toEqual([]);
  });

  describe('a live version, its files stored by content', () => {
    const live = async (target: R2Target, extra = {}) =>
      opts(target, {
        outDir: await liveDir(),
        datasetVersion: LIVE,
        ...extra
      });
    const putKeys = (calls: string[]) =>
      calls.filter((c) => c.startsWith('put')).map((c) => c.slice('put '.length));
    const keyFor = async (dir: string, name: string) =>
      (await contentAddress(dir, LIVE))(name).slice(1);

    it('puts each group, the report, and the manifest last', async () => {
      const rawDir = mkdtempSync(join(tmpdir(), 'sfh-raw-'));
      const sha256 = createHash('sha256').update('x').digest('hex');
      writeFileSync(join(rawDir, sha256), 'x');
      const archived: Lock = {
        sources: [
          {
            id: 's',
            files: [{ url: 'u', sha256, bytes: 1, archiveKey: 'sources/aaa', name: 'aaa' }],
            retrievedAt: '',
            upstreamVersion: '',
            rowCount: 0,
            license: '',
            homepage: ''
          }
        ]
      };
      const { t, calls, sizeOf } = fakeTarget();
      const dir = await liveDir({ lockSha256: lockSha256(archived) });
      const o = await live(t, { outDir: dir, sizeOf, lock: archived, rawDir });
      expect(await upload(o)).toBe(0);
      const keys = putKeys(calls);
      const kind = (k: string) =>
        k.startsWith('data/files/')
          ? 'file'
          : k.replace(/\/\w+\.json$/, (at) => (k.startsWith('data/groups/') ? '' : at));
      expect(keys.map(kind).filter((k, i, all) => k !== all[i - 1])).toEqual([
        'sources/aaa',
        'file',
        'data/groups/simulation',
        'file',
        'data/groups/map',
        `data/${LIVE}/report.json`,
        `data/${LIVE}/manifest.json`
      ]);
      // Every file the manifest names, and the fonts' licence, which it does not.
      const m = readFileSync(join(dir, 'manifest.json'), 'utf8');
      for (const [url] of m.matchAll(/\/data\/files\/[0-9a-f]{64}\.\w+/g))
        expect(keys).toContain(url.slice(1));
      expect(keys.filter((k) => /^data\/files\/[0-9a-f]{64}\/OFL\.txt$/.test(k))).toHaveLength(1);
      expect(keys.filter((k) => k.endsWith('/0-255.pbf'))).toHaveLength(STACKS.length);
      expect(new Set(keys).size).toBe(keys.length);
    });

    it('sends decks.bin by its content, and refuses it changed or missing', async () => {
      const decks = { file: `/data/${LIVE}/decks.bin`, bounds: [-122.53, 37.68, -122.33, 37.84] };
      const dir = await liveDir({}, { decks }, { 'decks.bin': 'decks' });
      const key = await keyFor(dir, 'decks.bin');
      expect(key).toMatch(/^data\/files\/[0-9a-f]{64}\.bin$/);
      const { t, calls } = fakeTarget();
      // Not `live`: it makes a dataset of its own and keeps its groups under the same keys.
      const own = { outDir: dir, datasetVersion: LIVE };
      expect(await upload(opts(t, own))).toBe(0);
      expect(putKeys(calls)).toContain(key);

      const refused = async () => {
        const target = fakeTarget();
        const logs: string[] = [];
        const log = (s: string) => logs.push(s);
        expect(await upload(opts(target.t, { ...own, log }))).toBe(1);
        expect(putKeys(target.calls)).toEqual([]);
        return logs;
      };
      writeFileSync(join(dir, 'decks.bin'), 'another');
      expect(await refused()).toEqual([
        expect.stringMatching(/^refusing to upload: decks\.bin .*rebuild/)
      ]);
      rmSync(join(dir, 'decks.bin'));
      expect(await refused()).toEqual([
        `refusing to upload: manifest names /${key} but ${dir}/decks.bin is missing`
      ]);
    });

    it('sends only what staging does not hold, and says so last', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const o = await live(t, { log: (s: string) => logs.push(s) });
      const basemap = await keyFor(o.outDir, 'basemap.pmtiles');
      // Every size is right but the basemap's.
      const { sizes, sizeOf, t: full } = fakeTarget();
      expect(await upload({ ...o, target: full, log: () => {} })).toBe(0);
      const held = sizes.size - 4; // the lists, the report and the manifest are not by content
      sizes.set(`/${basemap}`, 0);
      expect(await upload({ ...o, sizeOf })).toBe(0);
      expect(putKeys(calls).filter((k) => k.startsWith('data/files/'))).toEqual([basemap]);
      expect(logs.at(-1)).toBe(`1 file(s) sent (0.0 MB), ${held - 1} already there`);
    });

    it('sends no file that changed after its address was checked, and names it', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const o = await live(t, { log: (s: string) => logs.push(s) });
      const key = await keyFor(o.outDir, 'basemap.pmtiles');
      // Another byte, the same size: no later upload could tell.
      const sizeOf = async () => {
        writeFileSync(join(o.outDir, 'basemap.pmtiles'), 'M');
        return null;
      };
      expect(await upload({ ...o, sizeOf })).toBe(1);
      expect(putKeys(calls)).not.toContain(key);
      expect(putKeys(calls)).not.toContain(`data/${LIVE}/manifest.json`);
      expect(logs.join('\n')).toMatch(/failed: basemap\.pmtiles: changed .*rebuild/);
    });

    it('sends the checked bytes when a file changes while it is put', async () => {
      const { t } = fakeTarget();
      const o = await live(t);
      const key = await keyFor(o.outDir, 'basemap.pmtiles');
      const sent = new Map<string, Buffer>();
      t.put = async (k, file) => {
        if (k === key) writeFileSync(join(o.outDir, 'basemap.pmtiles'), 'M');
        sent.set(k, readFileSync(file));
      };
      expect(await upload(o)).toBe(0);
      const hash = createHash('sha256').update(sent.get(key)!).digest('hex');
      expect(key).toBe(`data/files/${hash}.pmtiles`);
    });

    it('sends the manifest that was checked, not the one on disk by then', async () => {
      const { t } = fakeTarget();
      const o = await live(t);
      const file = join(o.outDir, 'manifest.json');
      const checked = readFileSync(file, 'utf8');
      const sent = new Map<string, string>();
      t.put = async (k, from) => {
        writeFileSync(file, '{}');
        sent.set(k, readFileSync(from, 'utf8'));
      };
      expect(await upload(o)).toBe(0);
      expect(sent.get(`data/${LIVE}/manifest.json`)).toBe(checked);
    });

    it('puts no manifest when a file keeps failing, and names the file', async () => {
      const failing: Record<string, number> = {};
      const { t, store, sizeOf } = fakeTarget([], failing);
      const logs: string[] = [];
      const o = await live(t, { sizeOf, log: (s: string) => logs.push(s) });
      failing[await keyFor(o.outDir, 'neighborhoods.geojson')] = 99;
      expect(await upload(o)).toBe(1);
      expect([...store].filter((k) => k.startsWith(`data/${LIVE}/`))).toEqual([]);
      expect(logs.join('\n')).toContain('neighborhoods.geojson: flaky');
      expect(logs.join('\n')).toContain('manifest NOT published');
    });

    it('a second run after a failure sends only the rest', async () => {
      const failing: Record<string, number> = {};
      const { t, calls, sizeOf } = fakeTarget([], failing);
      const o = await live(t, { sizeOf });
      const key = await keyFor(o.outDir, 'neighborhoods.geojson');
      failing[key] = 4; // the first run's four tries
      expect(await upload(o)).toBe(1);
      calls.length = 0;
      expect(await upload(o)).toBe(0);
      expect(putKeys(calls).filter((k) => k.startsWith('data/files/'))).toEqual([key]);
      expect(calls.at(-1)).toBe(`put data/${LIVE}/manifest.json`);
    });

    it('sends nothing under data/ when a size cannot be learned', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const sizeOf = async () => {
        throw new Error('503');
      };
      const o = await live(t, { sizeOf, log: (s: string) => logs.push(s) });
      expect(await upload(o)).toBe(1);
      expect(putKeys(calls)).toEqual([]);
      expect(logs.join('\n')).toContain('basemap.pmtiles: 503');
    });

    it('aborts before any put, and before asking for a size, when it is published', async () => {
      const { t, calls } = fakeTarget([`data/${LIVE}/manifest.json`]);
      let asked = 0;
      const sizeOf = async () => {
        asked++;
        return null;
      };
      expect(await upload(await live(t, { sizeOf }))).toBe(1);
      expect(calls).toEqual([`exists data/${LIVE}/manifest.json`]);
      expect(asked).toBe(0);
    });

    it('--local asks nothing and puts everything', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const sizeOf = async () => {
        throw new Error('asked');
      };
      const o = await live(t, { sizeOf, local: true, log: (s: string) => logs.push(s) });
      expect(await upload(o)).toBe(0);
      expect(putKeys(calls)).toContain(await keyFor(o.outDir, 'basemap.pmtiles'));
      expect(logs.at(-1)).toMatch(/^\d+ file\(s\) sent \(0\.0 MB\), 0 already there$/);
    });

    it('refuses a file changed since the manifest was written, with zero puts', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const o = await live(t, { log: (s: string) => logs.push(s) });
      writeFileSync(join(o.outDir, 'basemap.pmtiles'), 'another');
      expect(await upload(o)).toBe(1);
      expect(putKeys(calls)).toEqual([]);
      expect(logs).toEqual([
        expect.stringMatching(/^refusing to upload: basemap\.pmtiles .*rebuild/)
      ]);
    });

    it('refuses a manifest that names a file by a readable path, untouched target', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const o = await live(t, { outDir: outDir(LIVE), log: (s: string) => logs.push(s) });
      expect(await upload(o)).toBe(1);
      expect(calls).toEqual([]);
      expect(logs.join('\n')).toContain(
        `manifest names basemap.pmtiles by /data/${LIVE}/basemap.pmtiles, not by its content`
      );
    });

    it('refuses a --skip-tiles build', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const o = await live(t, {
        outDir: await liveDir({ tilesSkipped: true }),
        log: (s: string) => logs.push(s)
      });
      expect(await upload(o)).toBe(1);
      expect(calls).toEqual([]);
      expect(logs).toEqual([expect.stringContaining('--skip-tiles')]);
    });
  });
  describe('the raw files, before it sends anything', () => {
    const lockOf = (id: string, text: string): Lock => {
      const sha256 = createHash('sha256').update(text).digest('hex');
      const file = { url: 'u', sha256, bytes: text.length, archiveKey: `sources/${sha256}.json` };
      const rest = { retrievedAt: '', upstreamVersion: '', rowCount: 0, license: '', homepage: '' };
      return { sources: [{ id, files: [{ ...file, name: `${id}.json` }], ...rest }] };
    };
    const sources = lockOf('a-source', 'source');
    const lidar = lockOf('a-tile', 'tile');
    const shaOf = (l: Lock) => l.sources[0].files[0].sha256;
    /** A raw folder with both locks' files, checked before. */
    const checkedRaw = async () => {
      const rawDir = mkdtempSync(join(tmpdir(), 'sfh-raw-'));
      writeFileSync(join(rawDir, shaOf(sources)), 'source');
      writeFileSync(join(rawDir, shaOf(lidar)), 'tile');
      for (const l of [sources, lidar]) expect(await verifyRaw(l, rawDir)).toEqual([]);
      return rawDir;
    };
    /** Damages the file of `l` and leaves its size, its time and its mark right. */
    const damage = async (l: Lock, rawDir: string) => {
      const file = join(rawDir, shaOf(l));
      // whole seconds, which every file system gives back as they were set
      const time = new Date(1_700_000_000_000);
      utimesSync(file, time, time);
      expect(await verifyRaw(l, rawDir)).toEqual([]);
      writeFileSync(file, 'x'.repeat(statSync(file).size));
      utimesSync(file, time, time);
      expect(await verifyRaw(l, rawDir)).toEqual([]);
    };
    /** Uploads with both locks; `held` is what the target holds. */
    const run = async (rawDir: string, held: string[] = [], over: object = {}) => {
      const { t, calls } = fakeTarget(held);
      const logs: string[] = [];
      const o = opts(t, {
        outDir: await liveDir({ lockSha256: lockSha256(sources) }),
        datasetVersion: LIVE,
        lock: sources,
        lidarLock: lidar,
        rawDir,
        log: (s: string) => logs.push(s),
        ...over
      });
      const code = await upload(o);
      return { code, logs, puts: calls.filter((c) => c.startsWith('put')) };
    };

    it.each([
      ['a source', sources],
      ['a LiDAR tile', lidar]
    ])('reads every raw file in full before it sends anything: %s', async (_, l) => {
      const rawDir = await checkedRaw();
      await damage(l, rawDir);
      // archived before, so that its bytes would not be sent: the build read them all the same
      const { code, logs, puts } = await run(rawDir, [l.sources[0].files[0].archiveKey]);
      expect(code).toBe(1);
      expect(puts).toEqual([]);
      expect(logs[0]).toMatch(`refusing to upload: ${l.sources[0].id}: sha256 mismatch for `);
      // what to do, in its order
      const said = logs.slice(1).join('\n');
      const todo = ['delete', rawDir, 'fetch --restore', '--lidar', '--force', 'build --fresh'];
      const at = [...todo, 'checks', 'upload <v>', 'docs/dev/pipeline.md'].map((w) =>
        said.indexOf(w)
      );
      expect(at).not.toContain(-1);
      expect(at).toEqual(at.toSorted((x, y) => x - y));
    });
    it('goes on when a file is archived and not on this machine', async () => {
      const rawDir = await checkedRaw();
      for (const l of [sources, lidar]) rmSync(join(rawDir, shaOf(l)));
      const held = [sources, lidar].map((l) => l.sources[0].files[0].archiveKey);
      const { code, puts } = await run(rawDir, held);
      expect(code).toBe(0);
      expect(puts.at(-1)).toBe(`put data/${LIVE}/manifest.json`);
    });
    it('reads in full what it archives for a version that is published', async () => {
      const rawDir = await checkedRaw();
      await damage(sources, rawDir);
      const { code, logs, puts } = await run(rawDir, [`data/${LIVE}/manifest.json`]);
      expect(code).toBe(1);
      expect(puts).toEqual([]);
      expect(logs[0]).toContain('a-source: sha256 mismatch');
      // the archive has no copy to restore it from
      expect(logs.slice(1).join('\n')).toMatch(/delete.*\n?.*--force.*docs\/dev\/pipeline\.md/);
    });
    it('--local and a fixture version read nothing more', async () => {
      const rawDir = await checkedRaw();
      await damage(sources, rawDir);
      expect((await run(rawDir, [], { local: true })).code).toBe(0);
      const fixture = { outDir: outDir(), datasetVersion: 'fixture-7' };
      expect((await run(rawDir, [], fixture)).code).toBe(0);
    });
  });
  describe('the groups', () => {
    const run = async (over: object = {}) => {
      const logs: string[] = [];
      const r2 = fakeTarget();
      const o = opts(r2.t, {
        outDir: await liveDir(),
        datasetVersion: LIVE,
        sizeOf: r2.sizeOf,
        fetchImpl: r2.fetchImpl,
        log: (s: string) => logs.push(s),
        ...over
      });
      return { ...r2, o, logs };
    };
    const puts = (calls: string[]) =>
      calls.filter((c) => c.startsWith('put')).map((c) => c.slice('put '.length));
    const listKey = (group: GroupName) => LIST_URLS[group].slice(1);
    /** The list of `group` as it is kept. */
    const kept = async (group: GroupName) => (await savedGroup(group, KEYS[group]))!;
    /** Changes the kept list of `group`, as another machine's build of the key could be. */
    const publishedAs = async (group: GroupName, edit: (list: GroupList) => void) => {
      const list = structuredClone((await kept(group)).list);
      edit(list);
      return JSON.stringify(list);
    };

    it('an unchanged group sends nothing and asks for no sizes', async () => {
      const { bodies, logs, o, fetchImpl } = await run();
      expect(await upload(o)).toBe(0);
      logs.length = 0;
      const files = [...bodies.keys()].filter((url) => url.startsWith('/data/files/')).length;
      const { t, calls } = fakeTarget();
      const asked: string[] = [];
      const recording: typeof fetch = async (input, init) => {
        asked.push(String(input));
        return fetchImpl(input, init);
      };
      const sizeOf = async () => {
        throw new Error('asked');
      };
      expect(await upload({ ...o, target: t, sizeOf, fetchImpl: recording })).toBe(0);
      expect(puts(calls)).toEqual([`data/${LIVE}/report.json`, `data/${LIVE}/manifest.json`]);
      expect(asked).toHaveLength(2);
      for (const url of asked) expect(url).toMatch(/\/data\/groups\/\w+\/\w+\.json\?check=\d+$/);
      expect(logs.join('\n')).toContain(`map ${KEYS.map}: already published`);
      expect(logs.at(-1)).toBe(`0 file(s) sent (0.0 MB), ${files} already there`);
    });

    it('sends only the group that is not published', async () => {
      const { calls, o, bodies } = await run();
      bodies.set(LIST_URLS.simulation, await publishedAs('simulation', () => {}));
      expect(await upload(o)).toBe(0);
      const { list } = await kept('simulation');
      const keys = puts(calls);
      expect(keys).not.toContain(listKey('simulation'));
      expect(keys).toContain(listKey('map'));
      const own = new Set((await kept('map')).list.files.map((f) => f.url));
      for (const f of [...list.files, ...list.checkFiles])
        if (!own.has(f.url)) expect(keys).not.toContain(f.url.slice(1));
    });

    it('a group list goes up after its files and before the manifest', async () => {
      const { calls, o, bodies, t } = await run();
      const types: unknown[][] = [];
      const put = t.put;
      t.put = async (key, file, ...rest) => {
        if (key.startsWith('data/groups/')) types.push(rest);
        await put(key, file, ...rest);
      };
      expect(await upload(o)).toBe(0);
      const keys = puts(calls);
      const manifest = keys.indexOf(`data/${LIVE}/manifest.json`);
      for (const group of ['simulation', 'map'] as const) {
        const { list } = await kept(group);
        const at = keys.indexOf(listKey(group));
        for (const f of [...list.files, ...list.checkFiles]) {
          expect(keys.indexOf(f.url.slice(1)), f.name).toBeGreaterThanOrEqual(0);
          expect(keys.indexOf(f.url.slice(1)), f.name).toBeLessThan(at);
        }
        expect(at).toBeLessThan(manifest);
        expect(JSON.parse(bodies.get(LIST_URLS[group])!.toString())).toEqual(list);
      }
      expect(types).toEqual(
        Array(2).fill(['application/json', 'public, max-age=31536000, immutable'])
      );
      // What a build keeps beside them stays here.
      expect([...bodies.values()].map(String)).not.toContain('never published');
      expect(keys.filter((k) => k.includes('/checks/'))).toEqual([]);
    });

    it('a list is never put when one of its files keeps failing', async () => {
      const failing: Record<string, number> = {};
      const r2 = fakeTarget([], failing);
      const { o, logs } = await run({ target: r2.t });
      const [check] = (await kept('simulation')).list.checkFiles;
      failing[check.url.slice(1)] = 99;
      expect(await upload(o)).toBe(1);
      const keys = puts(r2.calls);
      expect(keys).not.toContain(listKey('simulation'));
      expect(keys).not.toContain(`data/${LIVE}/manifest.json`);
      // The other group is whole.
      expect(keys).toContain(listKey('map'));
      expect(logs.join('\n')).toContain(`failed: ${check.name}: flaky`);
    });

    it('a published list is never put again', async () => {
      const { calls, o, bodies, t } = await run();
      const published = await publishedAs('map', (list) => void (list.part.timings.tiles = 5));
      // Another machine publishes the key while this one sends its files.
      const put = t.put;
      t.put = async (...a) => {
        bodies.set(LIST_URLS.map, published);
        await put(...a);
      };
      expect(await upload(o)).toBe(0);
      expect(puts(calls)).not.toContain(listKey('map'));
      expect(bodies.get(LIST_URLS.map)).toBe(published);
    });

    it('says in one line what a published list reports otherwise, and goes on', async () => {
      const { o, bodies, logs } = await run();
      const other = await publishedAs('simulation', ({ part }) => {
        if (!('checks' in part)) throw new Error('not the simulation');
        part.counts = { a: 1, b: 2 };
        part.warnings.push('one lot');
        part.checks.push({ id: 'V20', ok: true, detail: 'one project' });
      });
      bodies.set(LIST_URLS.simulation, other);
      bodies.set(LIST_URLS.map, await publishedAs('map', (l) => void (l.part.timings.tiles = 5)));
      expect(await upload(o)).toBe(0);
      const said = logs.filter((line) => line.includes('reports'));
      expect(said).toHaveLength(1);
      expect(said[0]).not.toContain('\n');
      expect(said[0]).toMatch(
        new RegExp(`^simulation ${KEYS.simulation}: .* 4 .*check V20.*count a`)
      );
      expect(said[0]).toMatch(/1 more/);
    });

    it('stops when another list was published under the key meanwhile', async () => {
      const { calls, o, bodies, t, logs } = await run();
      const other = await publishedAs(
        'map',
        ({ files }) => void (files[0].sha256 = 'a'.repeat(64))
      );
      const put = t.put;
      t.put = async (...a) => {
        bodies.set(LIST_URLS.map, other);
        await put(...a);
      };
      expect(await upload(o)).toBe(1);
      expect(puts(calls)).not.toContain(listKey('map'));
      expect(puts(calls)).not.toContain(`data/${LIVE}/manifest.json`);
      expect(logs.join('\n')).toMatch(/basemap\.pmtiles.*\n?.*MAP_REVISION/);
    });

    it.each([
      ['simulation', 'SIMULATION_REVISION', 'checkFiles', 'project-histories.json'],
      ['map', 'MAP_REVISION', 'files', 'basemap.pmtiles']
    ] as const)(
      'refuses a %s whose published list has other files, before any put',
      async (group, revision, field, name) => {
        const { calls, o, bodies, logs } = await run({ rawDir: '/nonexistent' });
        const other = await publishedAs(
          group,
          (list) => void (list[field][0].sha256 = 'a'.repeat(64))
        );
        bodies.set(LIST_URLS[group], other);
        expect(await upload(o)).toBe(1);
        expect(puts(calls)).toEqual([]);
        const said = logs.join('\n');
        expect(said).toContain(`refusing to upload: ${group} ${KEYS[group]} is published`);
        expect(said).toContain(name);
        expect(said).toContain(revision);
        // A plain build would take the kept copy again.
        expect(said).toContain((await kept(group)).dir);
        expect(said).toMatch(/without --force or --fresh/);
      }
    );

    it.each([
      ['an error', () => new Response('no', { status: 503 }), 'answered 503'],
      ['a page', () => new Response('<html>'), 'JSON'],
      ["another group's list", () => new Response('{"schema":1,"group":"simulation"}'), 'map']
    ])('stops, naming the list, when the site answers %s', async (_, answer, why) => {
      const { calls, o, logs } = await run({
        fetchImpl: async (input: RequestInfo | URL) =>
          String(input).includes('/groups/map/') ? answer() : new Response('', { status: 404 })
      });
      expect(await upload(o)).toBe(1);
      expect(puts(calls)).toEqual([]);
      expect(logs.at(-1)).toContain(LIST_URLS.map);
      expect(logs.at(-1)).toContain(why);
    });

    it('upload refuses a live version with no recorded pass, naming the command', async () => {
      const r = await run();
      rmSync(passFile(CHECKS_KEY));
      const said = await refused(r);
      expect(said).toMatch(/^refusing to upload: .*effect audit/);
      expect(said).toContain(`npm run pipeline -- checks ${LIVE}`);
    });
    it('refuses a live version with no recorded pass of the towers, naming the command', async () => {
      const r = await run();
      rmSync(towersPassFile(TOWERS_KEY));
      const said = await refused(r);
      expect(said).toMatch(/^refusing to upload: .*every tower/);
      expect(said).toContain(`npm run pipeline -- checks ${LIVE}`);
    });
    it('a pass of the towers does not stand for that of the three checks', async () => {
      const r = await run();
      rmSync(passFile(CHECKS_KEY));
      recordTowersPass(CHECKS_KEY);
      expect(await refused(r)).toMatch(/no pass of the record check/);
    });
    it('refuses files the recorded pass is not for, naming the command', async () => {
      const r = await run();
      const { dir, list } = await kept('simulation');
      // As `build --force simulation` leaves them: another check file, under the same key.
      const made = mkdtempSync(join(tmpdir(), 'sfh-made-'));
      const from = { outDir: join(dir, 'files'), workingDir: made };
      for (const name of Object.keys(CHECK_TEXTS)) writeFileSync(join(made, name), '{"other":1}');
      const checkFiles = await addressFiles(made, Object.keys(CHECK_TEXTS));
      await saveGroup({ ...list, checkFiles }, from);
      expect(await refused(r)).toContain(`npm run pipeline -- checks ${LIVE}`);
    });
    it('refuses a pass recorded without a hash of its files', async () => {
      const r = await run();
      const { files: _, ...older } = JSON.parse(readFileSync(passFile(CHECKS_KEY), 'utf8'));
      writeFileSync(passFile(CHECKS_KEY), JSON.stringify(older));
      expect(await refused(r)).toContain(`npm run pipeline -- checks ${LIVE}`);
    });
    it('names the versions that are not those the pass was made with', async () => {
      const { o, logs } = await run();
      const pass = JSON.parse(readFileSync(passFile(CHECKS_KEY), 'utf8'));
      pass.packages.zod = '1.0.0';
      writeFileSync(passFile(CHECKS_KEY), JSON.stringify(pass));
      expect(await upload(o)).toBe(0);
      expect(logs.join('\n')).toMatch(/zod 1\.0\.0 \(here /);
    });
    it('refuses while a file of the checks has an uncommitted change', async () => {
      const { dir, git } = tempRepo();
      mkdirSync(join(dir, 'scripts'));
      for (const name of ['record-check', 'effect-audit', 'reach-check'])
        writeFileSync(join(dir, `scripts/${name}.ts`), "import './accepted';\n");
      writeFileSync(join(dir, 'scripts/accepted.ts'), 'export {};\n');
      writeTowerTree(dir);
      git('add', '.');
      git('commit', '-q', '-m', 'checks');
      writeFileSync(join(dir, 'scripts/accepted.ts'), 'export const more = 1;\n');
      const r = await run({ repoRoot: dir });
      expect(await refused(r)).toMatch(/uncommitted[^]*scripts\/accepted\.ts/);
      git('commit', '-q', '-a', '-m', 'accepted');
      r.logs.length = 0;
      expect(await refused(r)).toContain(`npm run pipeline -- checks ${LIVE}`);
    });
    it('refuses while a file of the towers has an uncommitted change, or is gone', async () => {
      const { dir, git } = tempRepo();
      mkdirSync(join(dir, 'scripts'));
      for (const name of ['record-check', 'effect-audit', 'reach-check'])
        writeFileSync(join(dir, `scripts/${name}.ts`), 'export {};\n');
      writeTowerTree(dir);
      git('add', '.');
      git('commit', '-q', '-m', 'towers');
      const r = await run({ repoRoot: dir });
      const shape = join(dir, TOWER_TREE.shape);
      for (const edit of [() => writeFileSync(shape, '{"other":1}'), () => rmSync(shape)]) {
        edit();
        r.logs.length = 0;
        expect(await refused(r)).toMatch(/uncommitted[^]*pipeline\/towers\/0001001_a\.json/);
      }
    });
    it('--local and a fixture version need no pass', async () => {
      const { o } = await run({ local: true });
      rmSync(passFile(CHECKS_KEY));
      rmSync(towersPassFile(TOWERS_KEY));
      expect(await upload(o)).toBe(0);
      expect(await upload(opts(fakeTarget().t))).toBe(0);
    });

    it('--local asks for no list and puts both', async () => {
      const fetchImpl = async () => {
        throw new Error('asked');
      };
      const { calls, o } = await run({ local: true, fetchImpl });
      expect(await upload(o)).toBe(0);
      expect(puts(calls)).toEqual(expect.arrayContaining([listKey('simulation'), listKey('map')]));
    });

    /** Uploads, expecting a refusal before the target is asked anything. */
    const refused = async (r: Awaited<ReturnType<typeof run>>): Promise<string> => {
      expect(await upload(r.o)).toBe(1);
      expect(r.calls).toEqual([]);
      return r.logs.join('\n');
    };
    it('refuses, sending nothing, when a group is not saved', async () => {
      const r = await run();
      rmSync((await kept('map')).dir, { recursive: true });
      expect(await refused(r)).toContain(`refusing to upload: map ${KEYS.map} is not saved`);
    });
    it('refuses, sending nothing, when a saved group is damaged', async () => {
      const r = await run();
      writeFileSync(join((await kept('simulation')).dir, 'working/record-targets.json'), 'x');
      expect(await refused(r)).toMatch(/simulation.* is damaged: record-targets\.json/);
    });
    it('refuses a live manifest that names no groups', async () => {
      const r = await run();
      const file = join(r.o.outDir, 'manifest.json');
      const { groups: _, ...older } = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify(older));
      expect(await refused(r)).toMatch(/names no groups.*rebuild/);
    });
    it.each([
      ['misses a file the manifest names', (l: GroupList) => void l.files.splice(0, 1)],
      [
        'has a file the manifest does not name',
        (l: GroupList) => void l.files.push({ ...l.files[0], name: 'more.pmtiles' })
      ],
      [
        'has another address',
        (l: GroupList) =>
          void Object.assign(l.files[0], { url: `/data/files/${'a'.repeat(64)}.pmtiles` })
      ]
    ])('refuses a manifest beside a list that %s', async (_, edit) => {
      const r = await run();
      const { list } = await kept('map');
      if (list.files[0].name !== 'basemap.pmtiles') throw new Error('another first file');
      const edited = structuredClone(list);
      edit(edited);
      edits.list = edited;
      expect(await refused(r)).toMatch(/refusing to upload: (basemap|more)\.pmtiles/);
    });
    it('refuses a file of the built folder that is in neither group', async () => {
      const r = await run();
      writeFileSync(join(r.o.outDir, 'extra.json'), '{}');
      expect(await refused(r)).toContain('extra.json is in neither group');
    });
    it("refuses a list with a path of this machine's", async () => {
      const r = await run();
      const { dir } = await kept('map');
      resaved(dir, ({ part }) => part.warnings.push(`cannot read ${homedir()}/raw/a.zip`));
      expect(await refused(r)).toMatch(/map .*holds .*path of this machine/);
    });
    it('refuses a list with a path of the cache, which may be outside those folders', async () => {
      const r = await run();
      const { dir } = await kept('map');
      const cache = process.env.SFH_CACHE_DIR!;
      resaved(dir, ({ part }) => part.warnings.push(`cannot read ${cache}/raw/a.zip`));
      // The cache of a test is in the temp folder, so that folder is another meanwhile.
      vi.stubEnv('TMPDIR', join(cache, 'temp'));
      try {
        expect(await refused(r)).toContain(`holds ${cache}, a path of this machine`);
      } finally {
        vi.unstubAllEnvs();
      }
    });
    it('are not asked of a fixture version', async () => {
      const { t, calls } = fakeTarget();
      expect(await upload(opts(t))).toBe(0);
      expect(calls.filter((c) => c.includes('/groups/'))).toEqual([]);
    });
  });
  it('skips the lock check for fixture versions', async () => {
    const { t } = fakeTarget();
    const o = opts(t, { outDir: outDir('fixture-7', { lockSha256: 'f'.repeat(64) }) });
    expect(await upload(o)).toBe(0);
  });

  describe('the LiDAR lock', () => {
    const tile = (sha: string, n: number) => ({
      url: 'u',
      sha256: sha,
      bytes: 1,
      archiveKey: `sources/${sha}.sfhl`,
      name: `usgs-lidar-sf/${n}_0.sfhl`
    });
    const lidarLock = (shas: string[]): Lock => ({
      sources: [
        {
          id: 'usgs-lidar-sf',
          files: shas.map((s, i) => tile(s, i)),
          retrievedAt: '',
          upstreamVersion: 'v',
          rowCount: shas.length,
          license: '',
          homepage: ''
        }
      ]
    });
    const marker = (l: Lock) => `sources/lidar-lock-${lockSha256(l)}.json`;
    const rawWith = (...shas: string[]) => {
      const d = mkdtempSync(join(tmpdir(), 'sfh-raw-'));
      for (const s of shas) writeFileSync(join(d, s), s);
      return d;
    };
    const puts = (calls: string[]) => calls.filter((c) => c.startsWith('put'));

    it('upload archives the LiDAR lock tiles and writes one marker last, with no tile probes', async () => {
      const l = lidarLock(['t0', 't1']);
      const { t, calls } = fakeTarget();
      const o = opts(t, { lidarLock: l, rawDir: rawWith('t0', 't1') });
      expect(await upload(o)).toBe(0);
      expect(puts(calls)).toContain('put sources/t0.sfhl');
      expect(puts(calls)).toContain('put sources/t1.sfhl');
      expect(calls.filter((c) => c.startsWith('exists sources/t'))).toEqual([]);
      const at = (k: string) => calls.indexOf(`put ${k}`);
      expect(at(marker(l))).toBeGreaterThan(at('sources/t1.sfhl'));
      expect(at(marker(l))).toBeGreaterThan(at('sources/t0.sfhl'));
      expect(puts(calls).filter((c) => c.includes('lidar-lock-'))).toHaveLength(1);
    });
    it('skips every tile when the marker exists', async () => {
      const l = lidarLock(['t0', 't1']);
      const { t, calls } = fakeTarget([marker(l)]);
      expect(await upload(opts(t, { lidarLock: l, rawDir: '/nonexistent' }))).toBe(0);
      expect(puts(calls).filter((c) => c.includes('.sfhl') || c.includes('lidar-lock-'))).toEqual(
        []
      );
    });
    it('a partial upload writes no marker', async () => {
      const l = lidarLock(['t0', 't1']);
      const { t, calls } = fakeTarget([], { 'sources/t1.sfhl': 99 });
      expect(await upload(opts(t, { lidarLock: l, rawDir: rawWith('t0', 't1') }))).toBe(1);
      expect(puts(calls).filter((c) => c.includes('lidar-lock-'))).toEqual([]);
      expect(puts(calls).filter((c) => c.includes('manifest'))).toEqual([]);
    });
    it('upload refuses a tile in neither place', async () => {
      const l = lidarLock(['t0', 't1']);
      const { t, calls } = fakeTarget();
      const msgs: string[] = [];
      const o = opts(t, { lidarLock: l, rawDir: rawWith('t0'), log: (s: string) => msgs.push(s) });
      expect(await upload(o)).toBe(1);
      expect(puts(calls)).toEqual([]);
      expect(msgs.join('\n')).toContain(
        'usgs-lidar-sf: usgs-lidar-sf/1_0.sfhl is neither archived nor in the raw cache'
      );
    });
    it.each([
      ['with every tile in the raw cache', ['t0', 't1']],
      ['with a tile in neither place', ['t0']]
    ])('of a published version is left alone though its marker is missing, %s', async (_, raw) => {
      const l = lidarLock(['t0', 't1']);
      const { t, calls } = fakeTarget([`data/${LIVE}/manifest.json`]);
      const logs: string[] = [];
      const o = opts(t, {
        datasetVersion: LIVE,
        outDir: join(rawWith(), LIVE),
        lidarLock: l,
        rawDir: rawWith(...raw),
        log: (s: string) => logs.push(s)
      });
      expect(await upload(o)).toBe(1);
      expect(puts(calls)).toEqual([]);
      expect(calls.filter((c) => c.includes('.sfhl') || c.includes('lidar-lock-'))).toEqual([]);
      expect(logs).toEqual(['archived 0 file(s) of the lock', `version ${LIVE} already published`]);
    });
    it('archives a raster lock with two entries under one marker', async () => {
      const l = lidarLock(['t0']);
      l.sources.push({
        ...l.sources[0],
        id: 'sf-irg-2023',
        files: [
          {
            url: 'u',
            sha256: 'i0',
            bytes: 1,
            archiveKey: 'sources/i0.sfir',
            name: 'sf-irg-2023/0_0.sfir'
          }
        ]
      });
      const { t, calls } = fakeTarget();
      expect(await upload(opts(t, { lidarLock: l, rawDir: rawWith('t0', 'i0') }))).toBe(0);
      expect(puts(calls)).toContain('put sources/t0.sfhl');
      expect(puts(calls)).toContain('put sources/i0.sfir');
      expect(puts(calls).filter((c) => c.includes('lidar-lock-'))).toHaveLength(1);
    });
    it('a tile missing locally but already archived is not re-uploaded', async () => {
      const l = lidarLock(['t0', 't1']);
      const { t, calls } = fakeTarget(['sources/t1.sfhl']);
      expect(await upload(opts(t, { lidarLock: l, rawDir: rawWith('t0') }))).toBe(0);
      expect(puts(calls)).toContain('put sources/t0.sfhl');
      expect(puts(calls)).not.toContain('put sources/t1.sfhl');
    });
  });
});
