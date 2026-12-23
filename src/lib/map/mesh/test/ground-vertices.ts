// Test only: a tile's vertices with their ground bits read, and a ground file's body.
import { encodeGround, type GroundGrid } from '$lib/data/ground-codec';
import {
  encodeMeshTile,
  meshTileExtent,
  type MeshTileLot,
  type MeshTilePart,
  type TowerKind
} from '$lib/data/mesh-tile';
import { meshFeatures } from '../build';
import { readGroundBits } from '../ground-bits';
import { STRIDE, type MeshFeature, type MeshPart, type TileRef } from '../types';

export interface GroundVertex {
  x: number;
  y: number;
  /** Metres above the building's ground. */
  z: number;
  lot: number;
  standM: number;
  groundM: number;
}

export function groundVertices(part: MeshPart): GroundVertex[] {
  const dv = new DataView(part.vertices);
  return Array.from({ length: part.vertices.byteLength / STRIDE }, (_, v) => ({
    x: dv.getInt16(v * STRIDE, true),
    y: dv.getInt16(v * STRIDE + 2, true),
    z: dv.getUint16(v * STRIDE + 4, true) / 10,
    lot: dv.getUint16(v * STRIDE + 6, true),
    ...readGroundBits(dv, v * STRIDE)
  }));
}

/** Whether bytes 8 to 10 of every vertex are zero. */
export const noGroundBits = (part: MeshPart): boolean =>
  new Uint8Array(part.vertices).every((b, i) => i % STRIDE < 8 || i % STRIDE > 10 || b === 0);

/** A lng/lat ring in a tile's units, whole. */
export function ringInTile(ring: number[][], t: TileRef, extent: number) {
  const n = 2 ** t.z;
  return ring.map(([lng, lat]) => ({
    x: Math.round((((lng + 180) / 360) * n - t.x) * extent),
    y: Math.round(
      ((0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)) * n - t.y) * extent
    )
  }));
}

/** One building as a feature of a tile: its rings in lng/lat, its stored ground or none. */
export function featureIn(
  t: TileRef,
  extent: number,
  key: string,
  rings: number[][][],
  o: Partial<MeshFeature> = {}
): MeshFeature {
  const polygon = rings.map((ring) => ringInTile(ring, t, extent));
  const xs = polygon[0].map((p) => p.x);
  const ys = polygon[0].map((p) => p.y);
  return {
    key,
    parcelId: key,
    heightM: 20,
    baseM: 0,
    hs: null,
    groundM: null,
    groundMinM: null,
    polygons: [polygon],
    bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    ...o
  };
}

/** A feature, or with a kind one of a tower's two shapes. */
export type TowerFeature = MeshFeature & { kind?: TowerKind };

/**
 * The features as an encoded mesh tile, one piece a lot; a lot's ground is its first feature's.
 * Those of each kind are parts of their own, a lot's row the same in each, as the pipeline packs
 * them.
 */
export function meshTileOf(t: TileRef, features: TowerFeature[]): Uint8Array<ArrayBuffer> {
  const whole = meshFeatures(features.filter((f) => f.kind !== 'detailed'));
  const rows = new Map(whole.flatMap((part) => part.lots.map((lot) => [lot.key, lot])));
  const parts = ([undefined, 'plain', 'detailed'] as const).flatMap((kind) =>
    partsOfKind(
      features.filter((f) => f.kind === kind),
      kind
    ).map((part) => ({
      ...part,
      lots: part.lots.map((lot) => ({ ...lot, ...rows.get(lot.key) }))
    }))
  );
  return encodeMeshTile({ ...t, extent: meshTileExtent(t.z), parts }).slice();
}

function partsOfKind(features: MeshFeature[], kind: TowerKind | undefined): MeshTilePart[] {
  return meshFeatures(features).map((part) => {
    const vertices = groundVertices(part);
    let firstVertex = 0;
    const lots = part.lots.map((lot, i): MeshTileLot => {
      const vertexCount = vertices.filter((v) => v.lot === i).length;
      const { groundM, groundMinM } = features.find((f) => f.key === lot.key)!;
      const piece = { firstVertex, vertexCount, groundM, groundMinM };
      firstVertex += vertexCount;
      return { ...lot, pieces: [piece] };
    });
    // every normal up: no program reads them yet
    const normals = new Int8Array(vertices.length * 4).map((_, i) => (i % 4 === 2 ? 127 : 0));
    return {
      vertices: new Uint8Array(part.vertices),
      indices: part.indices,
      lots,
      ...(kind && { kind, normals })
    };
  });
}

/** `ground.bin` as it is served: the codec's bytes, raw-deflated. */
export async function groundBody(g: GroundGrid): Promise<ArrayBuffer> {
  const bytes = new Blob([encodeGround(g).slice()]).stream();
  return new Response(bytes.pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
}
