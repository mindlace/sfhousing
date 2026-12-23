// What every committed tower file has to pass, dealt out to the towers-files tests: Vitest runs test
// files side by side, and the tests in one after another.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GRID_EXTENT, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { cacheRoot, sharedCache } from '../lib/cache-root';
import { openDuck, type Duck } from '../lib/duck';
import { signedVolume6 } from '../lib/solids/assemble';
import { createCutter } from '../lib/solids/cut';
import type { LocalFit } from '../lib/solids/fitted';
import { lotsOf } from '../lib/solids/read';
import { facesOf, fewestTriangles, joinSolids, shapeMesh } from '../lib/towers/join';
import { modelBuilding, modelFit, modelLngLat, ringsOnGrid, snapModel } from '../lib/towers/pieces';
import { readShapeFiles, shapeFileName, TOWERS_DIR, type ShapeFile } from '../lib/towers/shape';
import { siteOf } from '../lib/towers/site';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { TOWERS } from '../solids-config';
import type { SolidsCommandOpts } from '../steps/solids';
import { openCity } from '../steps/towers-building';
import {
  againstFaces,
  foldedTriangles,
  furthestCorner,
  movedDeeper,
  openEdges,
  pieceArea,
  shortestEdge,
  storedNormalsOff,
  volume
} from './tower-meshes';
import { FAR, heightOf, rounded, SIDES, silhouetteShare } from './tower-outlines';

/**
 * Triangles lit as a roof or a floor that carry a wall's gradient. A curved wall's are not asked:
 * their normals differ, and the shader lets the gradient go where such a wall lies level.
 */
function gradedLevels(m: SolidMesh): number {
  let graded = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const corners = [...m.indices.subarray(t, t + 3)];
    const isLevel = Math.abs(m.normals[3 * corners[0] + 2]) > 95; // well under 45 degrees
    const isFlat = corners.every((v) =>
      [0, 1, 2].every((k) => m.normals[3 * v + k] === m.normals[3 * corners[0] + k])
    );
    if (isLevel && isFlat && corners.some((v) => m.gradient[v] !== 255)) graded++;
  }
  return graded;
}

/** Triangles whose corners are on one line. */
export function flatTriangles(m: SolidMesh): number {
  let flat = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = m.indices.subarray(t, t + 3);
    const u = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
    const w = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    if (cross.every((v) => v === 0)) flat++;
  }
  return flat;
}

const ROOT = resolve(import.meta.dirname, '../..');
/** The machine's own cache, only read: a test's setup points the shared one at an empty folder. */
const LIVE_CACHE = sharedCache(cacheRoot({ ...process.env, SFH_CACHE_DIR: undefined }));
export const CITY: SolidsCommandOpts = {
  lockPath: join(ROOT, 'pipeline/sources.lock.json'),
  rawDir: LIVE_CACHE.raw,
  byName: false,
  repoRoot: ROOT
};
export const hasRaw = existsSync(CITY.rawDir);

const CITY_DIR = join(ROOT, 'pipeline/.cache/towers');

/**
 * The city's tables, in this worktree's own cache and never the shared one. `openCity` has one test
 * file make them, in a minute and 3 to 5 GB, while the others wait at the lock file beside them; a
 * lock whose process has died is taken away by the next that asks, which then makes them itself.
 */
export const openLiveCity = (): Promise<Duck> => openCity(CITY, CITY_DIR);

const meshes = new WeakMap<ShapeFile, Promise<LocalMesh>>();

/** The file's shape as one mesh, made once for all its tests. */
function meshOf(file: ShapeFile): Promise<LocalMesh> {
  const mesh = meshes.get(file) ?? shapeMesh(file);
  meshes.set(file, mesh);
  return mesh;
}

/**
 * A committed file on the live lots: what was built, and what from. One that its scores keep off the
 * map is cut like the others: a later score may draw it.
 */
