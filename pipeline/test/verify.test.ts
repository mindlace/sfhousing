import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestFiles, parseManifest } from '../../src/lib/data/manifest';
import { FONT_STACKS } from '../config';
import { contentAddress } from '../steps/manifest';
import { verify } from '../steps/verify';

const golden = readFileSync(
  join(import.meta.dirname, 'fixtures/mini/golden/manifest.json'),
  'utf8'
);
const m = JSON.parse(golden) as { datasetVersion: string; chunks: { url: string }[] };
const V = m.datasetVersion;

function fakeFetch(
  over: (url: string, init: RequestInit) => Response | undefined = () => undefined,
  manifestBody: string = golden
) {
  const seen: string[] = [];
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const path = new URL(url).pathname;
    seen.push(`${init.method ?? 'GET'} ${path}`);
    const o = over(path, init);
    if (o) return o;
    if (path === `/data/${V}/manifest.json`) return new Response(manifestBody, { status: 200 });
    const range = new Headers(init.headers).get('range');
    if (init.method !== 'HEAD' && path.endsWith('.pmtiles') && range) {
      return new Response('x', { status: 206 });
    }
    return new Response('x', { status: 200 });
  }) as typeof fetch;
  return { f, seen };
}

describe('verify', () => {
  it('is ok when everything answers as expected', async () => {
    const { f, seen } = fakeFetch();
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen).toContain(`HEAD /data/${V}/fonts/NotoSans-Medium/0-255.pbf`);
    expect(seen).toContain(`GET /data/${V}/buildings.pmtiles`);
    expect(seen).toContain(`HEAD /data/${V}/transit.json`);
  });
  it('asks past every cache', async () => {
    const heads: string[] = [];
    const { f } = fakeFetch();
    const recording = (async (input: string, init: RequestInit = {}) => {
      if (init.method === 'HEAD') heads.push(input);
      return f(input, init);
    }) as typeof fetch;
    await verify({ datasetVersion: V, origin: 'http://o', fetch: recording });
    expect(heads.length).toBeGreaterThan(0);
    expect(heads.filter((u) => !/\?check=\d+$/.test(u))).toEqual([]);
  });
  it('HEAD-checks the existing scenarios.fzp urls on the golden manifest', async () => {
    const { f, seen } = fakeFetch();
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r.ok).toBe(true);
    for (const n of ['parcels.bin', 'projects.json', 'calibration.json']) {
      expect(seen).toContain(`HEAD /data/${V}/scenarios/fzp/${n}`);
    }
  });
  it('HEAD-checks the policy url when the manifest names it', async () => {
    const withKeys = JSON.parse(golden) as {
      scenarios: { fzp: Record<string, string> };
    };
    withKeys.scenarios.fzp.policy = `/data/${V}/scenarios/fzp/policy.bin`;
    withKeys.scenarios.fzp.frontage = `/data/${V}/scenarios/fzp/frontage.bin`;
    const { f, seen } = fakeFetch(undefined, JSON.stringify(withKeys));
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen).toContain(`HEAD /data/${V}/scenarios/fzp/policy.bin`);
    expect(seen).not.toContain(`HEAD /data/${V}/scenarios/fzp/frontage.bin`);
  });
  it('verify HEADs gross.bin when the manifest names it', async () => {
    const withKeys = JSON.parse(golden) as { scenarios: { fzp: Record<string, string> } };
    withKeys.scenarios.fzp.gross = `/data/${V}/scenarios/fzp/gross.bin`;
    const { f, seen } = fakeFetch(undefined, JSON.stringify(withKeys));
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen).toContain(`HEAD /data/${V}/scenarios/fzp/gross.bin`);
  });
  it('does not HEAD-check the lesscars urls of an older manifest', async () => {
    const withKeys = JSON.parse(golden) as {
      scenarios: Record<string, Record<string, string>>;
    };
    const names = ['plan.json', 'sites.json', 'summary.json', 'timeline.bin'];
    withKeys.scenarios.lesscars = Object.fromEntries(
      names.map((n) => [n.split('.')[0], `/data/${V}/scenarios/lesscars/${n}`])
    );
    const { f, seen } = fakeFetch(undefined, JSON.stringify(withKeys));
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen.filter((s) => s.includes('/scenarios/lesscars/'))).toEqual([]);
  });
  it('range-reads mesh-tiles.pmtiles for 206 when the manifest names it', async () => {
    const withMesh = {
      ...(JSON.parse(golden) as object),
      meshTiles: `/data/${V}/mesh-tiles.pmtiles`
    };
    const { f, seen } = fakeFetch(undefined, JSON.stringify(withMesh));
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen).toContain(`GET /data/${V}/mesh-tiles.pmtiles`);
    expect(seen).toContain(`HEAD /data/${V}/mesh-tiles.pmtiles`);
  });
  it('fails a mesh-tiles.pmtiles that ignores Range', async () => {
    const withMesh = {
      ...(JSON.parse(golden) as object),
      meshTiles: `/data/${V}/mesh-tiles.pmtiles`
    };
    const { f } = fakeFetch(
      (p, init) =>
        p === `/data/${V}/mesh-tiles.pmtiles` && init.method !== 'HEAD'
          ? new Response('x', { status: 200 })
          : undefined,
      JSON.stringify(withMesh)
    );
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r.failures).toEqual([`GET /data/${V}/mesh-tiles.pmtiles: expected 206, got 200`]);
  });
  it('does not request mesh tiles when the manifest lacks them', async () => {
    const without = JSON.parse(golden) as Record<string, unknown>;
    delete without.meshTiles;
    const { f, seen } = fakeFetch(undefined, JSON.stringify(without));
    await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(seen.some((s) => s.includes('mesh-tiles'))).toBe(false);
  });
  it('range-reads terrain.pmtiles once when the manifest names it', async () => {
    const withTerrain = {
      ...(JSON.parse(golden) as object),
      terrain: `/data/${V}/terrain.pmtiles`
    };
    const { f, seen } = fakeFetch(undefined, JSON.stringify(withTerrain));
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen.filter((s) => s === `GET /data/${V}/terrain.pmtiles`)).toHaveLength(1);
  });
  it('does not request terrain when the manifest lacks it', async () => {
    const without = JSON.parse(golden) as Record<string, unknown>;
    delete without.terrain;
    const { f, seen } = fakeFetch(undefined, JSON.stringify(without));
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen.some((s) => s.includes('terrain'))).toBe(false);
  });
  it('does not request policy when the manifest lacks it', async () => {
    const without = JSON.parse(golden) as { scenarios: { fzp: Record<string, string> } };
    delete without.scenarios.fzp.policy;
    const { f, seen } = fakeFetch(undefined, JSON.stringify(without));
    await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(seen.some((s) => s.includes('policy.bin'))).toBe(false);
  });
  it('collects a missing chunk and a PMTiles that ignores Range', async () => {
    const chunk = new URL(m.chunks[0].url, 'http://o').pathname;
    const { f } = fakeFetch((p) => {
      if (p === chunk) return new Response('no', { status: 404 });
      if (p === `/data/${V}/basemap.pmtiles`) return new Response('x', { status: 200 });
      return undefined;
    });
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r.ok).toBe(false);
    expect(r.failures.some((x) => x.includes(chunk) && x.includes('404'))).toBe(true);
    expect(r.failures.some((x) => x.includes('basemap.pmtiles') && x.includes('200'))).toBe(true);
  });
  it('fails (does not throw) on an unreachable or invalid manifest', async () => {
    const { f } = fakeFetch((p) =>
      p.endsWith('manifest.json') ? new Response('{}', { status: 200 }) : undefined
    );
    const r = await verify({ datasetVersion: V, origin: 'http://o', fetch: f });
    expect(r.ok).toBe(false);
    expect(r.failures[0]).toMatch(/manifest/);
  });
});

