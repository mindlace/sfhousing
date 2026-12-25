import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lockSha256, type Lock } from '../lib/lock';
import type { R2Target } from '../lib/r2';
import { contentAddress } from '../steps/manifest';
import { datasetProblems, upload } from '../steps/upload';
import { tempRepo } from './helpers/temp-repo';

function fakeTarget(existing: string[] = [], failKeys: Record<string, number> = {}) {
  const calls: string[] = [];
  const store = new Set(existing);
  /** What staging serves of what was put, by URL. */
  const sizes = new Map<string, number>();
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
    },
    get: async () => false
  };
  const sizeOf = async (url: string) => sizes.get(url) ?? null;
  return { t, calls, store, sizes, sizeOf };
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
/** A build's derived folder with the record check's two files, less `without`. */
function derivedDir(without: string[] = []) {
  const d = mkdtempSync(join(tmpdir(), 'sfh-derived-'));
  for (const f of ['record-targets.json', 'project-histories.json', 'quality-report.md'])
    if (!without.includes(f)) writeFileSync(join(d, f), '{}');
  return d;
}
const LIVE = '2026-10-10-abcdef12';
/** A publishable live dataset, as a live build writes it: its manifest names files by content. */
async function liveDir(
  report: Record<string, unknown> = {},
  manifestExtra: Record<string, unknown> = {},
  extraFiles: Record<string, string> = {}
) {
  const d = outDir(LIVE, report, manifestExtra);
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
  return d;
}
const opts = (target: R2Target, extra = {}) => ({
  outDir: outDir(),
  datasetVersion: 'fixture-7',
  lock,
  rawDir: '/nonexistent',
  target,
  sizeOf: async () => null,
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
    const refuses = async (o: ReturnType<typeof opts>) => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      expect(await upload({ ...o, target: t, log: (s: string) => logs.push(s) })).toBe(1);
      expect(calls).toEqual([]);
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
      expect(await refuses(o)).toContain('is not the lock that built');
    });
  });
  it('uploads a live version built from the current lock', async () => {
    const { t, calls } = fakeTarget();
    const o = opts(t, {
      outDir: await liveDir(),
      datasetVersion: LIVE,
      derivedDir: derivedDir()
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
        derivedDir: derivedDir(),
        ...extra
      });
    const putKeys = (calls: string[]) =>
      calls.filter((c) => c.startsWith('put')).map((c) => c.slice('put '.length));
    const keyFor = async (dir: string, name: string) =>
      (await contentAddress(dir, LIVE))(name).slice(1);

    it('puts the files, the checks, the report, and the manifest last', async () => {
      const rawDir = mkdtempSync(join(tmpdir(), 'sfh-raw-'));
      writeFileSync(join(rawDir, 'aaa'), 'x');
      const archived: Lock = {
        sources: [
          {
            id: 's',
            files: [{ url: 'u', sha256: 'aaa', bytes: 1, archiveKey: 'sources/aaa', name: 'aaa' }],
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
        k.startsWith('data/files/') ? 'file' : k.replace(/checks\/.*/, 'checks');
      expect(keys.map(kind).filter((k, i, all) => k !== all[i - 1])).toEqual([
        'sources/aaa',
        'file',
        `data/${LIVE}/checks`,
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
      expect(await upload(await live(t, { outDir: dir }))).toBe(0);
      expect(putKeys(calls)).toContain(key);

      const refused = async () => {
        const target = fakeTarget();
        const logs: string[] = [];
        const log = (s: string) => logs.push(s);
        expect(await upload(await live(target.t, { outDir: dir, log }))).toBe(1);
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
      const held = sizes.size - 4; // the checks, the report and the manifest are not by content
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
  describe("the record check's files", () => {
    const v = LIVE;
    it('go up beside a live version, public and immutable, before the manifest', async () => {
      const { t, calls } = fakeTarget();
      const sent: unknown[][] = [];
      const put = t.put;
      t.put = async (...args) => {
        sent.push(args);
        await put(...args);
      };
      const from = derivedDir();
      const o = opts(t, { outDir: await liveDir(), datasetVersion: v, derivedDir: from });
      expect(await upload(o)).toBe(0);
      expect(sent.filter(([k]) => String(k).includes('/checks/')).sort()).toEqual(
        ['project-histories.json', 'record-targets.json'].map((f) => [
          `data/${v}/checks/${f}`,
          join(from, f),
          'application/json',
          'public, max-age=31536000, immutable'
        ])
      );
      expect(calls.at(-1)).toBe(`put data/${v}/manifest.json`);
      expect(calls.filter((c) => c.includes('quality-report'))).toEqual([]);
    });
    it('are taken from the repository the upload runs in', async () => {
      const { dir } = tempRepo();
      const { t, store } = fakeTarget();
      const from = join(dir, 'pipeline/.cache/derived', v);
      mkdirSync(from, { recursive: true });
      for (const f of ['record-targets.json', 'project-histories.json'])
        writeFileSync(join(from, f), '{}');
      const o = opts(t, { outDir: await liveDir(), datasetVersion: v, repoRoot: dir });
      expect(await upload(o)).toBe(0);
      expect(store.has(`data/${v}/checks/record-targets.json`)).toBe(true);
    });
    it('refuse a live version, nothing sent, when one is missing', async () => {
      const { t, calls } = fakeTarget();
      const logs: string[] = [];
      const o = opts(t, {
        outDir: await liveDir(),
        datasetVersion: v,
        derivedDir: derivedDir(['project-histories.json']),
        log: (s: string) => logs.push(s)
      });
      expect(await upload(o)).toBe(1);
      expect(calls).toEqual([]);
      expect(logs).toEqual([expect.stringContaining('project-histories.json')]);
    });
    it('are not asked of a fixture version', async () => {
      const { t, calls } = fakeTarget();
      expect(await upload(opts(t, { derivedDir: '/nonexistent' }))).toBe(0);
      expect(calls.filter((c) => c.includes('/checks/'))).toEqual([]);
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
