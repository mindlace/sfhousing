// A roof fit cut to one render piece's plan with manifold-3d: the fit as a solid, intersected with
// the piece's region extruded through the fit's height. Pipeline only: nothing under src/ imports
// this or the library.
import Module from 'manifold-3d';
import type { LocalFit } from './fitted';

/**
 * The fit cut to a region: rings in grid steps in the fit's frame (its x0, y0; y south), as clipper
 * gives a region (outers counter-clockwise, holes clockwise by the shoelace on x, y south); null
 * when the intersection is empty or the library reports an error.
 */
export type Cutter = (fit: LocalFit, region: [number, number][][]) => LocalFit | null;

/**
 * The manifold-3d release the cut is made with, as package.json pins it (a test holds them
 * equal): a bump edits this file, so the solids code hash moves with it.
 */
export const MANIFOLD_VERSION = '4.0.0';

const WALL = 0;
/** Decimetres the cutting prism reaches below the fit's lowest corner and above its highest. */
const MARGIN_DM = 10;

/**
 * Loads the library once and gives the cutter. The fit's solid is made from its corners welded by
 * position, in (x, −y, z): turning y north keeps a fit's triangles wound outward, as the library
 * reads them. The cutter is the region's cross-section extruded from below the fit's lowest z to
 * above its highest. A triangle of the result keeps its fit triangle's surface; the cut's new faces
 * are walls. The result's corners are not rounded: `snapFit` puts them on the grid. Only the
 * library's own error (`ManifoldError`) gives null; any other exception is thrown on and stops the
 * run, because after a wasm abort the module's state cannot be trusted for the next cut.
 */
export async function createCutter(): Promise<Cutter> {
  const wasm = await Module();
  wasm.setup();
  const { CrossSection, Manifold, Mesh64 } = wasm;
  const fitId = Manifold.reserveIDs(1);

  return (fit, region) => {
    // the fit's corners welded by position
    const index = new Map<string, number>();
    const welded = new Uint32Array(fit.zDm.length);
    const positions: number[] = [];
    let [minZ, maxZ] = [Infinity, -Infinity];
    for (let v = 0; v < fit.zDm.length; v++) {
      const key = `${fit.x[v]},${fit.y[v]},${fit.zDm[v]}`;
      let at = index.get(key);
      if (at === undefined) {
        at = positions.length / 3;
        index.set(key, at);
        positions.push(fit.x[v], -fit.y[v], fit.zDm[v]);
      }
      welded[v] = at;
      minZ = Math.min(minZ, fit.zDm[v]);
      maxZ = Math.max(maxZ, fit.zDm[v]);
    }
    const triangles = fit.indices.length / 3;
    const rings = region
      .filter((ring) => ring.length >= 3)
      .map((ring) => ring.map(([x, y]): [number, number] => [x, -y]).reverse());
    if (triangles === 0 || rings.length === 0) return null;

    // the library's solids and sections live in the wasm heap until deleted
    const owned: { delete(): void }[] = [];
    const keep = <T extends { delete(): void }>(o: T): T => {
      owned.push(o);
      return o;
    };
    try {
      const mesh = new Mesh64({
        numProp: 3,
        vertProperties: Float64Array.from(positions),
        triVerts: Uint32Array.from(fit.indices, (v) => welded[v]),
        runIndex: Uint32Array.from([0, 3 * triangles]),
        runOriginalID: Uint32Array.from([fitId]),
        faceID: Uint32Array.from({ length: triangles }, (_, t) => t)
      });
      const solid = keep(new Manifold(mesh));
      const section = keep(new CrossSection(rings));
      const prism = keep(Manifold.extrude(section, maxZ - minZ + 2 * MARGIN_DM));
      const placed = keep(prism.translate([0, 0, minZ - MARGIN_DM]));
      const cut = keep(solid.intersect(placed));
      if (cut.status() !== 'NoError' || cut.isEmpty()) return null;
      return localOf(fit, cut.getMesh64(), fitId);
    } catch (error) {
      if (error instanceof wasm.ManifoldError) return null;
      throw error;
    } finally {
      for (const o of owned.reverse()) o.delete();
    }
  };
}

/** The library's mesh back in the fit's frame: y south again, each triangle's surface found. */
function localOf(
  fit: LocalFit,
  out: {
    numProp: number;
    vertProperties: Float64Array;
    triVerts: Uint32Array;
    runIndex: Uint32Array;
    runOriginalID: Uint32Array;
    faceID: Uint32Array;
  },
  fitId: number
): LocalFit {
  const count = out.vertProperties.length / out.numProp;
  const x = new Float64Array(count);
  const y = new Float64Array(count);
  const zDm = new Float64Array(count);
  for (let v = 0; v < count; v++) {
    const at = v * out.numProp;
    x[v] = out.vertProperties[at];
    // + 0: no negative zero
    y[v] = -out.vertProperties[at + 1] + 0;
    zDm[v] = out.vertProperties[at + 2];
  }
  const surfaces = new Uint8Array(out.triVerts.length / 3).fill(WALL);
  for (let run = 0; run < out.runOriginalID.length; run++) {
    if (out.runOriginalID[run] !== fitId) continue;
    for (let t = out.runIndex[run] / 3; t < out.runIndex[run + 1] / 3; t++)
      surfaces[t] = fit.surfaces[out.faceID[t]];
  }
  return {
    x0: fit.x0,
    y0: fit.y0,
    x,
    y,
    zDm,
    indices: Uint32Array.from(out.triVerts),
    surfaces
  };
}
