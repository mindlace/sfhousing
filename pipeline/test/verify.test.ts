import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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
