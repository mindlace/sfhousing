import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../src/lib/data/mesh-grid';
import { solidEdgeUse } from '../../src/lib/solids/piece';
import { assemblePiecesCounting } from '../lib/solids/assemble';
import { ROOF_FITS } from '../roof-fits-config';
import {
  createCutter,
  createFrontsUnion,
  FACE_ANGLE_DEG,
  MANIFOLD_VERSION
} from '../lib/solids/cut';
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

const REPO_ROOT = resolve(import.meta.dirname, '../..');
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

  it('a cut gable half has no more triangles than its faces need', async () => {
    const half = (await createCutter())(
      localFit(fitRowOf('b', gable())),
      regionOf(0, 0, LINE, 9999)
    );
    // ground, south and north walls, two roof slopes: four corners each, 2 triangles; the west
    // gable end and the cut wall: five corners each, 3 triangles
    expect(half!.indices.length / 3).toBe(5 * 2 + 2 * 3);
  });

  it("joins faces at the fits' coplanar angle", () => {
    expect(FACE_ANGLE_DEG).toBe(ROOF_FITS.coplanarAngleDeg);
  });

  it('keeps the ridge of a gable folded under the face angle, cut in the middle', async () => {
    // slopes of 0.02 m over 4 m: a fold of about 0.7° in the fit's frame, so both slopes share
    // one face id
    const f = localFit(fitRowOf('b', gable({ eaveM: 6, ridgeM: 6.02 })));
    const ridgeDm = Math.max(...f.zDm);
    const ridgeY = f.y[f.zDm.indexOf(ridgeDm)];
    const half = (await createCutter())(f, regionOf(0, 0, LINE, 9999))!;
    expect(Math.max(...half.zDm)).toBe(ridgeDm);
    // no roof triangle reaches across the ridge line: each lies on one slope
    const across = [];
    for (let t = 0; t < half.indices.length / 3; t++) {
      if (half.surfaces[t] !== 1) continue;
      const ys = [0, 1, 2].map((k) => half.y[half.indices[3 * t + k]] - ridgeY);
      if (Math.min(...ys) < -1e-9 && Math.max(...ys) > 1e-9) across.push(t);
    }
    expect(across).toEqual([]);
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
    const f = (await createFrontsUnion())(localFit(fitRowOf('b', flatBox(10, 8, 6))), [
      frontBox(0, 0, 10, 0.4, 6, 7.5)
    ]);
    expect(Math.max(...zOnFace(f!, 'south'))).toBe(75); // 7.5 m in decimetres
    expect(solidEdgeUse(snapFit(f!)).open).toBe(0);
  });

  it("classes the strip's top as roof and its sides above the eave as wall", async () => {
    const f = (await createFrontsUnion())(localFit(fitRowOf('b', flatBox(10, 8, 6))), [
      frontBox(0, 0, 10, 0.4, 6, 7.5)
    ])!;
    const top: number[] = [];
    const sides: number[] = [];
    for (let t = 0; t < f.indices.length / 3; t++) {
      const z = [0, 1, 2].map((k) => f.zDm[f.indices[3 * t + k]]);
      if (Math.min(...z) < 60 || Math.max(...z) !== 75) continue;
      (z.every((v) => v === 75) ? top : sides).push(f.surfaces[t]);
    }
    expect(top.length).toBeGreaterThan(0);
    expect(sides.length).toBeGreaterThan(0);
    expect(new Set(top)).toEqual(new Set([1]));
    expect(new Set(sides)).toEqual(new Set([0]));
  });

  it('gives the same union from a fronts union reused across buildings', async () => {
    const fit = localFit(fitRowOf('b', flatBox(10, 8, 6)));
    const strip = [frontBox(0, 0, 10, 0.4, 6, 7.5)];
    const fresh = (await createFrontsUnion())(fit, strip);
    const reused = await createFrontsUnion();
    expect(reused(localFit(fitRowOf('bc', courtyardFit())), strip)).not.toBeNull();
    expect(reused(fit, strip)).toEqual(fresh);
  });

  it("skips a front box whose top is at or below the fit's base, giving the fit back", async () => {
    const union = await createFrontsUnion();
    const fit = localFit(fitRowOf('b', flatBox(10, 8, 6)));
    expect(union(fit, [frontBox(0, 0, 10, 0.4, 0, 0)])).toBe(fit);
    expect(union(fit, [])).toBe(fit);
  });

  it('importing the mesh tiles step loads no manifold-3d; the solids step does', () => {
    const resolved = (module: string): string[] => {
      const r = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          [
            "import { registerHooks } from 'node:module';",
            'const seen = [];',
            'registerHooks({ resolve(spec, ctx, next) {',
            "  if (spec.includes('manifold-3d')) seen.push(spec);",
            '  return next(spec, ctx);',
            '} });',
            `await import(${JSON.stringify(module)});`,
            'console.log(JSON.stringify(seen));'
          ].join('\n')
        ],
        { encoding: 'utf8', cwd: REPO_ROOT }
      );
      expect(r.stderr).toBe('');
      return JSON.parse(r.stdout) as string[];
    };
    expect(resolved('./pipeline/steps/mesh-tiles.ts')).toEqual([]);
    expect(new Set(resolved('./pipeline/steps/solids.ts'))).toEqual(new Set(['manifold-3d']));
  });
});
