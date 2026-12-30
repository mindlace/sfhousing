import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Lock, LockEntry } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import { CannotRun } from '../lib/cannot-run';
import { mapLot } from '../lots/map';
import { checkRaw, cityLots, entryOf } from './raw-files';

let raw: string;
beforeEach(() => {
  raw = mkdtempSync(join(tmpdir(), 'sizes-raw-'));
});
afterEach(() => {
  rmSync(raw, { recursive: true, force: true });
});

const entry = (id: string, name: string, text: string): LockEntry => ({
  id,
  files: [storeBytes(raw, name, name, Buffer.from(text))],
  retrievedAt: '2026-12-04T00:00:00Z',
  upstreamVersion: 'test',
  rowCount: 0,
  license: 'test',
  homepage: 'test'
});
const lock = (): Lock => ({
  sources: [
    entry(
      'datasf-parcel-attrs',
      'attrs.csv',
      'mapblklot,blklot,active,centroid_latitude,centroid_longitude\n0001001,0001002,true,,\n'
    ),
    entry('datasf-parcels', 'parcels.geojson', '{"features":[]}')
  ]
});

describe('the raw files', () => {
  it("reads the City's lot file", async () => {
    expect(mapLot('0001002', await cityLots(lock(), raw)).current).toBe('0001001');
  });

  it('names each file that is missing or not as locked, and how to get it', async () => {
    const { sources } = lock();
    writeFileSync(join(raw, sources[0].files[0].sha256), 'other');
    rmSync(join(raw, sources[1].files[0].sha256));
    await expect(checkRaw(sources, raw, 'run restore')).rejects.toThrow(CannotRun);
    await expect(checkRaw(sources, raw, 'run restore')).rejects.toThrow(
      /attrs\.csv[^]*parcels\.geojson[^]*run restore/
    );
  });

  it('cannot run on a source that is not in the lock', () => {
    expect(() => entryOf(lock(), 'datasf-assessor-roll')).toThrow(CannotRun);
  });
});
