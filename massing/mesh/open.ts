import { MESH_TOLERANCE_M, type EdgeUse } from './make';
import type { ModelMesh } from './types';

const keyOf = (mesh: ModelMesh, vertex: number): string =>
  [0, 1, 2].map((k) => Math.round(mesh.positions[vertex * 3 + k] / MESH_TOLERANCE_M)).join(',');

/**
 * How a finished mesh's edges are used, corners welded by position within the maker's tolerance:
 * `open` counts the edges with more triangles running one way along them than the other (gaps),
 * `pinched` the closed edges used four times or more. The same reading `meshOfPrismsChecked`
 * gives, for a mesh a strategy made by other means.
 */
export function edgeUseOfMesh(mesh: ModelMesh): EdgeUse {
  const uses = new Map<string, [number, number]>();
  for (let t = 0; t < mesh.indices.length; t += 3)
    for (let c = 0; c < 3; c++) {
      const a = keyOf(mesh, mesh.indices[t + c]);
      const b = keyOf(mesh, mesh.indices[t + ((c + 1) % 3)]);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      const counts = uses.get(edge) ?? [0, 0];
      counts[a < b ? 0 : 1]++;
      uses.set(edge, counts);
    }
  const all = [...uses.values()];
  return {
    open: all.filter(([forward, back]) => forward !== back).length,
    pinched: all.filter(([forward, back]) => forward === back && forward > 1).length
  };
}
