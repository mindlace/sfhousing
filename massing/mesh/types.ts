/**
 * The shape of `ModelMesh` in src/lib/map/mesh/lot-control.ts: a triangle list with one normal per
 * vertex. Copied here, not imported, so massing/ stays apart from src/.
 */
export interface ModelMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array | Uint32Array;
}
