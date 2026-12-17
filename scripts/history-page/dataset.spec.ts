import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { datasetFiles } from './dataset';

const FIXTURE = 'e2e/fixtures/data/fixture-0';
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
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

  it('refuses a dataset of another version', async () => {
    await expect(datasetFiles('fixture-9', { dir: FIXTURE, cache: '/unused' })).rejects.toThrow(
      /is fixture-0, not fixture-9/
    );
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
