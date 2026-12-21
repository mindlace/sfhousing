import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../src/lib/data/mesh-grid';
import { solidEdgeUse } from '../../src/lib/solids/piece';
import { assemblePiecesCounting } from '../lib/solids/assemble';
import { createCutter, MANIFOLD_VERSION, unionFronts } from '../lib/solids/cut';
import { localFit, snapFit } from '../lib/solids/fitted';
import { courtyardFit, flatBox, gable, lngLatOf, ORIGIN } from './fit-faces';
import {
  courtyardRows,
  fitRowOf,
  frontBox,
  localVolumeM3,
  lotOver,
  regionOf,
  wallAreaOnLineM2,
  zOnFace
} from './fit-rows';

const [originX, originY] = lngLatToGrid(ORIGIN[0], ORIGIN[1]);
/** Metres a grid step spans at ORIGIN. */
const U = tileUnitMetres(15, gridTileOf(originX, originY, 15)[1], GRID_EXTENT);
/** The grid x of the gable's 5 m line in the fit's frame (its x0 the origin's floored grid x). */
const LINE = lngLatToGrid(...lngLatOf([5, 0]))[0] - Math.floor(originX);

describe('createCutter', () => {
  it("pins the library's version to package.json's", () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(pkg.devDependencies['manifold-3d']).toBe(MANIFOLD_VERSION);
  });

  it('loads under tsx and halves a box', async () => {
    const half = (await createCutter())(
      localFit(fitRowOf('b', flatBox(10, 8, 6))),
      regionOf(0, 0, LINE, 9999)
    );
    expect(localVolumeM3(half!, U)).toBeCloseTo(240, 0);
  });

  it('a gable across two render pieces cuts into two closed pieces', async () => {
    const cut = await createCutter();
    const f = localFit(fitRowOf('b', gable()));
    const [west, east] = [
      cut(f, regionOf(0, 0, LINE, 9999)),
      cut(f, regionOf(LINE, 0, 9999, 9999))
    ];
    for (const p of [west, east]) expect(solidEdgeUse(snapFit(p!)).open).toBe(0);
    expect(Math.abs(localVolumeM3(west!, U) + localVolumeM3(east!, U) - 600)).toBeLessThan(1);
  });

  it('leaves a flat cut wall at the lot line on both sides', async () => {
    const cut = await createCutter();
    const f = localFit(fitRowOf('b', gable()));
    // the gable's section across its ridge: 8 × 6 + ½ × 8 × 3 = 60 m²
    expect(wallAreaOnLineM2(cut(f, regionOf(0, 0, LINE, 9999))!, LINE, U)).toBeCloseTo(60, 0);
    expect(wallAreaOnLineM2(cut(f, regionOf(LINE, 0, 9999, 9999))!, LINE, U)).toBeCloseTo(60, 0);
  });

  it('gives the same cut from a cutter reused across buildings', async () => {
    const gableFit = localFit(fitRowOf('b', gable()));
    const fresh = (await createCutter())(gableFit, regionOf(0, 0, LINE, 9999));
    const reused = await createCutter();
    const courtyard = localFit(fitRowOf('bc', courtyardFit()));
    expect(reused(courtyard, regionOf(0, 0, 9999, 9999))).not.toBeNull();
    expect(reused(gableFit, regionOf(0, 0, LINE, 9999))).toEqual(fresh);
  });

  it('returns null for a region the fit does not reach', async () => {
    expect(
      (await createCutter())(localFit(fitRowOf('b', gable())), regionOf(50000, 50000, 50010, 50010))
    ).toBeNull();
  });

  it("cuts a courtyard building into its lot's piece and its piece on no lot", async () => {
    const rows = courtyardRows();
    const { pieces } = assemblePiecesCounting(
      rows,
      lotOver(rows),
      undefined,
      2,
      new Map([['bc', fitRowOf('bc', courtyardFit())]]),
      await createCutter()
    );
    expect(pieces).toHaveLength(2);
    expect(pieces.map((p) => [p.parcelId, p.method, p.fitFallback])).toEqual(
      expect.arrayContaining([
        [null, 'fitted', null],
        ['L6', 'fitted', null]
      ])
    );
    for (const p of pieces) expect(solidEdgeUse(p.mesh!).open).toBe(0);
  });

  it('a fitted house with a front box draws the strip above its eave', async () => {
    const f = unionFronts(localFit(fitRowOf('b', flatBox(10, 8, 6))), [
      frontBox(0, 0, 10, 0.4, 6, 7.5)
    ]);
    expect(Math.max(...zOnFace(f!, 'south'))).toBe(75); // 7.5 m in decimetres
    expect(solidEdgeUse(snapFit(f!)).open).toBe(0);
  });
});
