import { fromFrame, toFrame } from '../geom/frame';
import type { Lot } from '../population/types';
import type { ModelMesh } from './types';

/** The slab mesher lives in src/lib/solids/union-mesh.ts, its units the massing judge's metres. */
export {
  earcutTriangles,
  meshOfPrisms,
  meshOfPrismsChecked,
  meshOfPrismsUsing,
  MeshWeldError,
  MESH_TOLERANCE_M,
  type EdgeUse,
  type MeshOptions,
  type Triangulator
} from '../../src/lib/solids/union-mesh';

/** The lot's frame turned into east and north about its label point, a rotation with no mirror. */
function mapped(
  mesh: ModelMesh,
  mapPoint: (x: number, y: number) => [number, number],
  mapDirection: (x: number, y: number) => [number, number]
): ModelMesh {
  const positions = new Float32Array(mesh.positions.length);
  const normals = new Float32Array(mesh.normals.length);
  for (let k = 0; k < positions.length; k += 3) {
    [positions[k], positions[k + 1]] = mapPoint(mesh.positions[k], mesh.positions[k + 1]);
    positions[k + 2] = mesh.positions[k + 2];
    [normals[k], normals[k + 1]] = mapDirection(mesh.normals[k], mesh.normals[k + 1]);
    normals[k + 2] = mesh.normals[k + 2];
  }
  return { positions, normals, indices: mesh.indices };
}

/**
 * Lot frame (metres from the lot's origin, along its front and into it) to model space: x east,
 * y north, z up, origin the lot's label point.
 */
export function toModelSpace(mesh: ModelMesh, lot: Lot): ModelMesh {
  const [labelX, labelY] = lot.label7131;
  const { u, v } = lot.frame;
  return mapped(
    mesh,
    (x, y) => {
      const [east, north] = fromFrame(lot.frame, [x, y]);
      return [east - labelX, north - labelY];
    },
    (x, y) => [x * u[0] + y * v[0], x * u[1] + y * v[1]]
  );
}

/** The inverse of `toModelSpace`. */
export function toLotFrame(mesh: ModelMesh, lot: Lot): ModelMesh {
  const [labelX, labelY] = lot.label7131;
  const { u, v } = lot.frame;
  return mapped(
    mesh,
    (x, y) => toFrame(lot.frame, [x + labelX, y + labelY]),
    (x, y) => [x * u[0] + y * u[1], x * v[0] + y * v[1]]
  );
}

export const triangleCount = (mesh: ModelMesh): number => mesh.indices.length / 3;
