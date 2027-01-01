/**
 * Writes the mini fixture's hand-made roof fits, `roof-fits.json`, which `npm run pipeline --
 * roofs --fixture` reads in place of roofer (so no test runs roofer). One entry a bid: its LoD 2.2
 * fit (`detailed`) and its LoD 1.3 (`simpler`, null when it has none), each a DecodedFit as
 * sfh_lidar.roofjson decodes one. Faces are drawn in the mini's local metres from O, as
 * make-fixture.ts places Overture's footprints, moved to where its LiDAR has the buildings (roofer
 * fits the points) and converted to EPSG:7131 and lng/lat by the same projection. Deterministic:
 * re-running yields byte-identical output.
 * Run: `npx tsx pipeline/test/fixtures/mini/make-roof-fits.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import proj4 from 'proj4';
import { type DecodedFit, type FitFace, triangulateFaces } from '../../../lib/roofs/fit-solid';
import { ROOF_FITS } from '../../../roof-fits-config';
import { courtyardFit, flatBox, gable, manyPlanes } from '../../fit-faces';

proj4.defs(
  'EPSG:7131',
  '+proj=tmerc +lat_0=37.75 +lon_0=-122.45 +k=1.000007 +x_0=48000 +y_0=24000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs'
);
const [OX, OY] = proj4('EPSG:4326', 'EPSG:7131', [-122.4195, 37.76]);

/** From Overture's footprints to the LiDAR scene of make-fixture.ts. */
const SHIFT = [1.0, -0.3];

type P = [number, number, number];

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

/** A local point (metres from O), moved by SHIFT, as EPSG:7131 metres and its lng/lat. */
function placed([localX, localY, z]: readonly number[]): { at: P; lngLat: [number, number] } {
  const [x, y] = [localX + SHIFT[0], localY + SHIFT[1]];
  const [lng, lat] = proj4('EPSG:7131', 'EPSG:4326', [OX + x, OY + y]);
  return {
    at: [round(OX + x, 6), round(OY + y, 6), z],
    lngLat: [round(lng, 9), round(lat, 9)]
  };
}

/** A fit in local metres, each corner moved by `map` first, placed in EPSG:7131 and lng/lat. */
function place(fit: DecodedFit, map: (p: readonly number[]) => P = (p) => [p[0], p[1], p[2]]) {
  return {
    ...fit,
    faces: fit.faces.map((f): FitFace => {
      const rings = f.rings.map((r) => r.map((p) => placed(map(p))));
      return {
        surface: f.surface,
        rings: rings.map((r) => r.map((c) => c.at)),
        lngLat: rings.map((r) => r.map((c) => c.lngLat))
      };
    })
  };
}

/** A local fit from faces given as rings only (lng/lat filled in by `place`). */
const localFit = (faces: { surface: FitFace['surface']; rings: P[][] }[], planes: number) => ({
  mode: 'standard' as const,
  forceLod11: false,
  pointcloudUnusable: false,
  rmseM: 0.1,
  planes,
  faces: faces.map((f) => ({ ...f, lngLat: [] }))
});

/** A gable from fit-faces (ridge along x) turned so its ridge runs along y, over x[x1-6, x1] y[5, 25]. */
const gableAlongY = (x1: number, eaveM: number, ridgeM: number): DecodedFit =>
  place(gable({ w: 20, d: 6, eaveM, ridgeM }), ([x, y, z]) => [x1 - y, 5 + x, z]);

/**
 * b02's LoD 1.3: two flat parts over x[12, 18] y[5, 25], 15 m with the 1.2 m band at 16.5 m along
 * its y = 5 face, as one closed solid with a step wall at y = 6.2.
 */
function b02Simpler(): DecodedFit {
  const [x0, x1, y0, yb, y1, band, main] = [12, 18, 5, 6.2, 25, 16.5, 15];
  return place(
    localFit(
      [
        {
          surface: 'ground',
          rings: [
            [
              [x0, y0, 0],
              [x0, y1, 0],
              [x1, y1, 0],
              [x1, y0, 0]
            ]
          ]
        },
        {
          surface: 'wall',
          rings: [
            [
              [x0, y0, 0],
              [x1, y0, 0],
              [x1, y0, band],
              [x0, y0, band]
            ]
          ]
        },
        {
          surface: 'wall',
          rings: [
            [
              [x1, y0, 0],
              [x1, y1, 0],
              [x1, y1, main],
              [x1, yb, main],
              [x1, yb, band],
              [x1, y0, band]
            ]
          ]
        },
        {
          surface: 'wall',
          rings: [
            [
              [x1, y1, 0],
              [x0, y1, 0],
              [x0, y1, main],
              [x1, y1, main]
            ]
          ]
        },
        {
          surface: 'wall',
          rings: [
            [
              [x0, y1, 0],
              [x0, y0, 0],
              [x0, y0, band],
              [x0, yb, band],
              [x0, yb, main],
              [x0, y1, main]
            ]
          ]
        },
        {
          surface: 'roof',
          rings: [
            [
              [x0, y0, band],
              [x1, y0, band],
              [x1, yb, band],
              [x0, yb, band]
            ]
          ]
        },
        {
          surface: 'wall',
          rings: [
            [
              [x1, yb, main],
              [x0, yb, main],
              [x0, yb, band],
              [x1, yb, band]
            ]
          ]
        },
        {
          surface: 'roof',
          rings: [
            [
              [x0, yb, main],
              [x1, yb, main],
              [x1, y1, main],
              [x0, y1, main]
            ]
          ]
        }
      ],
      2
    )
  );
}

/**
 * b02's LoD 2.2: fit-faces' faceted pyramid (eaves alternating 6 and 6.5 m, apex 9 m over a
 * 10 x 8 m prism) stretched over x[12, 18] y[5, 25] and raised 9 m (eaves 15 and 15.5 m, apex
 * 18 m): over the triangle budget, so the ladder takes its LoD 1.3.
 */
const b02Detailed = (): DecodedFit =>
  place(manyPlanes(520), ([x, y, z]) => [12 + 0.6 * x, 5 + 2.5 * y, z > 0 ? z + 9 : 0]);

const here = path.dirname(fileURLToPath(import.meta.url));
const fits: Record<string, { detailed: DecodedFit; simpler: DecodedFit | null }> = {
  b01: { detailed: place(flatBox(6, 20, 12), ([x, y, z]) => [2 + x, 5 + y, z]), simpler: null },
  b02: { detailed: b02Detailed(), simpler: b02Simpler() },
  b04: { detailed: gableAlongY(38, 12, 16), simpler: null },
  b06: { detailed: place(courtyardFit()), simpler: null },
  b13: { detailed: gableAlongY(128, 6, 10), simpler: null }
};
const b02Triangles = triangulateFaces(fits.b02.detailed.faces).indices.length / 3;
if (b02Triangles <= ROOF_FITS.triangleBudget)
  throw new Error(`b02's detailed fit has ${b02Triangles} triangles, not over the budget`);
const file = path.join(here, 'roof-fits.json');
const options = await prettier.resolveConfig(file);
fs.writeFileSync(file, await prettier.format(JSON.stringify(fits), { ...options, parser: 'json' }));
console.log(
  `roof-fits.json: ${Object.keys(fits).join(', ')} (b02 detailed ${b02Triangles} triangles)`
);
