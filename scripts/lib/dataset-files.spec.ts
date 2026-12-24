import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addressFiles, fontNames } from '../../pipeline/lib/content-address';
import { manifestFiles, parseManifest, type Manifest } from '../../src/lib/data/manifest';
import { withContentUrls } from '../content-form';
import { dirSource, fileInDir, pathInDir, versionSource } from './dataset-files';

const FIXTURE = 'e2e/fixtures/data/fixture-0';
const H = 'ab'.repeat(32);
const raw: unknown = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const readable = parseManifest(raw);
/** fixture-0's files under the same readable names, their addresses by content. */
let content: Manifest;

const temps: string[] = [];
beforeAll(async () => {
  const names = manifestFiles(readable)
    .filter((f) => f.key !== 'glyphs')
    .map((f) => f.name);
  const addressed = await addressFiles(FIXTURE, [...names, ...fontNames(FIXTURE)]);
  content = parseManifest(withContentUrls(raw, 'fixture-1', addressed));
});
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe('a dataset folder', () => {
  it('reads a folder by either form of URL', async () => {
    const fzp = (m: Manifest) => m.scenarios!.fzp;
    expect(fzp(content).parcels).toMatch(/^\/data\/files\/[0-9a-f]{64}\.bin$/);
    const [a, b] = [dirSource(FIXTURE, readable), dirSource(FIXTURE, content)];
    const bytes = readFileSync(join(FIXTURE, 'scenarios/fzp/parcels.bin'));
    for (const r of [
      await a.fetchBytes(fzp(readable).parcels),
      await b.fetchBytes(fzp(content).parcels)
    ]) {
      expect(r.ok).toBe(true);
      expect(Buffer.from(await r.arrayBuffer()).equals(bytes)).toBe(true);
    }
    const json = JSON.parse(readFileSync(join(FIXTURE, 'parcels/50_25.json'), 'utf8'));
    expect(await (await a.fetch(readable.chunks[0].url)).json()).toEqual(json);
    expect(await (await b.fetch(content.chunks[0].url)).json()).toEqual(json);
  });

  it('answers 404 for a URL the manifest does not name', async () => {
    for (const [m, url] of [
      [readable, '/data/fixture-0/report.json'],
      [content, `/data/files/${H}.bin`],
      [content, readable.neighborhoods]
    ] as const) {
      const src = dirSource(FIXTURE, m);
      expect(await src.fetch(url)).toMatchObject({ ok: false, status: 404 });
      expect(await src.fetchBytes(url)).toMatchObject({ ok: false, status: 404 });
      expect(pathInDir(FIXTURE, m, url)).toBeNull();
      expect(() => fileInDir(FIXTURE, m, url)).toThrow(url);
    }
  });

  it('answers 404 for a named file the folder lacks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-dataset-files-'));
    temps.push(dir);
    cpSync(join(FIXTURE, 'manifest.json'), join(dir, 'manifest.json'));
    const r = await dirSource(dir, content).fetch(content.neighborhoods);
    expect({ ok: r.ok, status: r.status }).toEqual({ ok: false, status: 404 });
  });

  it('finds the readable path of either form', () => {
    for (const m of [readable, content]) {
      const path = join(FIXTURE, 'scenarios/fzp/options.bin');
      expect(pathInDir(FIXTURE, m, m.scenarios!.fzp.options!)).toBe(path);
      expect(fileInDir(FIXTURE, m, m.scenarios!.fzp.options!)).toBe(path);
    }
  });
});

describe('a published version', () => {
  const answering = (calls: string[]) =>
    (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/throws.json')) throw new Error('offline');
      if (url.endsWith('/broken.json')) return new Response('no', { status: 500 });
      return new Response('{"a":1}', { status: 200 });
    }) as typeof fetch;

  it('fetches a published version by the URL in its manifest', async () => {
    const calls: string[] = [];
    const src = versionSource('fixture-1', 'https://o/', answering(calls));
    expect((await src.fetchBytes(`/data/files/${H}.bin`)).ok).toBe(true);
    expect((await src.fetch('/data/fixture-1/manifest.json')).ok).toBe(true);
    expect(calls).toEqual([
      `https://o/data/files/${H}.bin`,
      'https://o/data/fixture-1/manifest.json'
    ]);
  });

  it('asks nothing for a URL of another version', async () => {
    const calls: string[] = [];
    const src = versionSource('fixture-1', 'https://o', answering(calls));
    expect(await src.fetch('/data/fixture-0/manifest.json')).toMatchObject({ status: 404 });
    expect(calls).toEqual([]);
  });

  it('answers a failed fetch as 404 and keeps a good one', async () => {
    const calls: string[] = [];
    const src = versionSource('v', 'https://o', answering(calls));
    expect(await src.fetch('/data/v/throws.json')).toMatchObject({ ok: false, status: 404 });
    expect(await src.fetchBytes('/data/v/broken.json')).toMatchObject({ ok: false, status: 404 });
    const one = await src.fetch('/data/v/good.json');
    expect(one.ok).toBe(true);
    expect(await one.json()).toEqual({ a: 1 });
    const two = await src.fetchBytes('/data/v/good.json');
    expect(two.ok).toBe(true);
    expect(new TextDecoder().decode(await two.arrayBuffer())).toBe('{"a":1}');
    expect(calls.filter((u) => u === 'https://o/data/v/good.json')).toHaveLength(1);
    expect(calls).toContain('https://o/data/v/throws.json');
  });
});
