// What every committed tower file has to pass, dealt out to the towers-files tests: Vitest runs test
// files side by side, and the tests in one after another.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { farFaults } from '../assayer/check';
import { openDuck, type Duck } from '../lib/duck';
import { liveCache } from '../lib/live-cache';
import { boundaryFindings, spaceOf } from '../lib/towers/boundary';
import { solidFaults } from '../lib/towers/check';
import { cleaningFaults, onLots, pieceFaults } from '../lib/towers/faults';
import { fewestTriangles, joinSolids, shapeMesh } from '../lib/towers/join';
import { modelFit, modelLngLat, snapModel } from '../lib/towers/pieces';
import { lotsOfReplaced, shapeFileName, type ShapeFile } from '../lib/towers/shape';
import { replacedBy, siteOf } from '../lib/towers/site';
import { allMeshes, cutMeshes, solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { openEdges } from '../lib/towers/surface';
import { TOWERS } from '../solids-config';
import type { SolidsCommandOpts } from '../steps/solids';
import { openCity } from '../steps/towers-building';
import { towersToCheck } from './tower-sample';
import { FAR, heightOf, rounded, SIDES, silhouetteShare } from './tower-outlines';

const ROOT = resolve(import.meta.dirname, '../..');
export const CITY: SolidsCommandOpts = {
  lockPath: join(ROOT, 'pipeline/sources.lock.json'),
  rawDir: liveCache().raw,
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

/** A committed file on the live lots: what was built, and what from. */
export async function modelled(db: Duck, file: ShapeFile) {
  return onLots(db, file, await meshOf(file), await siteOf(db, file.bid, replacedBy(file)));
}

/**
 * Triangles after cleaning, over the fewest the joined solids' faces need. Protects the tile's size
 * from cleaning that has stopped working: joined and not cleaned, half the files have over 1.9
 * times the fewest. The library cannot take every spare corner off a face with many fins on it.
 */
const MOST_OVER_FEWEST = 1.25;
/** The share of a tower's outline the z12 and z13 grids have to keep. Protects thin tops. */
const LEAST_OUTLINE_SHARE = 0.9;

/** The towers to check of one part of `parts`, dealt largest first so that the parts take about as long. */
function filesOf(part: number, parts: number): ShapeFile[] {
  const size = (f: ShapeFile) => JSON.stringify(f.shape).length;
  const { files, said } = towersToCheck();
  if (part === 1) console.log(said);
  return [...files.values()]
    .map((file) => ({ file, size: size(file) }))
    .sort((a, b) => b.size - a.size)
    .filter((_, i) => {
      const [row, place] = [Math.floor(i / parts), i % parts];
      return (row % 2 ? parts - 1 - place : place) === part - 1;
    })
    .map(({ file }) => file);
}

/** The tests of one part of the towers to check; `part` counts from 1. */
export function describeTowerFiles(part: number, parts: number): void {
  const files = filesOf(part, parts).map((f) => [shapeFileName(f), f] as const);
  const joined = files.filter(([, f]) => f.join !== false);

  it.each(files)('%s: every solid is closed and has size', (_, file) => {
    expect(solidFaults(solidMeshes(file.shape))).toEqual([]);
  });

  describe.skipIf(!joined.length)('the joined files', () => {
    it.each(joined)('%s is cleaned, and nothing moved', async (_, file) => {
      const solids = solidMeshes(file.shape).map((s) => s.mesh);
      const raw = await joinSolids(solids, cutMeshes(file.shape));
      const m = await meshOf(file);
      expect(openEdges(m)).toBe(0);
      const triangles = m.indices.length / 3;
      expect(triangles).toBeLessThanOrEqual(TOWERS.triangles);
      expect(triangles).toBeLessThanOrEqual(MOST_OVER_FEWEST * fewestTriangles(raw));
      expect(await cleaningFaults(allMeshes(file.shape), raw, m)).toEqual([]);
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

    it.each(files)('%s stands on its lots and footprint, or says why not', async (_, file) => {
      const space = spaceOf(await siteOf(db, file.bid, replacedBy(file)), file.frame);
      expect(boundaryFindings(file, solidMeshes(file.shape), space).faults).toEqual([]);
    });

    it.each(files)('%s is a closed piece a lot, its faces lit as they lie', async (_, file) => {
      const model = await modelled(db, file);
      const solids = allMeshes(file.shape);
      const lots = [...file.lots, ...lotsOfReplaced(file)];
      expect(pieceFaults(lots, solids, await meshOf(file), model)).toEqual([]);
      const { built: b } = model;
      if ('fallback' in b) throw new Error(`${b.fallback}: ${b.why}`);
      expect(farFaults(file, b.pieces)).toEqual([]);
    });
  });
}