describe('verify against the built folder', () => {
  /** A folder with a file of its own size for each name the golden manifest has, and the licence. */
  const builtDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-verify-'));
    const glyphs = { stacks: Object.values(FONT_STACKS), ranges: ['0-255', '256-511'] };
    const names = manifestFiles(parseManifest(JSON.parse(golden)), glyphs).map((f) => f.name);
    [...names, 'fonts/OFL.txt'].forEach((name, i) => {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), 'x'.repeat(i + 1));
    });
    return { dir, names: [...names, 'fonts/OFL.txt'] };
  };
  /** An origin that serves `dir` at `address`, with `sizes` in place of a file's own. */
  const serving = (
    built: ReturnType<typeof builtDir>,
    address: (name: string) => string,
    manifestBody: string,
    sizes: Record<string, number> = {}
  ) => {
    writeFileSync(join(built.dir, 'manifest.json'), manifestBody);
    const nameOf = new Map(built.names.map((n) => [address(n), n]));
    return fakeFetch((path, init) => {
      const name = nameOf.get(path);
      if (name === undefined || init.method !== 'HEAD') return undefined;
      const bytes = sizes[name] ?? statSync(join(built.dir, name)).size;
      return new Response(null, { status: 200, headers: { 'content-length': String(bytes) } });
    }, manifestBody);
  };
  const readable = (name: string) => `/data/${V}/${name}`;
  const byContent = async (dir: string) => {
    const address = await contentAddress(dir, V);
    const named = new RegExp(`"/data/${V}/([^"]+)"`, 'g');
    return { address, body: golden.replace(named, (_, n: string) => `"${address(n)}"`) };
  };
  const run = (dir: string, f: typeof fetch) =>
    verify({ datasetVersion: V, origin: 'http://o', fetch: f, outDir: dir });

  it('is ok when every file has its built size, in readable form', async () => {
    const built = builtDir();
    const { f, seen } = serving(built, readable, golden);
    expect(await run(built.dir, f)).toEqual({ ok: true, failures: [] });
    expect(seen).toContain(`HEAD ${readable('fonts/OFL.txt')}`);
    expect(seen).toContain(`HEAD ${readable('fonts/NotoSans-Medium/256-511.pbf')}`);
  });

  it('is ok when every file has its built size, stored by content', async () => {
    const built = builtDir();
    const { address, body } = await byContent(built.dir);
    const { f, seen } = serving(built, address, body);
    expect(await run(built.dir, f)).toEqual({ ok: true, failures: [] });
    for (const name of built.names) expect(seen).toContain(`HEAD ${address(name)}`);
    // named one level down in the manifest
    expect(built.names).toContain('decks.bin');
  });

  it('fails naming a file whose served size is not the built one', async () => {
    const built = builtDir();
    const { address, body } = await byContent(built.dir);
    const name = 'scenarios/fzp/parcels.bin';
    const { f } = serving(built, address, body, { [name]: 9999 });
    const bytes = statSync(join(built.dir, name)).size;
    expect((await run(built.dir, f)).failures).toEqual([
      `HEAD ${address(name)} (${name}): 9999 bytes, built with ${bytes}`
    ]);
  });

  it('fails naming a file with no served size', async () => {
    const built = builtDir();
    writeFileSync(join(built.dir, 'manifest.json'), golden);
    const { f } = fakeFetch();
    const r = await run(built.dir, f);
    expect(r.failures).toContain(
      `HEAD ${readable('neighborhoods.geojson')}: 200 with no content-length`
    );
  });

  it('compares no sizes with another build of the version, and says so', async () => {
    const built = builtDir();
    const { address, body } = await byContent(built.dir);
    const { f, seen } = serving(built, address, body, { 'scenarios/fzp/parcels.bin': 9999 });
    writeFileSync(join(built.dir, 'manifest.json'), golden);
    const logs: string[] = [];
    const r = await verify({
      datasetVersion: V,
      origin: 'http://o',
      fetch: f,
      outDir: built.dir,
      log: (s) => logs.push(s)
    });
    expect(r).toEqual({ ok: true, failures: [] });
    expect(seen).toContain(`HEAD ${address('scenarios/fzp/parcels.bin')}`);
    expect(logs).toEqual([`${built.dir} is another build of ${V}: sizes are not compared`]);
  });
});
