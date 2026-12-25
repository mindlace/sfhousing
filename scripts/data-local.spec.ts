import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ManifestSchema, manifestFiles } from '../src/lib/data/manifest';
import { FONT_STACKS } from '../pipeline/config';
import { addressFiles, fontNames } from '../pipeline/lib/content-address';
import { toContentForm } from './content-form';
import { collectDataPaths, copyDataset, isOptionalPath, parseDataLocalArgs } from './data-local';

const fixture = JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8'));
const chunk = (cellId: string) => ({
  cellId,
  bbox: [0, 0, 1, 1] as [number, number, number, number],
  url: `/data/fixture-0/parcels/${cellId}.json`,
  parcelCount: 1
});
const manifest = ManifestSchema.parse({
  ...fixture,
  chunks: [chunk('0_0'), chunk('0_1')],
  sprite: '/data/fixture-0/sprite/basemap',
  scenarios: {
    fzp: {
      parcels: '/data/fixture-0/scenarios/fzp/parcels.bin',
      projects: '/data/fixture-0/scenarios/fzp/projects.json',
      calibration: '/data/fixture-0/scenarios/fzp/calibration.json',
      policy: '/data/fixture-0/scenarios/fzp/policy.bin',
      gross: '/data/fixture-0/scenarios/fzp/gross.bin'
    },
    lesscars: {
      plan: '/data/fixture-0/scenarios/lesscars/plan.json',
      sites: '/data/fixture-0/scenarios/lesscars/sites.json',
      summary: '/data/fixture-0/scenarios/lesscars/summary.json',
      timeline: '/data/fixture-0/scenarios/lesscars/timeline.bin'
    }
  }
});
const glyphPaths = Object.values(FONT_STACKS).flatMap((s) =>
  Array.from({ length: 256 }, (_, i) => `fonts/${s}/${i * 256}-${i * 256 + 255}.pbf`)
);

describe('collectDataPaths', () => {
  it('returns sorted, de-duplicated relative paths including sprite variants', () => {
    expect(collectDataPaths(manifest, 'fixture-0')).toEqual(
      [
        'basemap.pmtiles',
        'buildings.pmtiles',
        'decks.bin',
        'fonts/OFL.txt',
        'ground.bin',
        'manifest.json',
        'mesh-tiles.pmtiles',
        'neighborhoods.geojson',
        'parcels/0_0.json',
        'parcels/0_1.json',
        'scenarios/fzp/calibration.json',
        'scenarios/fzp/gross.bin',
        'scenarios/fzp/parcels.bin',
        'scenarios/fzp/policy.bin',
        'scenarios/fzp/projects.json',
        'sprite/basemap.json',
        'sprite/basemap.png',
        'sprite/basemap@2x.json',
        'sprite/basemap@2x.png',
        'terrain.pmtiles',
        'transit.json',
        ...glyphPaths
      ].sort()
    );
  });

  it('lists transit.json only when the manifest has a transit url', () => {
    expect(collectDataPaths(manifest, 'fixture-0')).toContain('transit.json');
    const withoutTransit = { ...manifest };
    delete withoutTransit.transit;
    expect(collectDataPaths(withoutTransit, 'fixture-0')).not.toContain('transit.json');
  });

  it('copies mesh-tiles.pmtiles, required, only when the manifest names it', () => {
    expect(collectDataPaths(manifest, 'fixture-0')).toContain('mesh-tiles.pmtiles');
    expect(isOptionalPath(manifest, 'fixture-0', 'mesh-tiles.pmtiles')).toBe(false);
    const withoutMesh = { ...manifest };
    delete withoutMesh.meshTiles;
    expect(collectDataPaths(withoutMesh, 'fixture-0')).not.toContain('mesh-tiles.pmtiles');
  });

  it('copies ground.bin and terrain.pmtiles, required, only when the manifest names them', () => {
    for (const [key, path] of [
      ['ground', 'ground.bin'],
      ['terrain', 'terrain.pmtiles']
    ] as const) {
      expect(collectDataPaths(manifest, 'fixture-0')).toContain(path);
      expect(isOptionalPath(manifest, 'fixture-0', path)).toBe(false);
      const without = { ...manifest };
      delete without[key];
      expect(collectDataPaths(without, 'fixture-0')).not.toContain(path);
    }
  });

  it('de-duplicates repeated chunk urls', () => {
    const dup = { ...manifest, chunks: [chunk('0_0'), chunk('0_0')] };
    expect(collectDataPaths(dup, 'fixture-0').filter((p) => p === 'parcels/0_0.json')).toHaveLength(
      1
    );
  });

  it('lists every glyph range of every font stack, the licence and no source urls', () => {
    const all = collectDataPaths(manifest, 'fixture-0');
    const fonts = all.filter((p) => p.startsWith('fonts/'));
    expect(fonts).toHaveLength(768 + 1);
    expect(all.some((p) => p.includes('{') || p.includes('http'))).toBe(false);
  });

  it('throws for a url outside the version', () => {
    const bad = { ...manifest, neighborhoods: '/data/fixture-1/neighborhoods.geojson' };
    expect(() => collectDataPaths(bad, 'fixture-0')).toThrow(/outside version/);
  });

  it('throws for a traversal url that stays under the version prefix', () => {
    const bad = { ...manifest, chunks: [chunk('0_0')] };
    bad.chunks[0].url = '/data/fixture-0/../../etc/x';
    expect(() => collectDataPaths(bad, 'fixture-0')).toThrow();
  });
});

