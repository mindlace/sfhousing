// Sutro Tower on the coarser grids of the z13 and z12 tiles; the other files are in towers-files.
import { beforeAll, describe, expect, it } from 'vitest';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { openDuck } from '../lib/duck';
import { signedVolume6 } from '../lib/solids/assemble';
import { shapeMesh } from '../lib/towers/join';
import { modelFit, modelLngLat, snapModel } from '../lib/towers/pieces';
import { readShapeFiles, TOWERS_DIR } from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';
import { FAR, rounded, SIDES, silhouetteParts, silhouetteShare } from './tower-outlines';

const SUTRO = [...readShapeFiles(TOWERS_DIR).values()].find((f) => f.lots[0] === '2724003')!;

/** The tower on the z15 grid. */
let sutro: SolidMesh;
/** Its bars, each alone on the z15 grid. */
const bars = new Map<string, SolidMesh>();
beforeAll(async () => {
  const db = await openDuck();
  try {
    const onGrid = async (mesh: LocalMesh) =>
      snapModel(modelFit(mesh, await modelLngLat(db, mesh, SUTRO.frame)));
    sutro = await onGrid(await shapeMesh(SUTRO));
    const solids = SUTRO.shape.solids.filter((solid) => 'bar' in solid);
    for (const { name, mesh } of solidMeshes({ solids })) bars.set(name, await onGrid(mesh));
  } finally {
    db.close();
  }
}, 60_000);

describe('on the far grids', () => {
  it.each(FAR)('Sutro stands at z%i', (_, steps) => {
    const far = rounded(sutro, steps);
    // this proves only that the z15 shape is closed: moving the corners of a closed mesh keeps it
    // closed, whatever they move to. The volume, the outline and the bars below judge the far grid
    expect(solidEdgeUse(rounded(sutro, steps, true)).open).toBe(0);
    expect(signedVolume6(far) / signedVolume6(sutro)).toBeCloseTo(1, 1);
    for (const side of SIDES) {
      expect(silhouetteShare(far, sutro, side)).toBeGreaterThan(0.9);
      expect(silhouetteParts(far, side)).toBe(silhouetteParts(sutro, side));
    }
  });

  // the whole tower's outline stays in one part when a brace breaks: its halves hang on the legs
  it.each(FAR)("none of Sutro's bars breaks at z%i", (_, steps) => {
    expect(bars.size).toBe(72);
    for (const bar of bars.values())
      for (const side of SIDES) {
        const far = rounded(bar, steps);
        expect(silhouetteParts(far, side)).toBe(1);
        expect(silhouetteShare(far, bar, side)).toBeGreaterThan(0.5);
      }
  });
});
