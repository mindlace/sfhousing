// The mesh tile measurement: triangles, stored bytes and decode time per zoom of an archive.
import { PMTiles, tileIdToZxy } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import { decodeMeshTile } from '../src/lib/data/mesh-tile';
import { NodeFileSource } from '../pipeline/lib/pmtiles-file';
import { formatMeshTileMeasure, main, measureMeshTiles } from './mesh-tile-measure';

const FIXTURE_DIR = 'e2e/fixtures/data/fixture-0';
const FIXTURE_ARCHIVE = `${FIXTURE_DIR}/mesh-tiles.pmtiles`;

/** The triangles of every tile of one zoom, decoded here without the script's help. */
async function decodedTriangles(file: string, zoom: number): Promise<number> {
  const source = new NodeFileSource(file);
  const archive = new PMTiles(source);
  const header = await archive.getHeader();
  const entries = await archive.cache.getDirectory(
    source,
    header.rootDirectoryOffset,
    header.rootDirectoryLength,
    header
  );
  let triangles = 0;
  for (const entry of entries) {
    for (let id = entry.tileId; id < entry.tileId + entry.runLength; id++) {
      const [z, x, y] = tileIdToZxy(id);
      if (z !== zoom) continue;
      const got = await archive.getZxy(z, x, y);
      for (const p of decodeMeshTile(new Uint8Array(got!.data)).parts) {
        triangles += p.indices.length / 3;
      }
    }
  }
  return triangles;
}

describe('measureMeshTiles', () => {
  it("counts the fixture archive's triangles and bytes per zoom", async () => {
    const [z14, z15] = await measureMeshTiles(FIXTURE_ARCHIVE);
    expect([z14.z, z15.z]).toEqual([14, 15]);
    expect(z15.triangles).toBe(await decodedTriangles(FIXTURE_ARCHIVE, 15));
    expect(z14.triangles).toBe(z15.triangles);
    expect(z15.bytesPerTriangle).toBeCloseTo(z15.storedBytes / z15.triangles, 6);
    expect(Object.keys(z15.sectionBytesPerTriangle).sort()).toEqual([
      'gradient',
      'indices',
      'lots',
      'x',
      'y',
      'z'
    ]);
    expect(Number.isFinite(z15.decodeMs.max) && z15.decodeMs.max >= 0).toBe(true);
  });

  it('prints one line per zoom', async () => {
    const text = formatMeshTileMeasure(await measureMeshTiles(FIXTURE_ARCHIVE));
    expect(text.trim().split('\n')).toHaveLength(2);
  });
});

describe('main', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
  };

  it('prints the report for a dataset folder and exits 0', async () => {
    const r = io();
    expect(await main([FIXTURE_DIR], r.io)).toBe(0);
    expect(r.out.join('\n').trim().split('\n')).toHaveLength(2);
  });

  it('prints JSON with --json', async () => {
    const r = io();
    expect(await main([FIXTURE_DIR, '--json'], r.io)).toBe(0);
    expect(JSON.parse(r.out.join('\n'))).toHaveLength(2);
  });

  it('exits 2 and says so when the archive is missing', async () => {
    const r = io();
    expect(await main(['e2e/fixtures/data/no-such-folder'], r.io)).toBe(2);
    expect(r.err.join('\n')).toContain('mesh-tiles.pmtiles');
  });
});
