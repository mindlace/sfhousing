import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { toContentForm } from '../content-form';
import { datasetFiles } from './dataset';

const FIXTURE = 'e2e/fixtures/data/fixture-0';
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllGlobals());
/** A cache holding fixture-0 as a download would leave it; no file is fetched again. */
function cacheOfFixture(): string {
  const cache = mkdtempSync(join(tmpdir(), 'history-dataset-'));
  dirs.push(cache);
  cpSync(FIXTURE, join(cache, 'fixture-0'), { recursive: true });
  return cache;
}

describe('dataset files', () => {
  it('reads a cached dataset without fetching it again', async () => {
    const cache = cacheOfFixture();
    const files = await datasetFiles('fixture-0', { from: 'https://unused.invalid', cache });
    expect(files.manifest.datasetVersion).toBe('fixture-0');
    expect(files.tiles).toBe(join(cache, 'fixture-0', 'buildings.pmtiles'));
    expect(files.manifest.chunks.map((c) => c.cellId)).toEqual(['50_25', '51_25']);
  });

  it('reads the same shapes from either form', async () => {
    const { files: stored } = await toContentForm(FIXTURE, 'fixture-1');
    const bodies = new Map(stored.map((f) => [`https://o.test/${f.key}`, f.body]));
    vi.stubGlobal('fetch', async (url: string) => {
      const body = bodies.get(url);
      return body ? new Response(new Uint8Array(body)) : new Response(null, { status: 404 });
    });
    const cache = mkdtempSync(join(tmpdir(), 'history-dataset-'));
    dirs.push(cache);
    const content = await datasetFiles('fixture-1', { from: 'https://o.test/', cache });
    const readable = await datasetFiles('fixture-0', { dir: FIXTURE, cache: '/unused' });
    expect(content.manifest.buildingsTiles).toMatch(/^\/data\/files\//);
    expect(content.tiles).toBe(join(cache, 'fixture-1', 'buildings.pmtiles'));
    expect(readFileSync(content.tiles).equals(readFileSync(readable.tiles))).toBe(true);
    for (const cellId of ['50_25', '51_25'])
      expect(content.records(cellId)).toEqual(readable.records(cellId));
  });

  it('refuses a dataset of another version', async () => {
    await expect(datasetFiles('fixture-9', { dir: FIXTURE, cache: '/unused' })).rejects.toThrow(
      /is fixture-0, not fixture-9/
    );
  });

  it('fetches nothing more once the manifest names another version', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      asked.push(url);
      return new Response(readFileSync(join(FIXTURE, 'manifest.json')));
    });
    const cache = mkdtempSync(join(tmpdir(), 'history-dataset-'));
    dirs.push(cache);
    await expect(datasetFiles('fixture-9', { from: 'https://o.test', cache })).rejects.toThrow(
      /is fixture-0, not fixture-9/
    );
    expect(asked).toEqual(['https://o.test/data/fixture-9/manifest.json']);
    // the refused manifest is not kept: the next run asks again
    expect(existsSync(join(cache, 'fixture-9', 'manifest.json'))).toBe(false);
  });

  it('refuses a cached tile file cut short', async () => {
    const cache = cacheOfFixture();
    const tiles = join(cache, 'fixture-0', 'buildings.pmtiles');
    const bytes = readFileSync(tiles);
    writeFileSync(tiles, bytes.subarray(0, bytes.length - 1));
    await expect(
      datasetFiles('fixture-0', { from: 'https://unused.invalid', cache })
    ).rejects.toThrow(/cut short/);
  });

  it('refuses a parcel chunk that holds another number of lots than the manifest says', async () => {
    const cache = cacheOfFixture();
    const manifestPath = join(cache, 'fixture-0', 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.chunks[1].parcelCount = 4;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const files = await datasetFiles('fixture-0', { from: 'https://unused.invalid', cache });
    expect(() => files.records('51_25')).toThrow(/51_25/);
  });
});
