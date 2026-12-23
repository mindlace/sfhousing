// The city's existing buildings as the mesh layer stands them, read from a dataset's own files:
// ground.bin and mesh-tiles.pmtiles (ground-check.bench.ts).
import { FetchSource, PMTiles } from 'pmtiles';
import { inflateRawBody } from '../../src/lib/data/column-file';
import { decodeGround, type GroundGrid } from '../../src/lib/data/ground-codec';
import type { Manifest } from '../../src/lib/data/manifest';
import { gridTileOf, lngLatToGrid } from '../../src/lib/data/mesh-grid';
import { decodeMeshTile, MESH_VERTEX_BYTES } from '../../src/lib/data/mesh-tile';
import { WALL_FOOT_M } from '../../src/lib/map/ground/stand';
import { readGroundBits, tileToLngLat } from '../../src/lib/map/mesh/ground-bits';
import { tileMeshFromMeshTile } from '../../src/lib/map/mesh/mesh-tile';

type LngLat = [number, number];
const MESH_ZOOM = 15;

/** A building piece as the mesh layer stands it. */
export interface Piece {
  parcelId: string | null;
  center: LngLat;
  groundMinM: number;
  /** Its feet: each place once, the level its wall ends at. */
  feet: { at: LngLat; levelM: number }[];
  /** Vertices at height 0 that a roof runs down to: not feet. */
  roofCorners: number;
  /** Nine numbers a triangle: lng, lat, height. */
  triangles: Float64Array;
}

export interface City {
  grid: GroundGrid;
  pieces: Piece[];
}
/** Read once a worker. */
let city: Promise<City> | null = null;

export function readCity(baseURL: string, dataset: string): Promise<City> {
  return (city ??= (async () => {
    const get = async (path: string) => {
      const res = await fetch(new URL(path, baseURL));
      if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
      return res;
    };
    const manifest = (await (await get(`/data/${dataset}/manifest.json`)).json()) as Manifest;
    const grid = decodeGround(await inflateRawBody((await get(manifest.ground!)).body!));
    const archive = new PMTiles(new FetchSource(new URL(manifest.meshTiles!, baseURL).href));
    const { minLon, minLat, maxLon, maxLat } = await archive.getHeader();
    const [west, north] = gridTileOf(...lngLatToGrid(minLon, maxLat), MESH_ZOOM);
    const [east, south] = gridTileOf(...lngLatToGrid(maxLon, minLat), MESH_ZOOM);
    const pieces: Piece[] = [];
    for (let y = north; y <= south; y++)
      for (let x = west; x <= east; x++) {
        const tile = await archive.getZxy(MESH_ZOOM, x, y);
        if (tile) pieces.push(...piecesOf(new Uint8Array(tile.data), x, y, grid));
      }
    return { grid, pieces };
  })());
}

function piecesOf(bytes: Uint8Array, x: number, y: number, grid: GroundGrid): Piece[] {
  const ref = { z: MESH_ZOOM, x, y };
  const stored = decodeMeshTile(bytes);
  const stood = tileMeshFromMeshTile(bytes, ref, grid);
  return stored.parts.flatMap((part, p) => {
    const { vertices, indices } = stood.parts[p];
    const dv = new DataView(vertices);
    const count = dv.byteLength / MESH_VERTEX_BYTES;
    const places: LngLat[] = [];
    const levels = new Float64Array(count);
    for (let v = 0; v < count; v++) {
      const at = v * MESH_VERTEX_BYTES;
      places.push(
        tileToLngLat(ref, stood.extent, dv.getInt16(at, true), dv.getInt16(at + 2, true))
      );
      levels[v] = readGroundBits(dv, at).standM + dv.getUint16(at + 4, true) / 10;
    }
    const owner = new Int32Array(count).fill(-1);
    const pieces = part.lots.flatMap((lot) =>
      lot.pieces.map((piece) => ({ parcelId: lot.parcelId, piece }))
    );
    pieces.forEach(({ piece }, i) =>
      owner.fill(i, piece.firstVertex, piece.firstVertex + piece.vertexCount)
    );
    const triangles: number[][] = pieces.map(() => []);
    for (const v of indices) triangles[owner[v]].push(...places[v], levels[v]);
    return pieces.map(({ parcelId, piece }, i): Piece => {
      const footM = piece.groundMinM! - WALL_FOOT_M;
      const feet = new Map<string, Piece['feet'][number]>();
      let roofCorners = 0;
      const center: LngLat = [0, 0];
      for (let v = piece.firstVertex; v < piece.firstVertex + piece.vertexCount; v++) {
        center[0] += places[v][0] / piece.vertexCount;
        center[1] += places[v][1] / piece.vertexCount;
        if (dv.getUint16(v * MESH_VERTEX_BYTES + 4, true) !== 0) continue;
        // the bits hold a decimetre; a roof's corner stands at the ground, not under it
        if (levels[v] > footM + 0.11) roofCorners++;
        else feet.set(String(places[v]), { at: places[v], levelM: levels[v] });
      }
      return {
        parcelId,
        center,
        groundMinM: piece.groundMinM!,
        feet: [...feet.values()],
        roofCorners,
        triangles: Float64Array.from(triangles[i])
      };
    });
  });
}
