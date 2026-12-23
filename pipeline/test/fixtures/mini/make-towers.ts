/**
 * Writes the mini fixture's hand-made tower, `towers/3512014_b14.json`, which `npm run pipeline --
 * solids --fixture` draws b14 from (the real build reads `pipeline/towers/`, never this folder).
 * Plain is a box with one setback; detailed adds four fins and a rounded corner. The errors are
 * made up: `towers score` measures a point cloud and the mini has only rasters. The hashes are the
 * mini's own, as `solids` refuses a file whose scores are older than its data.
 * Run after `roofs --fixture`: `npx tsx pipeline/test/fixtures/mini/make-towers.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  formatShapeFile,
  shapeFileName,
  shapeHash,
  type Point2,
  type ShapeFile,
  type ShapeSolid
} from '../../../lib/towers/shape';
import { scoreHashes, siteOf, todayPieces } from '../../../lib/towers/site';
import { loadSolidsDb, type SolidsCommandOpts } from '../../../steps/solids';

const here = import.meta.dirname;
const mini: SolidsCommandOpts = {
  lockPath: path.join(here, 'sources.lock.json'),
  rawDir: path.join(here, 'raw'),
  byName: true,
  repoRoot: path.join(here, '../../../..'),
  fixture: true
};

const toMillimetre = (m: number) => Math.round(m * 1000) / 1000;

/** The quarter circle from east to north round (x, y), in equal straight walls. */
function quarter(x: number, y: number, radiusM: number, walls: number): Point2[] {
  return Array.from({ length: walls + 1 }, (_, i): Point2 => {
    const turn = (i / walls) * (Math.PI / 2);
    return [toMillimetre(x + radiusM * Math.cos(turn)), toMillimetre(y + radiusM * Math.sin(turn))];
  });
}

// metres from the middle of b14's footprint, which is x -3..3, y -10..10
const podium: ShapeSolid = { name: 'podium', box: [-3, -10, 0, 3, 10, 20] };
const corner = quarter(0.5, 7.5, 1.5, 5);
const fin = (x: number, y: number): ShapeSolid => ({
  name: `fin ${x < 0 ? 'west' : 'east'} ${y}`,
  box: [x - 0.5, y, 0, x + 0.5, y + 0.5, 58]
});

const db = await loadSolidsDb(mini);
try {
  const site = await siteOf(db, 'b14');
  const file: ShapeFile = {
    format: 'sfh-shape/1',
    bid: 'b14',
    lots: ['3512014'],
    sources: ['made up for the fixture'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: site.origin, angle: 0 },
    pastFootprintM: 0,
    plain: {
      solids: [
        {
          name: 'tower',
          levels: [
            { z: 0, rect: [-3, -10, 3, 10] },
            { z: 20 },
            { z: 20, rect: [-2, -4, 2, 9] },
            { z: 60 }
          ]
        }
      ]
    },
    detailed: {
      solids: [
        podium,
        {
          name: 'tower',
          levels: [{ z: 0, outline: [[-2, -4], [2, -4], ...corner, [-2, 9]] }, { z: 60 }],
          curved: [[2, 2 + corner.length - 1]]
        },
        fin(-2, -1),
        fin(-2, 3),
        fin(2, -1),
        fin(2, 3)
      ]
    }
  };
  const errors = (m: number, triangles: number) => ({ wallM: m, roofM: m, triangles });
  const today = await todayPieces(db, mini, ['b14']);
  const scored: ShapeFile = {
    ...file,
    scores: {
      hashes: { shape: shapeHash(file), ...scoreHashes(mini, site, today) },
      points: 1000,
      today: errors(1, 60),
      plain: errors(0.5, 24),
      detailed: errors(0.3, 120),
      pastFootprintM: 0,
      pastSupportM: null,
      pastSilentShare: null
    }
  };
  const folder = path.join(here, 'towers');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, shapeFileName(file)), formatShapeFile(scored));
  console.log(`towers/${shapeFileName(file)}`);
} finally {
  db.close();
}
