// The ground files of `build`: ground.bin, the locked ground-surface grid byte for byte, and
// terrain.pmtiles, drawn from it. Measures what V44 (check.ts) holds them to.
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawBody } from '../../src/lib/data/column-file';
import {
  decodeGround,
  groundAt,
  groundUnder,
  type GroundGrid
} from '../../src/lib/data/ground-codec';
import { BBOX } from '../config/map';
import { GROUND } from '../ground-config';
import { GRADE, GRADE_PROBES, GROUND_PROBES } from '../ground-probes';
import type { Duck } from '../lib/duck';
import {
  gridBounds,
  gridTiles,
  readTerrainTile,
  tileSamples,
  writeTerrain
} from '../lib/ground/terrain';
import { archiveTiles } from '../lib/pmtiles-file';

export const TERRAIN_PMTILES = 'terrain.pmtiles';
export const GROUND_BIN = 'ground.bin';
/** The golden dump of both files. */
export const GROUND_DUMP = 'ground.json';

/** The grid of a ground.bin. */
export const readGroundBin = async (file: string): Promise<GroundGrid> =>
  decodeGround(await inflateRawBody(new Uint8Array(readFileSync(file))));

/** The ground past the edge; the file does not say its zoom, so its bounds must be GROUND.far's. */
async function readFarBin(file: string): Promise<GroundGrid> {
  const far = await readGroundBin(file);
  const bounds = (b: Omit<GroundGrid, 'dm'>) => `${b.width} x ${b.height} from ${b.x0}, ${b.y0}`;
  const [is, want] = [bounds(far), bounds(GROUND.far)];
  if (is !== want)
    throw new Error(
      `the ground-surface artifact's far.bin is ${is}, GROUND.far is ${want}: ` +
        'run npm run pipeline -- ground'
    );
  return far;
}

function extremes(dm: Int16Array): { minDm: number; maxDm: number } {
  let [minDm, maxDm] = [Infinity, -Infinity];
  for (const v of dm) {
    if (v < minDm) minDm = v;
    if (v > maxDm) maxDm = v;
  }
  return { minDm, maxDm };
}

/** A probe the grid misses: the height read there and the one expected, in metres. */
export interface ProbeOff {
  name: string;
  heightM: number;
  expectedM: number;
  toleranceM: number;
}

/**
 * The probes the grid misses: GROUND_PROBES, then `grade 1` to `grade 3`, each of those at its
 * point farthest off the straight grade.
 */
export function probesOff(g: GroundGrid): ProbeOff[] {
  const isOff = (p: ProbeOff) => Math.abs(p.heightM - p.expectedM) > p.toleranceM;
  const off: ProbeOff[] = GROUND_PROBES.map((p) => ({
    name: p.name,
    heightM: groundAt(g, p.lng, p.lat),
    expectedM: p.metres,
    toleranceM: p.tolerance
  })).filter(isOff);
  GRADE_PROBES.forEach(([from, to], k) => {
    const heights = Array.from({ length: GRADE.points }, (_, i) => {
      const t = i / (GRADE.points - 1);
      return groundAt(g, from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t);
    });
    const last = heights.length - 1;
    const straight = (i: number) => heights[0] + ((heights[last] - heights[0]) * i) / last;
    const distance = (i: number) => Math.abs(heights[i] - straight(i));
    const worst = heights.reduce((at, _, i) => (distance(i) > distance(at) ? i : at), 0);
    const probe: ProbeOff = {
      name: `grade ${k + 1}`,
      heightM: heights[worst],
      expectedM: straight(worst),
      toleranceM: GRADE.toleranceM
    };
    if (isOff(probe)) off.push(probe);
  });
  return off;
}

/** Corners of BBOX off the grid. */
function cornersOff(g: GroundGrid): number {
  const [west, south, east, north] = gridBounds(g);
  let off = 0;
  for (const lng of [BBOX.w, BBOX.e])
    for (const lat of [BBOX.s, BBOX.n])
      if (lng < west || lng > east || lat < south || lat > north) off++;
  return off;
}

/** Zoom 15 samples of the archive that are not the grid's. */
async function samplesOff(g: GroundGrid, terrainFile: string): Promise<number> {
  let off = 0;
  for (const [x, y] of gridTiles(g)) {
    const drawn = await readTerrainTile(terrainFile, 15, x, y);
    tileSamples(g, x, y).forEach((v, i) => {
      if (v !== drawn[i]) off++;
    });
  }
  return off;
}

/**
 * Each building's stored ground less the median under its footprint, ascending, in metres. The
 * stored ground was read at the footprint plus its LiDAR shift, so on a slope part of a difference
 * is that shift, not an error.
 */
