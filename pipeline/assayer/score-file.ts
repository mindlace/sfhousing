// What was measured of a tower's two shapes, put into its file and said in a line.
import { join } from 'node:path';
import { writeFileAtomic } from '../lib/atomic.js';
import { canonicalJson } from '../lib/lock.js';
import { pastFallback, spaceOf } from '../lib/towers/boundary.js';
import { pastFootprint } from '../lib/towers/check.js';
import {
  describeDrawn,
  describeError,
  drawnVersions,
  scoreFallbacks
} from '../lib/towers/scores.js';
import {
  formatShapeFile,
  shapeFileName,
  shapeHash,
  toFrame,
  type ShapeFile,
  type VersionScore
} from '../lib/towers/shape.js';
import type { TowerSite } from '../lib/towers/site.js';
import type { LocalMesh } from '../lib/towers/solids.js';
import { readShape, Refused } from './buildings.js';

/** The measures of today's shape and the file's; null for an error no point measured. */
export interface Measured {
  points: number;
  pastSupportM: number | null;
  pastSilentShare: number | null;
  versions: Record<
    'today' | 'model',
    { wallM: number | null; roofM: number | null; triangles: number }
  >;
}

/** What a file's scores take of its tower besides the measures. */
export interface ScoredTower {
  readSite(): Promise<Pick<TowerSite, 'footprint' | 'lots'>>;
  /** The file's shape as it is drawn. */
  mesh(): Promise<LocalMesh | undefined>;
  hashes(): Promise<{ today: string; points: string }>;
}

/** The file with what was measured, its hashes and its distance past the footprint. */
export async function withScores(
  tower: ScoredTower,
  file: ShapeFile,
  measured: Measured
): Promise<ShapeFile> {
  const name = shapeFileName(file);
  const known = (version: 'today' | 'model'): VersionScore => {
    const { wallM, roofM, triangles } = measured.versions[version];
    if (roofM === null) {
      const whose = version === 'today' ? "today's" : "the model's";
      throw new Refused(`${name}: no point measures ${whose} roofs: no score`, 1);
    }
    return { wallM, roofM, triangles };
  };
  const site = await tower.readSite();
  const mesh = (await tower.mesh())!;
  const beyond = pastFallback(mesh, spaceOf(site, file.frame));
  if (beyond) throw new Refused(`${name}: ${beyond.why}: no score`, 1);
  const { furthestM } = pastFootprint(
    mesh,
    site.footprint.map((ring) => ring.map((p) => toFrame(file.frame, p)))
  );
  const pastFootprintM = Math.round(furthestM * 10) / 10;
  const measuredFile: ShapeFile = { ...file, pastFootprintM };
  return {
    ...measuredFile,
    scores: {
      hashes: { shape: shapeHash(measuredFile), ...(await tower.hashes()) },
      points: measured.points,
      today: known('today'),
      model: known('model'),
      pastFootprintM,
      pastSupportM: measured.pastSupportM,
      pastSilentShare: measured.pastSilentShare
    }
  };
}

/** A tower's errors and what is drawn, with every reason the scores give against it: one line. */
export function describeScores(file: ShapeFile): string {
  const { points, today, model, pastFootprintM, pastSupportM } = file.scores!;
  const silent = Math.round((file.scores!.pastSilentShare ?? 0) * 100);
  const errors = Object.entries({ today, model }).map(
    ([version, { wallM, roofM }]) => `${version} ${describeError(wallM)} / ${describeError(roofM)}`
  );
  const support =
    pastSupportM === null
      ? ''
      : `, its walls there ${pastSupportM} m from a point, ${silent}% of them with none within 1 m`;
  const against = scoreFallbacks(file).map((f) => `${f.fallback}: ${f.why}`);
  const drawn = against.length ? 'today' : 'model';
  const why = against.join('; ') || drawnVersions(file).why;
  return (
    `${shapeFileName(file)}: wall / roof error in metres on ${points} points: ${errors.join(', ')}; ` +
    `${pastFootprintM} m past the footprint${support}; draws ${describeDrawn(drawn)}: ${why}`
  );
}

/** Writes a file in place of the one it was made from; refuses when that has changed meanwhile. */
export function replaceShape(dir: string, file: ShapeFile, made: ShapeFile, work: string): void {
  const name = shapeFileName(file);
  if (canonicalJson(readShape(dir, name)) !== canonicalJson(file))
    throw new Refused(`${name}: changed while it was ${work}, so nothing is written`, 1);
  writeFileAtomic(join(dir, name), formatShapeFile(made));
}

/** Writes the scored file in place of the one that was measured. */
export const writeScored = (dir: string, file: ShapeFile, scored: ShapeFile): void =>
  replaceShape(dir, file, scored, 'scored');
