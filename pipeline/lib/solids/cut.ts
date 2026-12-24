// A roof fit cut to one render piece's plan with manifold-3d: the fit as a solid, intersected with
// the piece's region extruded through the fit's height. Pipeline only: nothing under src/ imports
// this or the library.
import Module from 'manifold-3d';
import { oriented, type GridBox } from '../../../src/lib/solids/piece';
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
const ROOF = 1;
const GROUND = 2;
/** Decimetres the cutting prism reaches below the fit's lowest corner and above its highest. */
const MARGIN_DM = 10;

/**
 * Two edge-joined triangles of one surface whose normals, taken in the fit's frame (grid steps
 * across, decimetres up), are within this many degrees get one face id (`facesOf`). Equal to
 * ROOF_FITS.coplanarAngleDeg, a test holds them so; cut.ts does not import the config.
 */
export const FACE_ANGLE_DEG = 1;

/** The library as `Module()` gives it, set up. */
type Library = Awaited<ReturnType<typeof Module>>;

/** The library's solids and sections live in the wasm heap until deleted. */
type Owned = { delete(): void };

/** A fresh instance of the library, loaded only by the factories below. */
async function loadLibrary(): Promise<Library> {
  const wasm = await Module();
  wasm.setup();
  return wasm;
}

/**
 * Each triangle's face id: the least triangle number of its group. Two triangles that share an
 * edge (corners joined by `keyOf`), have one surface and have normals within `FACE_ANGLE_DEG` are
 * joined, and the joins are transitive, so a chain of such pairs is one group however far its ends
 * turn. No distance from a plane is checked (unlike the fits' coplanar merge): faces meeting at a
 * fold under the angle share an id. The library still keeps such a fold's edge where it bends.
 */