async function buildingDiffs(db: Duck, g: GroundGrid): Promise<number[]> {
  const rows = await db.all<{ ground_m: number; footprint: string }>(`
    SELECT r.ground_m::DOUBLE AS ground_m,
           ST_AsGeoJSON(ST_Transform(b.geom, 'EPSG:7131', 'EPSG:4326', always_xy := true))::VARCHAR
             AS footprint
    FROM bx_roofs r JOIN buildings b USING (bid)
    WHERE r.ground_m IS NOT NULL`);
  return rows
    .map((r) => {
      const shape = JSON.parse(r.footprint) as
        | { type: 'Polygon'; coordinates: number[][][] }
        | { type: 'MultiPolygon'; coordinates: number[][][][] };
      const rings = shape.type === 'Polygon' ? shape.coordinates : shape.coordinates.flat();
      return r.ground_m - groundUnder(g, rings).medianM;
    })
    .sort((a, b) => a - b);
}

function medianOf(sorted: number[]): number {
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

/**
 * With the artifact's ground.bin: copy it into outDir, draw TERRAIN_PMTILES from the copy and, past
 * its edge, from far.bin (`farFile`; null: the edge is held), which is not served. Read its zoom 15
 * back and return V44's `ground.*` counts. `boxes`: bx_roofs is loaded, so buildings' stored ground
 * is compared. `live` adds the checks only the whole map area can pass (`ground.uncovered`,
 * `ground.probes_off`) and `ground.terrain_bytes`, which varies by platform and would move the
 * fixture report; its warnings name each probe that misses. Without the artifact nothing is
 * written.
 */
export async function writeGroundFiles(a: {
  db: Duck;
  groundFile: string | null;
  farFile: string | null;
  outDir: string;
  boxes: boolean;
  live: boolean;
}): Promise<{ written: boolean; counts: Record<string, number>; warnings: string[] }> {
  if (!a.groundFile) return { written: false, counts: {}, warnings: [] };
  const groundOut = join(a.outDir, GROUND_BIN);
  const terrainOut = join(a.outDir, TERRAIN_PMTILES);
  const far = a.farFile ? await readFarBin(a.farFile) : null;
  copyFileSync(a.groundFile, groundOut);
  const grid = await readGroundBin(groundOut);
  const terrain = await writeTerrain(grid, far, terrainOut);
  const { minDm, maxDm } = extremes(grid.dm);
  const counts: Record<string, number> = {
    'ground.tiles': terrain.tiles,
    'ground.bytes': readFileSync(groundOut).length,
    'ground.min_m': minDm / 10,
    'ground.max_m': maxDm / 10,
    'ground.terrain_differs': await samplesOff(grid, terrainOut)
  };
  if (a.boxes) {
    const diffs = await buildingDiffs(a.db, grid);
    counts['ground.buildings.compared'] = diffs.length;
    counts['ground.buildings.over_1m'] = diffs.filter((d) => Math.abs(d) > 1).length;
    if (diffs.length > 0)
      counts['ground.buildings.median_diff_m'] = Math.round(medianOf(diffs) * 1000) / 1000;
  }
  const warnings: string[] = [];
  if (a.live) {
    counts['ground.terrain_bytes'] = terrain.bytes;
    counts['ground.uncovered'] = cornersOff(grid);
    const off = probesOff(grid);
    counts['ground.probes_off'] = off.length;
    for (const p of off)
      warnings.push(
        `ground probe ${p.name} reads ${p.heightM.toFixed(1)} m, ` +
          `expected ${p.expectedM.toFixed(1)} m within ${p.toleranceM} m`
      );
  }
  return { written: true, counts, warnings };
}

/**
 * Both files of a dataset, one JSON line each for the grid's header and extremes and for every
 * terrain tile in tile id order: its extremes and the sha256 of its samples (int16, little endian).
 */
export async function formatGroundDump(outDir: string): Promise<string> {
  const { x0, y0, width, height, dm } = await readGroundBin(join(outDir, GROUND_BIN));
  const lines = [JSON.stringify({ x0, y0, width, height, ...extremes(dm) })];
  const file = join(outDir, TERRAIN_PMTILES);
  for (const [z, x, y] of await archiveTiles(file)) {
    const samples = await readTerrainTile(file, z, x, y);
    const bytes = Buffer.alloc(samples.length * 2);
    samples.forEach((v, i) => bytes.writeInt16LE(v, i * 2));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    lines.push(JSON.stringify({ z, x, y, ...extremes(samples), sha256 }));
  }
  return lines.join('\n') + '\n';
}