export async function modelled(db: Duck, file: ShapeFile) {
  const { footprint, neighbours } = await siteOf(
    db,
    file.bid,
    (file.replaces ?? []).map((r) => r.bid)
  );
  const [ownRings, ...theirs] = await ringsOnGrid(db, [
    footprint,
    ...neighbours.map((n) => n.rings)
  ]);
  const onLots = await lotsOf(db, file.bid, file.bid);
  const mesh = await meshOf(file);
  const whole = modelFit(mesh, await modelLngLat(db, mesh, file.frame));
  const cutter = await createCutter();
  /** The pieces before they are rounded; the whole model on one lot. */
  const cuts: (LocalFit | null)[] = [];
  const built = modelBuilding({
    file: { ...file, accepted: file.accepted ?? 'this test' },
    fit: whole,
    lots: new Map([...onLots].map(([id, polygons]) => [id, polygons.flat()])),
    footprint: ownRings,
    neighbours: neighbours.map(({ bid }, i) => ({ bid, rings: theirs[i] })),
    cutter: (fit, region) => {
      cuts.push(cutter(fit, region));
      return cuts[cuts.length - 1];
    }
  });
  if (!cuts.length) cuts.push(whole);
  return { built, cuts, whole };
}

/** Metres a grid step spans downtown. */
const UNIT = tileUnitMetres(15, 12664, GRID_EXTENT);

// The limits, each with what it protects. None is a file's own: a new tower meets the same ones.

/**
 * Triangles after cleaning, over the fewest the joined solids' faces need. Protects the tile's size
 * from cleaning that has stopped working: joined and not cleaned, half the files have over 1.9
 * times the fewest. The library cannot take every spare corner off a face with many fins on it.
 */
const MOST_OVER_FEWEST = 1.25;
/** The share of its volume cleaning may change. Protects the shape as a whole. */
const MOST_VOLUME_SHARE = 0.0005;
/**
 * Metres: how thick a skin cleaning may take off or lay on, its own tolerance. Protects the walls'
 * places. It is also the narrowest triangle whose direction is held to a face: one thinner can turn
 * without the surface moving more than that.
 */
const TOLERANCE_M = 0.005;
/**
 * Metres a cleaned corner may stand off the joined surface. More than the tolerance, as two faces
 * that meet at a sharp angle carry their corner along the edge when one moves. Protects against a
 * flap, a face folded out into the air: it has no thickness, so no volume tells of it.
 */
const MOST_CORNER_M = 0.02;
/** Metres between two corners, half what cleaning joins: nearer, a triangle has no side to face by. */
const LEAST_EDGE_M = 0.0005;
/**
 * Square metres a face may gain: 2 mm out all round it, or this much however short its outline.
 * Protects against one triangle laid over another, which draws a face twice; a tall face honestly
 * gains more than a low one when its edges move by the tolerance.
 */
const MOST_OUT_M = 0.002;
const LEAST_ADDED_M2 = 0.1;
/**
 * Metres: the widest a triangle that rounding folded over can be. Each corner moves by half a step
 * each way and half a decimetre, 0.097 m, so two of them pass each other by 0.195 at most. Protects
 * against a fold that rounding did not make.
 */
const WIDEST_FOLD_M = 0.2;
/**
 * The share of a tower's surface that may be wound against the normal it is lit by. The map does
 * not draw such a triangle from outside, and the ones it folds over fill the place in their own
 * shade. Protects against a face lit as another where it would show, and against `unfold` lost.
 */
const MOST_FOLDED_SHARE = 0.001;
/** Degrees a stored normal may be off the unrounded face under it. Protects the light. */
const MOST_NORMAL_OFF = 1;
/** The share of a tower's outline the z12 and z13 grids have to keep. Protects thin tops. */
const LEAST_OUTLINE_SHARE = 0.9;

/** The files of one part of `parts`, dealt largest first so that the parts take about as long. */
function filesOf(part: number, parts: number): ShapeFile[] {
  const size = (f: ShapeFile) => JSON.stringify(f.shape).length;
  return [...readShapeFiles(TOWERS_DIR).values()]
    .map((file) => ({ file, size: size(file) }))
    .sort((a, b) => b.size - a.size)
    .filter((_, i) => {
      const [row, place] = [Math.floor(i / parts), i % parts];
      return (row % 2 ? parts - 1 - place : place) === part - 1;
    })
    .map(({ file }) => file);
}