function facesOf(fit: LocalFit, keyOf: (v: number) => number): Uint32Array {
  const count = fit.indices.length / 3;
  const unit = (t: number): number[] => {
    const [a, b, c] = [0, 1, 2].map((k) => fit.indices[3 * t + k]);
    const u = [fit.x[b] - fit.x[a], fit.y[b] - fit.y[a], fit.zDm[b] - fit.zDm[a]];
    const w = [fit.x[c] - fit.x[a], fit.y[c] - fit.y[a], fit.zDm[c] - fit.zDm[a]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const length = Math.hypot(n[0], n[1], n[2]);
    return length === 0 ? [0, 0, 0] : n.map((x) => x / length);
  };
  const normals = Array.from({ length: count }, (_, t) => unit(t));
  const parent = Uint32Array.from({ length: count }, (_, t) => t);
  const find = (t: number): number => {
    while (parent[t] !== t) t = parent[t] = parent[parent[t]];
    return t;
  };
  const least = Math.cos((FACE_ANGLE_DEG * Math.PI) / 180);
  const owner = new Map<string, number>();
  for (let t = 0; t < count; t++)
    for (let k = 0; k < 3; k++) {
      const p = keyOf(fit.indices[3 * t + k]);
      const q = keyOf(fit.indices[3 * t + ((k + 1) % 3)]);
      const edge = p < q ? `${p},${q}` : `${q},${p}`;
      const other = owner.get(edge);
      if (other === undefined) {
        owner.set(edge, t);
        continue;
      }
      if (fit.surfaces[other] !== fit.surfaces[t]) continue;
      const [m, n] = [normals[other], normals[t]];
      if (m[0] * n[0] + m[1] * n[1] + m[2] * n[2] < least) continue;
      const [ra, rb] = [find(other), find(t)];
      if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    }
  return Uint32Array.from({ length: count }, (_, t) => find(t));
}

/**
 * The fit's solid, its corners welded by position, in (x, −y, z): turning y north keeps a fit's
 * triangles wound outward, as the library reads them. Each triangle's face id is its face
 * (`facesOf`), so the library may lay a face's triangles out anew after a cut or a union, keeping
 * every edge between faces and no more; the id names the face's first triangle, whose surface the
 * result's triangles take. Gives its lowest and highest z too.
 */
function fitSolid(
  wasm: Library,
  fit: LocalFit,
  fitId: number,
  keep: <T extends Owned>(o: T) => T
): { solid: InstanceType<Library['Manifold']>; minZ: number; maxZ: number } {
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
  const mesh = new wasm.Mesh64({
    numProp: 3,
    vertProperties: Float64Array.from(positions),
    triVerts: Uint32Array.from(fit.indices, (v) => welded[v]),
    runIndex: Uint32Array.from([0, 3 * triangles]),
    runOriginalID: Uint32Array.from([fitId]),
    faceID: facesOf(fit, (v) => welded[v])
  });
  return { solid: keep(new wasm.Manifold(mesh)), minZ, maxZ };
}

/**
 * Runs `make` with the library's objects it keeps deleted after. Only the library's own error
 * (`ManifoldError`) gives null; any other exception is thrown on. After a wasm abort the module's
 * state cannot be trusted for the next call, so it has to stop the run: for a hand-made tower
 * `endsTheRun` (lib/towers/draw.ts) tells it from one file's own fault, which only that file pays for.
 */
function withLibrary<T>(
  wasm: Library,
  make: (keep: <O extends Owned>(o: O) => O) => T | null
): T | null {
  const owned: Owned[] = [];
  const keep = <O extends Owned>(o: O): O => {
    owned.push(o);
    return o;
  };
  try {
    return make(keep);
  } catch (error) {
    if (error instanceof wasm.ManifoldError) return null;
    throw error;
  } finally {
    for (const o of owned.reverse()) o.delete();
  }
}

/**
 * Loads the library and gives the cutter. The cutter is the region's cross-section extruded from
 * below the fit's lowest z to above its highest. A triangle of the result keeps its fit triangle's
 * surface and names one of its face (`cutFrom`); the cut's new faces are walls. The result's corners
 * are not rounded: `snapFit` puts them on the grid. The library's own error gives null.
 */
export async function createCutter(): Promise<Cutter> {
  const wasm = await loadLibrary();
  const fitId = wasm.Manifold.reserveIDs(1);
  return (fit, region) => {
    const rings = region
      .filter((ring) => ring.length >= 3)
      .map((ring) => ring.map(([x, y]): [number, number] => [x, -y]).reverse());
    if (fit.indices.length === 0 || rings.length === 0) return null;
    return withLibrary(wasm, (keep) => {
      const { solid, minZ, maxZ } = fitSolid(wasm, fit, fitId, keep);
      const section = keep(new wasm.CrossSection(rings));
      const prism = keep(wasm.Manifold.extrude(section, maxZ - minZ + 2 * MARGIN_DM));
      const placed = keep(prism.translate([0, 0, minZ - MARGIN_DM]));
      const cut = keep(solid.intersect(placed));
      if (cut.status() !== 'NoError' || cut.isEmpty()) return null;
      return localOf(fit, cut.getMesh64(), fitId, false);
    });
  };
}

/**
 * Stage 1's false fronts joined to a fit: front boxes (rings in global grid steps, y south) and
 * the fit in its frame; null when the library cannot join them.
 */
export type FrontsUnion = (fit: LocalFit, fronts: GridBox[]) => LocalFit | null;

/**
 * Loads the library and gives the fronts' union. Each `front` box is stood from the fit's lowest z
 * to its top and joined to the fit, so a strip the fit's roof falls below draws above the eave as
 * stage 1 drew it. A triangle of the result keeps its fit triangle's surface; a strip's own faces
 * are roofs facing up, floors facing down, walls otherwise. A box with no rings, or whose top is
 * at or below the fit's lowest z, is skipped; with none left the fit is given back as it is. The
 * corners are not rounded (`snapFit` puts them on the grid). The library's own error gives null.
 */
export async function createFrontsUnion(): Promise<FrontsUnion> {
  const wasm = await loadLibrary();
  const fitId = wasm.Manifold.reserveIDs(1);
  return (fit, fronts) => {
    let minZ = Infinity;
    for (const z of fit.zDm) minZ = Math.min(minZ, z);
    const boxes = fronts.filter(
      (b) => b.rings.some((ring) => ring.length >= 3) && b.heightM * 10 > minZ
    );
    if (boxes.length === 0 || fit.indices.length === 0) return fit;
    return withLibrary(wasm, (keep) => {
      let joined = fitSolid(wasm, fit, fitId, keep).solid;
      for (const b of boxes) {
        // outers counter-clockwise and holes clockwise as the cutter's regions, then y turned north
        const rings = oriented(
          b.rings
            .filter((ring) => ring.length >= 3)
            .map((ring) => ring.map(([x, y]): [number, number] => [x - fit.x0, y - fit.y0]))
        ).map((ring) => ring.map(([x, y]): [number, number] => [x, -y]).reverse());
        const section = keep(new wasm.CrossSection(rings));
        const extruded = keep(wasm.Manifold.extrude(section, b.heightM * 10 - minZ));
        joined = keep(joined.add(keep(extruded.translate([0, 0, minZ]))));
      }
      if (joined.status() !== 'NoError' || joined.isEmpty()) return null;
      return localOf(fit, joined.getMesh64(), fitId, true);
    });
  };
}

/**
 * A triangle's surface by its normal: a roof when it faces up more than sideways, a floor when it
 * faces down so, a wall otherwise. Corners in the fit's frame (y south, so the tilt reads from the
 * plan-flipped cross product's sign). The plan is in grid steps and the height in decimetres, so
 * a slope is not read at its true angle: this only classes the faces the fronts' union adds, its
 * extruded strips' flat tops and upright sides, whose class the units do not change.
 */
function surfaceByNormal(
  x: Float64Array,
  y: Float64Array,
  zDm: Float64Array,
  tri: Uint32Array,
  t: number
): number {
  const [a, b, c] = [tri[3 * t], tri[3 * t + 1], tri[3 * t + 2]];
  // in (x, y north, z): the library's own frame, triangles wound outward
  const u = [x[b] - x[a], y[a] - y[b], zDm[b] - zDm[a]];
  const w = [x[c] - x[a], y[a] - y[c], zDm[c] - zDm[a]];
  const nx = u[1] * w[2] - u[2] * w[1];
  const ny = u[2] * w[0] - u[0] * w[2];
  const nz = u[0] * w[1] - u[1] * w[0];
  const side = Math.hypot(nx, ny);
  return nz > side ? ROOF : -nz > side ? GROUND : WALL;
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
  fitId: number,
  /** Surface the triangles not from the fit by their normals (else they are walls). */
  byNormal: boolean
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
  if (byNormal)
    for (let t = 0; t < surfaces.length; t++)
      surfaces[t] = surfaceByNormal(x, y, zDm, out.triVerts, t);
  const cutFrom = new Int32Array(surfaces.length).fill(-1);
  for (let run = 0; run < out.runOriginalID.length; run++) {
    if (out.runOriginalID[run] !== fitId) continue;
    for (let t = out.runIndex[run] / 3; t < out.runIndex[run + 1] / 3; t++) {
      cutFrom[t] = out.faceID[t];
      surfaces[t] = fit.surfaces[cutFrom[t]];
    }
  }
  return {
    x0: fit.x0,
    y0: fit.y0,
    x,
    y,
    zDm,
    indices: Uint32Array.from(out.triVerts),
    surfaces,
    cutFrom
  };
}