describe('isOptionalPath', () => {
  it('isOptionalPath tolerates sprite variants, glyph ranges and their licence only', () => {
    const m = { ...manifest, sprite: '/data/fixture-0/assets/atlas' };
    expect(isOptionalPath(m, 'fixture-0', 'assets/atlas@2x.png')).toBe(true);
    expect(isOptionalPath(m, 'fixture-0', 'assets/atlas.json')).toBe(true);
    expect(isOptionalPath(m, 'fixture-0', 'parcels/0_0.json')).toBe(false);
    expect(isOptionalPath(m, 'fixture-0', 'scenarios/fzp/gross.bin')).toBe(false);
    expect(isOptionalPath(m, 'fixture-0', 'fonts/NotoSans-Regular/0-255.pbf')).toBe(true);
    expect(isOptionalPath(m, 'fixture-0', 'fonts/NotoSans-Italic/65280-65535.pbf')).toBe(true);
    expect(isOptionalPath(m, 'fixture-0', 'fonts/OFL.txt')).toBe(true);
    expect(isOptionalPath(m, 'fixture-0', 'neighborhoods.geojson')).toBe(false);
  });
});

describe('copyDataset', () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const FIXTURE = 'e2e/fixtures/data/fixture-0';
  const source = { version: 'fixture-1', origin: 'https://o.test/' };

  /** Serves the bodies at their keys, each request counted. */
  function serving(bodies: ReadonlyMap<string, Uint8Array>) {
    const asked: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const key = new URL(String(input)).pathname.slice(1);
      asked.push(key);
      const body = bodies.get(key);
      return body ? new Response(new Uint8Array(body)) : new Response(null, { status: 404 });
    }) as typeof fetch;
    return { asked, fetchImpl };
  }
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-data-local-'));
    temps.push(dir);
    return dir;
  };

  it('copies files by content to the keys the manifest names', async () => {
    const { files } = await toContentForm(FIXTURE, 'fixture-1');
    const bodies = new Map(files.map((f) => [f.key, f.body]));
    const put = new Map<string, Buffer>();
    const r = await copyDataset({ ...source, out: null }, serving(bodies).fetchImpl, (key, file) =>
      put.set(key, readFileSync(file))
    );
    expect([...put.keys()].sort()).toEqual(files.map((f) => f.key).sort());
    for (const f of files) expect(put.get(f.key)!.equals(Buffer.from(f.body)), f.key).toBe(true);
    expect([...put.keys()].at(-1)).toBe('data/fixture-1/manifest.json');
    expect(r).toEqual({ loaded: files.length, skippedGlyphs: 768 - 3 });
  });

  /** The fixture by content as a version made of two groups, with the objects that are published. */
  async function withGroups() {
    const { manifest: m, files } = await toContentForm(FIXTURE, 'fixture-1');
    const keys = { simulation: '0123456789abcdef', map: 'fedcba9876543210' };
    const checks = { 'project-histories.json': '{"h":1}', 'record-targets.json': '{"r":1}' };
    const dir = tempDir();
    for (const [name, text] of Object.entries(checks)) writeFileSync(join(dir, name), text);
    const checkFiles = await addressFiles(dir, Object.keys(checks));
    const named = await addressFiles(FIXTURE, ['neighborhoods.geojson']);
    const part = { counts: {}, warnings: [], sharedWarnings: 0, timings: {}, wrote: {} };
    const list = (group: 'simulation' | 'map', own: object, kept: typeof checkFiles) => ({
      schema: 1,
      group,
      key: keys[group],
      files: named,
      checkFiles: kept,
      part: { ...part, ...own },
      packages: { node: '24.0.0', platform: 'darwin-arm64' }
    });
    const lists = {
      simulation: list(
        'simulation',
        { chunks: [], reencodeIdentical: true, checks: [] },
        checkFiles
      ),
      map: list('map', { overtureContrib: [] }, [])
    };
    const text = (json: unknown) => new TextEncoder().encode(JSON.stringify(json));
    const listKeys = [
      `data/groups/simulation/${keys.simulation}.json`,
      `data/groups/map/${keys.map}.json`
    ];
    const bodies = new Map(files.map((f) => [f.key, f.body]));
    bodies.set('data/fixture-1/manifest.json', text({ ...m, groups: keys }));
    bodies.set(listKeys[0], text(lists.simulation));
    bodies.set(listKeys[1], text(lists.map));
    for (const f of checkFiles) bodies.set(f.url.slice(1), readFileSync(join(dir, f.name)));
    return { bodies, listKeys, checkKeys: checkFiles.map((f) => f.url.slice(1)) };
  }

  it("copies the groups' lists and the record check's files, the manifest still last", async () => {
    const { bodies, listKeys, checkKeys } = await withGroups();
    const put = new Map<string, Buffer>();
    await copyDataset({ ...source, out: null }, serving(bodies).fetchImpl, (key, file) =>
      put.set(key, readFileSync(file))
    );
    for (const key of [...listKeys, ...checkKeys])
      expect(put.get(key)?.equals(Buffer.from(bodies.get(key)!)), key).toBe(true);
    const order = [...put.keys()];
    // A list says that all its files are there.
    for (const key of checkKeys)
      expect(order.indexOf(key)).toBeLessThan(order.indexOf(listKeys[0]));
    expect(order.at(-1)).toBe('data/fixture-1/manifest.json');
  });

  it('puts no manifest when a list is not there', async () => {
    const { bodies, listKeys } = await withGroups();
    bodies.delete(listKeys[1]);
    const puts: string[] = [];
    await expect(
      copyDataset({ ...source, out: null }, serving(bodies).fetchImpl, (key) => puts.push(key))
    ).rejects.toThrow(`/${listKeys[1]} is not published`);
    expect(puts).not.toContain('data/fixture-1/manifest.json');
  });

  it("asks for no list with --out: a folder holds the dataset's own files", async () => {
    const { bodies, checkKeys } = await withGroups();
    const { asked, fetchImpl } = serving(bodies);
    const out = tempDir();
    await copyDataset({ ...source, out }, fetchImpl);
    expect(asked.filter((k) => k.includes('/groups/') || checkKeys.includes(k))).toEqual([]);
    expect(existsSync(join(out, 'manifest.json'))).toBe(true);
    expect(existsSync(join(out, 'record-targets.json'))).toBe(false);
  });

  it('writes readable names with --out, both for two files with the same bytes', async () => {
    const form = await toContentForm(FIXTURE, 'fixture-1');
    const [first, second] = form.manifest.chunks;
    const twin = {
      ...form.manifest,
      chunks: [first, { ...second, url: first.url }]
    };
    const bodies = new Map(form.files.map((f) => [f.key, f.body]));
    bodies.set('data/fixture-1/manifest.json', new TextEncoder().encode(JSON.stringify(twin)));
    const { asked, fetchImpl } = serving(bodies);
    const out = tempDir();
    const puts: string[] = [];
    await copyDataset({ ...source, out }, fetchImpl, (key) => puts.push(key));
    expect(puts).toEqual([]);
    for (const { name, key } of manifestFiles(twin))
      if (key !== 'glyphs') expect(existsSync(join(out, name)), name).toBe(true);
    expect(existsSync(join(out, 'fonts/NotoSans-Regular/0-255.pbf'))).toBe(true);
    expect(
      readFileSync(join(out, 'parcels/51_25.json')).equals(
        readFileSync(join(out, 'parcels/50_25.json'))
      )
    ).toBe(true);
    expect(asked.filter((k) => k === first.url.slice(1))).toHaveLength(1);
  });

  it('copies a dataset with readable paths to those paths', async () => {
    const names = collectDataPaths(ManifestSchema.parse(fixture), 'fixture-0');
    const bodies = new Map<string, Uint8Array>();
    for (const name of names)
      if (existsSync(join(FIXTURE, name)))
        bodies.set(`data/fixture-0/${name}`, readFileSync(join(FIXTURE, name)));
    const puts: string[] = [];
    await copyDataset(
      { version: 'fixture-0', origin: 'https://o.test', out: null },
      serving(bodies).fetchImpl,
      (key) => puts.push(key)
    );
    expect(puts.sort()).toEqual([...bodies.keys()].sort());
  });

  it('copies a dataset whose source has no licence beside the fonts', async () => {
    const { files } = await toContentForm(FIXTURE, 'fixture-1');
    const without = files.filter((f) => !f.key.endsWith('/OFL.txt'));
    const bodies = new Map(without.map((f) => [f.key, f.body]));
    const r = await copyDataset({ ...source, out: tempDir() }, serving(bodies).fetchImpl);
    expect(r).toEqual({ loaded: without.length, skippedGlyphs: 768 - 3 });
  });

  it('gives a downloaded folder the same font folder hash as its source', async () => {
    const { files } = await toContentForm(FIXTURE, 'fixture-1');
    const content = new Map(files.map((f) => [f.key, f.body]));
    const readable = new Map(
      collectDataPaths(ManifestSchema.parse(fixture), 'fixture-0')
        .filter((name) => existsSync(join(FIXTURE, name)))
        .map((name) => [`data/fixture-0/${name}`, readFileSync(join(FIXTURE, name))])
    );
    const want = await addressFiles(FIXTURE, fontNames(FIXTURE));
    for (const [version, bodies] of [
      ['fixture-0', readable],
      ['fixture-1', content]
    ] as const) {
      const out = tempDir();
      await copyDataset({ ...source, version, out }, serving(bodies).fetchImpl);
      expect(await addressFiles(out, fontNames(out)), version).toEqual(want);
    }
  });

  it('refuses a manifest of another version', async () => {
    const { files } = await toContentForm(FIXTURE, 'fixture-1');
    const bodies = new Map([['data/fixture-2/manifest.json', files.at(-1)!.body]]);
    const { asked, fetchImpl } = serving(bodies);
    const puts: string[] = [];
    await expect(
      copyDataset({ ...source, version: 'fixture-2', out: null }, fetchImpl, (key) =>
        puts.push(key)
      )
    ).rejects.toThrow('the manifest of fixture-2 names fixture-1');
    expect(puts).toEqual([]);
    expect(asked).toEqual(['data/fixture-2/manifest.json']);
  });

  it('fails when a file that is not optional is missing', async () => {
    const { manifest: m, files } = await toContentForm(FIXTURE, 'fixture-1');
    const bodies = new Map(files.map((f) => [f.key, f.body]));
    bodies.delete(m.neighborhoods.slice(1));
    const puts: string[] = [];
    await expect(
      copyDataset({ ...source, out: null }, serving(bodies).fetchImpl, (key) => puts.push(key))
    ).rejects.toThrow('fetch neighborhoods.geojson failed: 404');
    expect(puts).not.toContain('data/fixture-1/manifest.json');
  });
});

describe('parseDataLocalArgs', () => {
  it('the version alone takes the default origin and no out', () => {
    expect(parseDataLocalArgs(['2026-11-25-76c90397'])).toEqual({
      version: '2026-11-25-76c90397',
      origin: 'https://sfhousing.mindlace.net',
      out: null
    });
  });

  it('--out and --from in either order', () => {
    const want = { version: 'fixture-0', origin: 'https://o', out: 'd' };
    expect(parseDataLocalArgs(['fixture-0', '--out', 'd', '--from', 'https://o'])).toEqual(want);
    expect(parseDataLocalArgs(['--from', 'https://o', '--out', 'd', 'fixture-0'])).toEqual(want);
  });

  it('refusals', () => {
    for (const argv of [
      ['fixture-0', '--out'],
      ['fixture-0', '--out', '--from', 'https://o'],
      ['fixture-0', '--from'],
      ['fixture-0', '--bogus'],
      ['fixture-0', 'fixture-1'],
      ['not a version'],
      []
    ]) {
      expect(parseDataLocalArgs(argv), argv.join(' ')).toHaveProperty('error');
    }
  });
});