/** The tests of one part of the committed files; `part` counts from 1. */
export function describeTowerFiles(part: number, parts: number): void {
  const files = filesOf(part, parts).map((f) => [shapeFileName(f), f] as const);
  const joined = files.filter(([, f]) => f.join !== false);

  describe.skipIf(!joined.length)('the joined files', () => {
    it.each(joined)('%s is cleaned, and nothing moved', async (_, file) => {
      const raw = await joinSolids(solidMeshes(file.shape).map((s) => s.mesh));
      const m = await meshOf(file);
      expect(openEdges(m)).toBe(0);
      const triangles = m.indices.length / 3;
      expect(triangles).toBeLessThanOrEqual(TOWERS.triangles);
      expect(triangles).toBeLessThanOrEqual(MOST_OVER_FEWEST * fewestTriangles(raw));
      expect(Math.abs(volume(m) / volume(raw) - 1)).toBeLessThan(MOST_VOLUME_SHARE);
      // a joined corner can stand further off where a wedge or a gap thinner than the tolerance was
      // closed: the slow look tells
      if (furthestCorner(raw, m) > TOLERANCE_M)
        expect(await movedDeeper(m, raw, TOLERANCE_M)).toEqual([]);
      expect(furthestCorner(m, raw)).toBeLessThanOrEqual(MOST_CORNER_M);
      expect(shortestEdge(m)).toBeGreaterThan(LEAST_EDGE_M);
      const { turned, added, outlineM } = againstFaces(m, raw, facesOf(raw), TOLERANCE_M);
      expect(turned).toEqual([]);
      const over = added.filter((m2, i) => m2 > Math.max(LEAST_ADDED_M2, MOST_OUT_M * outlineM[i]));
      expect(over).toEqual([]);
    });
  });

  describe('the files on the far grids', () => {
    let db: Duck;
    beforeAll(async () => {
      db = await openDuck();
    });
    afterAll(() => db?.close());

    it.each(files)('%s keeps its height and nine tenths of its outline', async (_, file) => {
      const mesh = await meshOf(file);
      const whole = snapModel(modelFit(mesh, await modelLngLat(db, mesh, file.frame)));
      for (const [, steps] of FAR) {
        const far = rounded(whole, steps);
        expect(heightOf(far)).toBe(heightOf(whole));
        for (const side of SIDES)
          expect(silhouetteShare(far, whole, side)).toBeGreaterThan(LEAST_OUTLINE_SHARE);
      }
    });
  });

  describe.skipIf(!hasRaw)(`the files on the live lots (needs ${CITY.rawDir})`, () => {
    let db: Duck;
    beforeAll(async () => {
      db = await openLiveCity();
    }, 600_000);
    afterAll(() => db?.close());

    it.each(files)('%s is a closed piece a lot, its faces lit as they lie', async (_, file) => {
      const { built: b, cuts } = await modelled(db, file);
      if ('fallback' in b) throw new Error(`${b.fallback}: ${b.why}`);
      // the file's is rounded to 0.1 m, and a metre of the grid is up to 0.3% off one of the file's
      const offRecord = Math.abs(b.pastFootprintM - file.pastFootprintM);
      expect(offRecord).toBeLessThanOrEqual(0.05 + 0.003 * file.pastFootprintM);
      expect([...b.pieces.keys()].sort()).toEqual(file.lots);
      let [foldedM2, areaM2] = [0, 0];
      for (const [i, piece] of [...b.pieces.values()].entries()) {
        if (!piece.indices.length) continue;
        expect(solidEdgeUse(piece).open).toBe(0);
        expect(signedVolume6(piece)).toBeGreaterThan(0);
        expect(flatTriangles(piece)).toBe(0);
        const off = storedNormalsOff(piece, cuts[i]!, UNIT);
        expect(off.filter((n) => n.degrees > MOST_NORMAL_OFF)).toEqual([]);
        expect(gradedLevels(piece)).toBe(0);
        const folded = foldedTriangles(piece, cuts[i]!, UNIT);
        expect(folded.filter((t) => t.widthM > WIDEST_FOLD_M)).toEqual([]);
        foldedM2 += folded.reduce((sum, t) => sum + t.areaM2, 0);
        areaM2 += pieceArea(piece, cuts[i]!, UNIT);
      }
      expect(foldedM2 / areaM2).toBeLessThanOrEqual(MOST_FOLDED_SHARE);
    });
  });
}
