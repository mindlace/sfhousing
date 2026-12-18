// Node-only test helpers: tiles of the fixture dataset's buildings.pmtiles, and a minimal
// vector tile encoder for features a test builds itself.
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Pbf from 'pbf';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import type { TileRef } from '../types';

const FIXTURE_BUILDINGS = fileURLToPath(
  new URL('../../../../../e2e/fixtures/data/fixture-0/buildings.pmtiles', import.meta.url)
);

/** A pmtiles `Source` over a local file. */
class FileSource implements Source {
  constructor(private readonly path: string) {}

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const fh = await fs.open(this.path, 'r');
    try {
      const buf = new Uint8Array(length);
      const { bytesRead } = await fh.read(buf, 0, length, offset);
      return { data: buf.slice(0, bytesRead).buffer };
    } finally {
      await fh.close();
    }
  }

  getKey(): string {
    return this.path;
  }
}

let archive: PMTiles | undefined;

/** The decompressed bytes of one tile of the fixture's buildings.pmtiles. */
export async function fixtureTile({ z, x, y }: TileRef): Promise<Uint8Array> {
  archive ??= new PMTiles(new FileSource(FIXTURE_BUILDINGS));
  const tile = await archive.getZxy(z, x, y);
  if (!tile) throw new Error(`fixture has no buildings tile ${z}/${x}/${y}`);
  return new Uint8Array(tile.data);
}

/** The web-mercator tile holding a point. */
export function lngLatToTile([lng, lat]: [number, number], z: number): TileRef {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return {
    z,
    x: Math.floor(((lng + 180) / 360) * n),
    y: Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  };
}

export type TestFeature =
  | { type: 1; points: [number, number][]; properties: Record<string, string | number> }
  | { type: 2 | 3; rings: [number, number][][]; properties: Record<string, string | number> };

const zigzag = (n: number) => (n << 1) ^ (n >> 31);
const command = (id: number, count: number) => (id & 7) | (count << 3);

function geometry(f: TestFeature): number[] {
  const out: number[] = [];
  let cx = 0;
  let cy = 0;
  const to = ([x, y]: [number, number]) => {
    out.push(zigzag(x - cx), zigzag(y - cy));
    cx = x;
    cy = y;
  };
  if (f.type === 1) {
    out.push(command(1, f.points.length));
    f.points.forEach(to);
    return out;
  }
  for (const ring of f.rings) {
    // A polygon ring leaves out its closing point and ends with ClosePath.
    const pts = f.type === 3 ? ring.slice(0, -1) : ring;
    out.push(command(1, 1));
    to(pts[0]);
    out.push(command(2, pts.length - 1));
    pts.slice(1).forEach(to);
    if (f.type === 3) out.push(command(7, 1));
  }
  return out;
}

/** Encodes one layer of features as a Mapbox Vector Tile (no feature ids). */
export function encodeTile(name: string, extent: number, features: TestFeature[]): Uint8Array {
  const keys: string[] = [];
  const values: (string | number)[] = [];
  const index = <T>(list: T[], v: T) => {
    const i = list.indexOf(v);
    return i >= 0 ? i : list.push(v) - 1;
  };
  const tagged = features.map((f) => ({
    f,
    tags: Object.entries(f.properties).flatMap(([k, v]) => [index(keys, k), index(values, v)])
  }));
  const pbf = new Pbf();
  pbf.writeMessage(
    3,
    (_: null, p: Pbf) => {
      p.writeVarintField(15, 2);
      p.writeStringField(1, name);
      for (const { f, tags } of tagged) {
        p.writeMessage(
          2,
          (_: null, q: Pbf) => {
            q.writePackedVarint(2, tags);
            q.writeVarintField(3, f.type);
            q.writePackedVarint(4, geometry(f));
          },
          null
        );
      }
      for (const k of keys) p.writeStringField(3, k);
      for (const v of values) {
        p.writeMessage(
          4,
          (_: null, q: Pbf) => {
            if (typeof v === 'string') q.writeStringField(1, v);
            else q.writeDoubleField(3, v);
          },
          null
        );
      }
      p.writeVarintField(5, extent);
    },
    null
  );
  return pbf.finish();
}
