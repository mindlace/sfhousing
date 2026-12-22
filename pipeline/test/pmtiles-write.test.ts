import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Compression, PMTiles, TileType } from 'pmtiles';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeFileSource } from '../lib/pmtiles-file.js';
import { writePmtiles, type PmtilesOptions, type PmtilesTile } from '../lib/pmtiles-write.js';

const a = new Uint8Array([1, 2, 3, 4, 5]);
const b = new Uint8Array([9, 8, 7]);
const c = new Uint8Array([42, 42, 42, 42, 42, 42, 42, 42, 42, 42]);

/** A tile whose stored data is the gzip of `plain`; the reader inflates it back to `plain`. */
function tile(z: number, x: number, y: number, plain: Uint8Array): PmtilesTile {
  return { z, x, y, data: new Uint8Array(gzipSync(plain)) };
}

const opts: PmtilesOptions = {
  metadata: { name: 'mesh', version: 1, nested: { b: 2, a: 1 } },
  bounds: [-122.52, 37.7, -122.35, 37.84],
  center: [-122.44, 37.77, 14]
};

let dir: string;
let f1: string;
let f2: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-pmtiles-write-'));
  f1 = join(dir, 'one.pmtiles');
  f2 = join(dir, 'two.pmtiles');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('writePmtiles', () => {
  it('is read back by the pmtiles reader, inflated', async () => {
    const result = writePmtiles(
      f1,
      [tile(15, 5241, 12663, a), tile(14, 2620, 6331, b), tile(15, 5240, 12663, c)],
      opts
    );
    expect(result.bytes).toBe(statSync(f1).size);
    const p = new PMTiles(new NodeFileSource(f1));
    const h = await p.getHeader();
    expect([h.minZoom, h.maxZoom, h.tileCompression, h.tileType]).toEqual([
      14,
      15,
      Compression.Gzip,
      TileType.Unknown
    ]);
    expect(h.internalCompression).toBe(Compression.Gzip);
    expect(h.clustered).toBe(true);
    expect(h.numAddressedTiles).toBe(3);
    expect(h.minLon).toBeCloseTo(-122.52, 6);
    expect(h.maxLat).toBeCloseTo(37.84, 6);
    expect([h.centerZoom, h.centerLon, h.centerLat]).toEqual([14, -122.44, 37.77]);
    // The stored data is gzip; the reader returns the inflated bytes.
    expect(new Uint8Array((await p.getZxy(15, 5241, 12663))!.data)).toEqual(a);
    expect(new Uint8Array((await p.getZxy(14, 2620, 6331))!.data)).toEqual(b);
    expect(new Uint8Array((await p.getZxy(15, 5240, 12663))!.data)).toEqual(c);
    expect(await p.getZxy(15, 1, 1)).toBeUndefined();
    expect(await p.getMetadata()).toEqual(opts.metadata);
  });

  it('writes the same bytes whatever the input order', () => {
    const t1 = tile(15, 5241, 12663, a);
    const t2 = tile(14, 2620, 6331, b);
    const t3 = tile(15, 5240, 12663, c);
    writePmtiles(f1, [t1, t2, t3], opts);
    writePmtiles(f2, [t3, t1, t2], opts);
    expect(readFileSync(f1).equals(readFileSync(f2))).toBe(true);
  });

  it('is unchanged without a tile type or compression: unknown and gzip', () => {
    const tiles = [tile(15, 5241, 12663, a), tile(14, 2620, 6331, b)];
    writePmtiles(f1, tiles, opts);
    writePmtiles(f2, tiles, {
      ...opts,
      tileType: TileType.Unknown,
      tileCompression: Compression.Gzip
    });
    const bytes = readFileSync(f1);
    expect(bytes.equals(readFileSync(f2))).toBe(true);
    // header bytes 97 to 99: the directories' compression, the tiles', their type
    expect([...bytes.subarray(97, 100)]).toEqual([2, 2, 0]);
  });

  it('names the tile type and compression it is given, in the header only', async () => {
    const stored: PmtilesTile = { z: 15, x: 5241, y: 12663, data: a };
    writePmtiles(f1, [stored], opts);
    writePmtiles(f2, [stored], {
      ...opts,
      tileType: TileType.Webp,
      tileCompression: Compression.None
    });
    const [plain, webp] = [readFileSync(f1), readFileSync(f2)];
    expect([...webp.subarray(97, 100)]).toEqual([2, 1, 4]);
    webp.set(plain.subarray(98, 100), 98);
    expect(webp.equals(plain)).toBe(true);
    writePmtiles(f2, [stored], { ...opts, tileCompression: Compression.None });
    const read = await new PMTiles(new NodeFileSource(f2)).getZxy(15, 5241, 12663);
    expect(new Uint8Array(read!.data)).toEqual(a);
  });

  it('refuses a duplicate tile', () => {
    const t1 = tile(15, 5241, 12663, a);
    expect(() => writePmtiles(f1, [t1, t1], opts)).toThrow(/duplicate tile 15\/5241\/12663/);
  });

  it('refuses an empty tile, naming it', () => {
    const empty: PmtilesTile = { z: 15, x: 7, y: 9, data: new Uint8Array(0) };
    expect(() => writePmtiles(f1, [tile(14, 1, 1, a), empty], opts)).toThrow(/empty tile 15\/7\/9/);
  });

  it('refuses an empty list', () => {
    expect(() => writePmtiles(f1, [], opts)).toThrow(/no tiles/);
  });

  it('refuses a root directory over the bound', () => {
    // Scattered ids and varied lengths do not compress, so 20,000 tiles overflow the bound.
    const unique = new Map<string, PmtilesTile>();
    let seed = 12345;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 8;
    };
    while (unique.size < 20000) {
      const x = next() % 32768;
      const y = next() % 32768;
      unique.set(`${x}/${y}`, { z: 15, x, y, data: new Uint8Array(1 + (next() % 251)) });
    }
    expect(() => writePmtiles(f1, [...unique.values()], opts)).toThrow(/root directory/);
  });
});
