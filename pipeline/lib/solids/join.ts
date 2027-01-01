// A building's plain shape and what the hand-made models make of it, as the artifact has them.
import { solidTriangles } from '../../../src/lib/solids/piece.js';
import { withTowers, type Towers } from '../towers/draw.js';
import { EMPTY_MESH } from '../towers/pieces.js';
import type { ArtifactBuilding, ArtifactPiece } from './assemble.js';
import { unpackMesh } from './blob.js';
import { unpackPieces, type TodayResult } from './today.js';

/** The rows that `assembleBuildings` gives of the building with the models in place. */
export function joinBuilding(
  bid: string,
  today: TodayResult,
  towers: Pick<Towers, 'drawn' | 'audits' | 'replaced' | 'parts'>
): { pieces: ArtifactPiece[]; building: ArtifactBuilding } {
  const pieces = withTowers(unpackPieces(today), towers);
  const model = towers.audits.get(bid) ?? null;
  // a replaced building has no shape of its own, and a modelled one its whole shape
  const other = towers.replaced.has(bid) ? EMPTY_MESH : (model?.mesh ?? null);
  const mesh = other ?? unpackMesh(today.building.mesh);
  const building: ArtifactBuilding = {
    ...today.building,
    method: model?.mesh ? 'modelled' : today.building.method,
    model,
    piecesFallback: pieces.filter((p) => p.fallback !== null).length,
    triangles: solidTriangles(mesh),
    pieceTriangles: pieces.reduce((sum, p) => sum + solidTriangles(p.mesh), 0),
    mesh
  };
  return { pieces, building };
}
