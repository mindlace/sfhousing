import { describe, expect, it } from 'vitest';
import {
  MeshTileError,
  decodeMeshTile,
  encodeMeshTile,
  gridTileOf,
  int16Coordinate,
  lngLatToGrid,
  meshTileExtent,
  type MeshTile,
  type MeshTileLot
} from './mesh-tile';

function vertexBytes(count: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(count * 12);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7 + seed) & 255;
  return bytes;
}

function lot(key: string, parcelId: string | null, vertexCount: number): MeshTileLot {
  return {
    key,
    parcelId,
    cx: 12.25,
    cy: -3.5,
    heightM: 14.5,
    hs: parcelId === null ? null : 3,
    boxes: [
      [14.5, 0],
      [6, 2.5]
    ],
    pieces: [{ firstVertex: 0, vertexCount, groundM: 12.5, groundMinM: null }]
  };
}

function sampleTile(opts: { negativeX?: number; overX?: number } = {}): MeshTile {
  const first = vertexBytes(6, 1);
  const view = new DataView(first.buffer);
  view.setInt16(0, opts.negativeX ?? 100, true);
  view.setInt16(12, opts.overX ?? 200, true);
  return {
    z: 15,
    x: 5242,
    y: 12663,
    extent: 8192,
    parts: [
      {
        vertices: first,
        indices: new Uint16Array([0, 1, 2, 3, 4, 5]),
        lots: [lot('3512/001', '3512001', 6), lot('~15/5242/12663/0', null, 6)]
      },
      {
        vertices: vertexBytes(3, 9),
        indices: new Uint16Array([0, 1, 2]),
        lots: [lot('0001/002', '0001002', 3)]
      }
    ]
  };
}

function tileWithVertices(count: number): MeshTile {
  const indices = count > 65_536 ? new Uint32Array([0, 1, count - 1]) : new Uint16Array([0, 1, 2]);
  return {
    z: 14,
    x: 1,
    y: 2,
    extent: 16384,
    parts: [{ vertices: vertexBytes(count, 3), indices, lots: [lot('a', 'a', count)] }]
  };
}

function withVersion(bytes: Uint8Array, version: number): Uint8Array {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint16(4, version, true);
  return copy;
}

describe('mesh tile codec', () => {
  it('round-trips two parts with a lot on no parcel and coordinates past the edge', () => {
    const t = sampleTile({ negativeX: -120, overX: 8300 });
    expect(decodeMeshTile(encodeMeshTile(t))).toEqual(t);
  });

  it('uses 32-bit indices from 70,000 vertices and 16-bit at 65,535', () => {
    expect(
      decodeMeshTile(encodeMeshTile(tileWithVertices(70_000))).parts[0].indices
    ).toBeInstanceOf(Uint32Array);
    expect(
      decodeMeshTile(encodeMeshTile(tileWithVertices(65_535))).parts[0].indices
    ).toBeInstanceOf(Uint16Array);
  });

  it('switches index width between 65,536 and 65,537 vertices', () => {
    expect(
      decodeMeshTile(encodeMeshTile(tileWithVertices(65_536))).parts[0].indices
    ).toBeInstanceOf(Uint16Array);
    expect(
      decodeMeshTile(encodeMeshTile(tileWithVertices(65_537))).parts[0].indices
    ).toBeInstanceOf(Uint32Array);
  });

  it('rounds a lot centre to 2 decimals', () => {
    const t = sampleTile();
    t.parts[0].lots[0].cx = 12.3456;
    t.parts[0].lots[0].cy = -3.5049;
    const lots = decodeMeshTile(encodeMeshTile(t)).parts[0].lots;
    expect([lots[0].cx, lots[0].cy]).toEqual([12.35, -3.5]);
  });

  it('refuses a vertex coordinate outside int16 and names the lot', () => {
    expect(int16Coordinate('3512/001', -32768.4)).toBe(-32768);
    expect(() => int16Coordinate('3512/001', 40_000)).toThrow(MeshTileError);
    expect(() => int16Coordinate('3512/001', 40_000)).toThrow(/^mesh tile: .*3512\/001/);
    expect(() => int16Coordinate('x', Number.NaN)).toThrow(/^mesh tile: /);
  });

  it('names what is wrong', () => {
    expect(() => decodeMeshTile(new Uint8Array(8))).toThrow(/^mesh tile: /);
    expect(() => decodeMeshTile(withVersion(encodeMeshTile(sampleTile()), 2))).toThrow(/version 2/);
    expect(() => decodeMeshTile(encodeMeshTile(sampleTile()).slice(0, 40))).toThrow(/truncated/);
  });

  it('is byte-deterministic', () => {
    expect(encodeMeshTile(sampleTile())).toEqual(encodeMeshTile(sampleTile()));
  });
});

describe('mesh tile grid', () => {
  it('puts z14 and z15 on one grid', () => {
    expect([meshTileExtent(14), meshTileExtent(15)]).toEqual([16384, 8192]);
    const [gx, gy] = lngLatToGrid(-122.401, 37.789);
    const [x15, y15] = gridTileOf(gx, gy, 15);
    expect(gridTileOf(gx, gy, 14)).toEqual([x15 >> 1, y15 >> 1]);
    expect(lngLatToGrid(-180, 85.0511287798066).map(Math.round)).toEqual([0, 0]);
  });

  it('refuses a zoom with no tiles', () => {
    expect(() => meshTileExtent(13)).toThrow(/^mesh tile: /);
  });
});
