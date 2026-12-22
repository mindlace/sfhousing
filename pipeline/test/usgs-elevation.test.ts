// The USGS 1/3 arc-second elevation as a fetched source: ground heights outside the city. A fixed
// version, fetched only when asked for. The bytes here are synthetic.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildError } from '../lib/build-error';
import type { Http } from '../lib/http';
import { rawPath } from '../lib/lock';
import {
  USGS_ELEVATION_FILE,
  USGS_ELEVATION_ID,
  USGS_ELEVATION_URL,
  fetchUsgsElevation
} from '../sources/usgs-elevation';
import { DEFAULT_FETCH_IDS, FETCH_IDS } from '../steps/fetch';

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'usgs-elevation-'));
  temps.push(d);
  return d;
};

const fake = (body: Uint8Array, status = 200): Http => ({
  get: async (url) => {
    expect(url).toBe(USGS_ELEVATION_URL);
    return { status, headers: new Headers(), body };
  }
});

const TIFF = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]);
const NOW = '2030-01-02T03:04:05.000Z';

describe('fetchUsgsElevation', () => {
  it('stores the file and describes it as a public-domain lock entry', async () => {
    const raw = temp();
    const entry = await fetchUsgsElevation(fake(TIFF), raw, NOW);

    expect(entry).toMatchObject({
      id: 'usgs-3dep-13',
      upstreamVersion: '2025-08-26',
      license: 'public-domain',
      retrievedAt: NOW,
      rowCount: 1
    });
    expect(entry.files).toHaveLength(1);
    const [file] = entry.files;
    expect(file).toMatchObject({
      name: 'usgs-3dep-13/USGS_13_n38w123_20250826.tif',
      url:
        'https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/historical/n38w123/' +
        'USGS_13_n38w123_20250826.tif',
      sha256: createHash('sha256').update(TIFF).digest('hex'),
      bytes: TIFF.length
    });
    expect(file.name).toBe(USGS_ELEVATION_FILE);
    expect([...readFileSync(rawPath(raw, file))]).toEqual([...TIFF]);
  });

  it('refuses a body that is not a TIFF', async () => {
    const html = new TextEncoder().encode('<?xml version="1.0"?><Error/>');
    await expect(fetchUsgsElevation(fake(html), temp(), NOW)).rejects.toThrow(BuildError);
  });

  it('refuses a failed response', async () => {
    await expect(fetchUsgsElevation(fake(TIFF, 404), temp(), NOW)).rejects.toThrow(/HTTP 404/);
  });

  it('is fetched only when asked for', () => {
    expect(FETCH_IDS as readonly string[]).toContain(USGS_ELEVATION_ID);
    expect(DEFAULT_FETCH_IDS).not.toContain(USGS_ELEVATION_ID);
  });
});
