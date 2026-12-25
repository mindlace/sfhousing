// The mesh tile measurement: triangles, stored bytes and decode time per zoom of an archive.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { PMTiles, tileIdToZxy } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import {
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  meshTileExtent,
  type MeshTile,
  type MeshTilePart
} from '../src/lib/data/mesh-tile';
import { NodeFileSource } from '../pipeline/lib/pmtiles-file';
import { writePmtiles } from '../pipeline/lib/pmtiles-write';
import { formatMeshTileMeasure, main, measureMeshTiles } from './mesh-tile-measure';

const FIXTURE_DIR = 'e2e/fixtures/data/fixture-0';
const FIXTURE_ARCHIVE = `${FIXTURE_DIR}/mesh-tiles.pmtiles`;

/** The triangles of every tile of one zoom, decoded here without the script's help. */
async function decodedTriangles(
  file: string,
  zoom: number,
  isCounted: (p: MeshTilePart) => boolean = () => true
): Promise<number> {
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
      for (const p of decodeMeshTile(new Uint8Array(got!.data)).parts.filter(isCounted)) {
        triangles += p.indices.length / 3;
      }
    }
  }
  return triangles;
}

const frontTriangles = (file: string) => decodedTriangles(file, 15, (p) => p.walls !== undefined);

describe('measureMeshTiles', () => {
  it("counts the fixture archive's triangles and bytes per zoom", async () => {
    const measures = await measureMeshTiles(FIXTURE_ARCHIVE);
    // z12 and z13 are the fixture's one hand-made tower
    expect(measures.map((m) => m.z)).toEqual([12, 13, 14, 15]);
    for (const m of measures)
      expect(m.triangles).toBe(await decodedTriangles(FIXTURE_ARCHIVE, m.z));
    const [z12, z13, z14, z15] = measures;
    expect(z12.triangles).toBe(z13.triangles);
    expect(z13.triangles).toBeLessThan(z14.triangles);
    // the front parts are in z15 alone, and are counted in its totals too
    expect([z12, z13, z14].map((m) => m.fronts)).toEqual(
      [0, 0, 0].map(() => ({ triangles: 0, vertices: 0, storedBytes: 0 }))
    );
    expect(z15.fronts.triangles).toBe(await frontTriangles(FIXTURE_ARCHIVE));
    expect(z15.fronts.triangles).toBeGreaterThan(0);
    expect(z15.triangles - z15.fronts.triangles).toBeGreaterThanOrEqual(z14.triangles);
    expect(z15.fronts.vertices).toBeLessThan(z15.vertices);
    expect(z15.fronts.storedBytes).toBeGreaterThan(0);
    expect(z15.fronts.storedBytes).toBeLessThan(z15.storedBytes);
    expect(z15.bytesPerTriangle).toBeCloseTo(z15.storedBytes / z15.triangles, 6);
    expect(Object.keys(z15.sectionBytesPerTriangle).sort()).toEqual([
      'along',
      'faces',
      'gradient',
      'indices',
      'lots',
      'normals',
      'x',
      'y',
      'z'
    ]);
    expect(Number.isFinite(z15.decodeMs.max) && z15.decodeMs.max >= 0).toBe(true);
  });

  it('prints one line per zoom', async () => {
    const text = formatMeshTileMeasure(await measureMeshTiles(FIXTURE_ARCHIVE));
    const lines = text.trim().split('\n');
    expect(lines).toHaveLength(4);
    // only a zoom with front parts names them
    expect(lines.map((l) => / fronts triangles=\d+ vertices=\d+ stored=\d+/.test(l))).toEqual([
      false,
      false,
      false,
      true
    ]);
  });
});

/** A tile of one lot and one triangle, a tower's with normals. */
function smallTile(z: number): MeshTile {
  const lot = {
    key: 'a',
    parcelId: 'a',
    cx: 1,
    cy: 1,
    heightM: 50,
    hs: null,
    boxes: [[50, 0]] as [number, number][],
    pieces: [{ firstVertex: 0, vertexCount: 3, groundM: null, groundMinM: null }]
  };
  return {
    z,
    x: 1,
    y: 1,
    extent: meshTileExtent(z),
    parts: [
      {
        vertices: new Uint8Array(3 * MESH_VERTEX_BYTES),
        indices: new Uint16Array([0, 1, 2]),
        lots: [lot],
        normals: new Int8Array(12)
      }
    ]
  };
}

describe('an archive with towers', () => {
  it("measures z12 and z13 too, and the towers' normals", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-measure-'));
    try {
      const file = join(dir, 'mesh-tiles.pmtiles');
      writePmtiles(
        file,
        [12, 13, 14, 15].map((z) => ({
          ...{ z, x: 1, y: 1 },
          data: gzipSync(encodeMeshTile(smallTile(z)))
        })),
        { metadata: {}, bounds: [-123, 37, -122, 38], center: [-122.4, 37.8, 14] }
      );
      const measures = await measureMeshTiles(file);
      expect(measures.map((m) => [m.z, m.triangles])).toEqual([12, 13, 14, 15].map((z) => [z, 1]));
      const normals = measures.map((m) => m.sectionBytesPerTriangle.normals);
      expect(Math.min(...normals)).toBeGreaterThan(0);
      expect(formatMeshTileMeasure(measures)).toMatch(/^z12 .*\nz13 .*\nz14 .*\nz15 .* normals=/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
    expect(r.out.join('\n').trim().split('\n')).toHaveLength(4);
  });

  it('prints JSON with --json', async () => {
    const r = io();
    expect(await main([FIXTURE_DIR, '--json'], r.io)).toBe(0);
    expect(JSON.parse(r.out.join('\n'))).toHaveLength(4);
  });

  it('exits 2 and says so when the archive is missing', async () => {
    const r = io();
    expect(await main(['e2e/fixtures/data/no-such-folder'], r.io)).toBe(2);
    expect(r.err.join('\n')).toContain('mesh-tiles.pmtiles');
  });
});
