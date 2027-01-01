// The z14 and z15 mesh tiles of one z14 tile's pieces, packed, decoded again and held to the
// artifact's rows. It reads nothing but the object it is given, so that the result can be kept
// (kept.ts). A house with a front is not in that object: with fronts nothing is kept.
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  MAX_PART_VERTICES,
  MESH_TILE_OVERHANG,
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  type MeshTile
} from '../../src/lib/data/mesh-tile';
import {
  checkTilePieces,
  countDropped,
  countModelledFlaws,
  countPieceFlaws,
  pieceOverhang,
  piecesWithoutTile
} from '../steps/mesh-tile-checks';
import type { ArtifactPieceRow } from '../steps/mesh-tiles';
import { meshTilesFromPieces } from './mesh-tile-pack';
import { packMesh, unpackMesh, type PackedMesh } from './solids/blob';

/** What `keptCodeHash` starts from. */
export const NEAR_TILES_WORK_CODE = ['pipeline/lib/mesh-tile-work.ts'];

/** Kept results made again in each run: one may hold 20,000 pieces. */
export const NEAR_TILES_SAMPLE = 2;

const GZIP_LEVEL = 9;
export const zipTile = (encoded: Uint8Array): Uint8Array =>
  new Uint8Array(gzipSync(encoded, { level: GZIP_LEVEL }));
export const unzipTile = (data: Uint8Array): MeshTile =>
  decodeMeshTile(new Uint8Array(gunzipSync(data)));

/** A row as JSON holds it, without a front. */
export type PackedPieceRow = Omit<ArtifactPieceRow, 'mesh' | 'house'> & { mesh: PackedMesh };

export function packRow({ house, mesh, ...row }: ArtifactPieceRow): PackedPieceRow {
  if (house) throw new Error(`${row.bid}: the near tiles of a house with a front are not kept`);
  return { ...row, mesh: packMesh(mesh) };
}
const unpackRow = ({ mesh, ...row }: PackedPieceRow): ArtifactPieceRow => ({
  ...row,
  mesh: unpackMesh(mesh)
});

interface NearTile {
  z: number;
  x: number;
  y: number;
  /** Whether a part of it holds towers. */
  hasTower: boolean;
}

/** What the near tiles of one z14 tile add to the build's counts. */
export interface NearTilesFound {
  /** By the names of the build's counts, each to be added up over the z14 tiles. */
  counts: Record<string, number>;
  maxOverhang: number;
  /** One line a piece or lot row that a decoded tile does not hold as the artifact does. */
  problems: string[];
}

/** The counts of `NearTilesFound`, at nothing. */
export const noNearCounts = (): Record<string, number> => ({
  'solids.pieces.open': 0,
  'solids.pieces.over_cap': 0,
  'solids.pieces.fallback_open': 0,
  'solids.pieces.fallback_over_cap': 0,
  'solids.modelled.open': 0,
  'mesh_tiles.triangles_degenerate': 0,
  'mesh_tiles.pieces.emptied': 0,
  'mesh_tiles.z14': 0,
  'mesh_tiles.z15': 0,
  'mesh_tiles.triangles_no_ground': 0,
  'mesh_tiles.vertices': 0,
  'mesh_tiles.parts_32bit': 0,
  'mesh_tiles.pieces.mismatched': 0,
  'mesh_tiles.lots.row_differs': 0,
  'mesh_tiles.triangles.normal_differs': 0,
  'mesh_tiles.over_overhang': 0
});

/**
 * The z14 and z15 tiles of `rows`, all the pieces of one z14 tile in artifact order, and as a
 * reader decodes them, each held to the rows.
 */
export function nearTilesOf(rows: ArtifactPieceRow[]): NearTilesFound & {
  tiles: (NearTile & { data: Uint8Array })[];
  decoded: MeshTile[];
} {
  const counts = noNearCounts();
  const problems: string[] = [];
  let maxOverhang = 0;
  for (const p of rows) {
    countPieceFlaws(counts, p);
    countModelledFlaws(counts, p);
    countDropped(counts, p);
    const reach = pieceOverhang(p);
    maxOverhang = Math.max(maxOverhang, reach);
    if (reach > MESH_TILE_OVERHANG) counts['mesh_tiles.over_overhang']++;
  }
  const decoded: MeshTile[] = [];
  const tiles = meshTilesFromPieces(rows).map((tile) => {
    const { z, x, y } = tile;
    const encoded = encodeMeshTile(tile);
    const read = decodeMeshTile(encoded);
    decoded.push(read);
    const check = checkTilePieces(read, rows);
    counts['mesh_tiles.pieces.mismatched'] += check.mismatched;
    counts['mesh_tiles.lots.row_differs'] += check.rowsDiffer;
    problems.push(...check.problems);
    counts[`mesh_tiles.z${z}`]++;
    if (z === 15) {
      counts['mesh_tiles.triangles.normal_differs'] += check.normalDiffers;
      for (const part of tile.parts) {
        const vertices = part.vertices.length / MESH_VERTEX_BYTES;
        if (vertices > MAX_PART_VERTICES) counts['mesh_tiles.parts_32bit']++;
        counts['mesh_tiles.triangles_no_ground'] += part.indices.length / 3;
        counts['mesh_tiles.vertices'] += vertices;
      }
    }
    // a front's part stores normals too
    const hasTower = read.parts.some((part) => part.normals && !part.walls);
    return { z, x, y, hasTower, data: zipTile(encoded) };
  });
  const lost = piecesWithoutTile(decoded, rows);
  counts['mesh_tiles.pieces.mismatched'] += lost.length;
  problems.push(...lost);
  return { counts, maxOverhang, problems, tiles, decoded };
}

export interface NearTilesInput {
  /** The z14 tile. */
  parent: [x: number, y: number];
  /** Its pieces, in artifact order. */
  rows: PackedPieceRow[];
}

export interface NearTilesResult extends NearTilesFound {
  /** `data`: the tile gzipped, as base64. */
  tiles: (NearTile & { data: string })[];
}

export function nearTilesWork({ rows }: NearTilesInput): NearTilesResult {
  const { tiles, decoded: _, ...found } = nearTilesOf(rows.map(unpackRow));
  return {
    ...found,
    tiles: tiles.map((t) => ({ ...t, data: Buffer.from(t.data).toString('base64') }))
  };
}
