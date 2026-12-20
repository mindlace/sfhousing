import { describe, expect, it } from 'vitest';
import {
  MESH_VERTEX_BYTES,
  encodeMeshTile,
  type MeshTile,
  type MeshTileLot
} from '../../data/mesh-tile';
import { tileMeshFromMeshTile } from './mesh-tile';
import { transferables } from './worker-core';

function lot(
  key: string,
  parcelId: string | null,
  firstVertex: number,
  vertexCount: number
): MeshTileLot {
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
    pieces: [{ firstVertex, vertexCount, groundM: 12.5, groundMinM: null }]
  };
}

/**
 * GPU vertices whose lot is `lots[i]` for vertex i: x, y, z and gradient from the seed, bytes 8
 * to 10 zero as the codec requires.
 */
function vertexBytes(lots: number[], seed: number): Uint8Array {
  const bytes = new Uint8Array(lots.length * MESH_VERTEX_BYTES);
  const view = new DataView(bytes.buffer);
  lots.forEach((lotIndex, i) => {
    const at = i * MESH_VERTEX_BYTES;
    view.setInt16(at, seed * 100 - i * 37, true);
    view.setInt16(at + 2, seed * 50 + i * 13, true);
    view.setUint16(at + 4, seed + i * 9, true);
    view.setUint16(at + 6, lotIndex, true);
    view.setUint8(at + 11, (seed * 3 + i * 40) & 255);
  });
  return bytes;
}

const sample: MeshTile = {
  z: 15,
  x: 5241,
  y: 12663,
  extent: 8192,
  parts: [
    {
      vertices: vertexBytes([0, 0, 0, 1, 1, 1], 1),
      indices: new Uint16Array([0, 1, 2, 3, 4, 5]),
      lots: [lot('3512014', '3512014', 0, 3), lot('~15/5241/12663/0', null, 3, 3)]
    },
    {
      vertices: vertexBytes([0, 0, 0], 9),
      indices: new Uint16Array([0, 1, 2]),
      lots: [lot('0001/002', '0001002', 0, 3)]
    }
  ]
};

describe('tileMeshFromMeshTile', () => {
  it("hands the codec's parts to the layer as TileMeshData", () => {
    const d = tileMeshFromMeshTile(encodeMeshTile(sample), { z: 15, x: 5241, y: 12663 });
    expect({ z: d.z, x: d.x, y: d.y, extent: d.extent }).toEqual({
      z: 15,
      x: 5241,
      y: 12663,
      extent: 8192
    });
    expect(d.parts).toHaveLength(2);
    d.parts.forEach((p, i) => {
      expect(p.vertices).toBeInstanceOf(ArrayBuffer);
      expect(new Uint8Array(p.vertices)).toEqual(sample.parts[i].vertices);
      expect(Array.from(p.indices)).toEqual(Array.from(sample.parts[i].indices));
      expect(p.indices).toBeInstanceOf(Uint16Array);
    });
    expect(d.parts[0].lots[0]).not.toHaveProperty('pieces');
    expect(d.parts[0].lots).toEqual([
      {
        key: '3512014',
        parcelId: '3512014',
        cx: 12.25,
        cy: -3.5,
        heightM: 14.5,
        hs: 3,
        boxes: [
          [14.5, 0],
          [6, 2.5]
        ]
      },
      {
        key: '~15/5241/12663/0',
        parcelId: null,
        cx: 12.25,
        cy: -3.5,
        heightM: 14.5,
        hs: null,
        boxes: [
          [14.5, 0],
          [6, 2.5]
        ]
      }
    ]);
    // Every part's triangles, not only the first's.
    expect(d.triangles).toBe(sample.parts.reduce((n, p) => n + p.indices.length / 3, 0));
    expect(d.triangles).toBe(3);
  });

  it('gives every part buffers of its own, so the transfer list holds no buffer twice', () => {
    const d = tileMeshFromMeshTile(encodeMeshTile(sample), { z: 15, x: 5241, y: 12663 });
    const list = transferables(d);
    expect(list).toHaveLength(4);
    expect(new Set(list).size).toBe(4);
    for (const p of d.parts) {
      expect(p.indices.byteOffset).toBe(0);
      expect(p.indices.buffer.byteLength).toBe(p.indices.byteLength);
    }
    expect(d.parts[0].vertices.byteLength).toBe(sample.parts[0].vertices.byteLength);
  });

  it('refuses a tile that is not the one asked for', () => {
    expect(() => tileMeshFromMeshTile(encodeMeshTile(sample), { z: 15, x: 1, y: 1 })).toThrow(
      /mesh tile: /
    );
    expect(() =>
      tileMeshFromMeshTile(encodeMeshTile(sample), { z: 14, x: 5241, y: 12663 })
    ).toThrow(/mesh tile: /);
  });

  it('throws the codec error for a malformed tile', () => {
    const bytes = encodeMeshTile(sample);
    expect(() => tileMeshFromMeshTile(bytes.slice(0, 40), { z: 15, x: 5241, y: 12663 })).toThrow(
      /mesh tile: truncated/
    );
    const bad = bytes.slice();
    bad[0] = 0;
    expect(() => tileMeshFromMeshTile(bad, { z: 15, x: 5241, y: 12663 })).toThrow(
      /mesh tile: bad magic/
    );
  });
});
