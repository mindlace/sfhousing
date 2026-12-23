// A shape's solids as one mesh: joined into one closed solid with manifold-3d, or, for a landmark
// that is not joined, set side by side. Pipeline only: nothing under src/ imports the library.
import Module from 'manifold-3d';
import type { LocalMesh } from './solids.js';

type Library = Awaited<ReturnType<typeof Module>>;
type Solid = InstanceType<Library['Manifold']>;

let library: Promise<Library> | undefined;

/** The library, loaded at the first join. */
function loadLibrary(): Promise<Library> {
  library ??= Module().then((wasm) => {
    wasm.setup();
    return wasm;
  });
  return library;
}

/** What to add to each solid's curved groups, so that no two solids share one. */
function groupStarts(solids: readonly LocalMesh[]): number[] {
  let next = 0;
  return solids.map((solid) => {
    const start = next;
    next += solid.groups.reduce((most, group) => Math.max(most, group), 0);
    return start;
  });
}

const groupIn = (group: number, start: number): number => (group ? start + group : 0);

/**
 * The solids joined into one closed mesh, their hidden faces gone. A triangle keeps the curved
 * group of the one it was cut from, numbered on from solid to solid. Nothing is cleaned: a flat
 * face keeps the corners the cuts gave it. Throws when the library cannot join them.
 */
export async function joinSolids(solids: LocalMesh[]): Promise<LocalMesh> {
  if (!solids.length) throw new Error('no solids to join');
  const wasm = await loadLibrary();
  const firstId = wasm.Manifold.reserveIDs(solids.length);
  const owned: Solid[] = [];
  try {
    for (const [i, { positions, indices }] of solids.entries()) {
      const mesh = new wasm.Mesh64({
        numProp: 3,
        vertProperties: positions,
        triVerts: indices,
        runIndex: Uint32Array.from([0, indices.length]),
        runOriginalID: Uint32Array.from([firstId + i]),
        // a face of its own for each triangle: the join gives it back as the triangle's number
        faceID: Uint32Array.from({ length: indices.length / 3 }, (_, t) => t)
      });
      owned.push(new wasm.Manifold(mesh));
    }
    const joined = wasm.Manifold.union(owned);
    owned.push(joined);
    if (joined.status() !== 'NoError' || joined.isEmpty())
      throw new Error(`the solids do not join: ${joined.status()}`);
    const out = joined.getMesh64();
    const starts = groupStarts(solids);
    const groups = new Uint32Array(out.triVerts.length / 3);
    for (let run = 0; run < out.runOriginalID.length; run++) {
      const of = out.runOriginalID[run] - firstId;
      for (let t = out.runIndex[run] / 3; t < out.runIndex[run + 1] / 3; t++)
        groups[t] = groupIn(solids[of].groups[out.faceID[t]], starts[of]);
    }
    return {
      positions: Float64Array.from(out.vertProperties),
      indices: Uint32Array.from(out.triVerts),
      groups
    };
  } finally {
    // the library's solids live in its own memory until deleted
    for (const solid of owned) solid.delete();
  }
}

/** The solids as they are in one mesh, overlaps and all, their curved groups kept apart. */
export function concatSolids(solids: LocalMesh[]): LocalMesh {
  const starts = groupStarts(solids);
  let corners = 0;
  const firstCorner = solids.map(({ positions }) => {
    const first = corners;
    corners += positions.length / 3;
    return first;
  });
  return {
    positions: Float64Array.from(solids.flatMap((s) => [...s.positions])),
    indices: Uint32Array.from(
      solids.flatMap((s, i) => [...s.indices].map((v) => v + firstCorner[i]))
    ),
    groups: Uint32Array.from(
      solids.flatMap((s, i) => [...s.groups].map((g) => groupIn(g, starts[i])))
    )
  };
}

/** The mesh's edges that no triangle meets from the other side. */
export function openEdgeCount({ indices }: LocalMesh): number {
  const balance = new Map<string, number>();
  for (let t = 0; t < indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const [from, to] = [indices[t + k], indices[t + ((k + 1) % 3)]];
      const [edge, step] = from < to ? [`${from},${to}`, 1] : [`${to},${from}`, -1];
      balance.set(edge, (balance.get(edge) ?? 0) + step);
    }
  return [...balance.values()].reduce((sum, v) => sum + Math.abs(v), 0);
}
