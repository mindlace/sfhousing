// `npx tsx scripts/tower-report.ts <lockPath> [--json]`: what became of each hand-made tower: a
// line each with its lots, name, review and comparison (from its shape file: the wall and the roof
// errors of today's shape and of its own, on how many points), whether the locked building-solids
// draw it or today's shape and why, how far it passes its footprint and the
// neighbours it stands in (buildings.parquet). An overlap over `TOWERS.overlapLookM2` is marked
// `look`. A review of something else than what is there now is said to be out of date, so that an
// owner's `draw` in it does not decide. Whether the points moved is read from the comparison, which
// `solids` holds to the sources; after a change of sources run `scripts/assay score --stale` first.
// A solids artifact older than this tree's shapes, code or sources is said on stderr. A report,
// never a gate; exit 2 when it cannot run. (docs/dev/lot-solids.md, pipeline/towers/README.md)
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck } from '../pipeline/lib/duck';
import { readLock } from '../pipeline/lib/lock';
import {
  solidsFilesOf,
  solidsLockProblem,
  solidsStaleWarnings
} from '../pipeline/lib/solids/artifact';
import { describeErrors, describePoints } from '../pipeline/lib/towers/comparison';
import { describeDrawn, isReviewed, outsideHash } from '../pipeline/lib/towers/review';
import {
  readShapeFiles,
  shapeFileName,
  shapeHash,
  TOWERS_DIR,
  type Comparison,
  type ShapeFile,
  type ShapeReview
} from '../pipeline/lib/towers/shape';
import { shapesHash } from '../pipeline/lib/towers/shapes-hash';
import { solidsCodeHash } from '../pipeline/lib/version';
import { TOWERS } from '../pipeline/solids-config';
import { LIDAR_LOCK, readLidarLock } from '../pipeline/sources/lidar';

export interface TowerRow {
  file: string;
  lots: string[];
  name: string | null;
  /** Null for a shape that nobody has reviewed. */
  review: (Pick<ShapeReview, 'verdict' | 'by' | 'date'> & { outOfDate: boolean }) | null;
  /** Null for a shape that nobody has scored. */
  comparison: Omit<Comparison, 'hashes'> | null;
  /** Null when the solids were made without the file. */
  drawn: 'today' | 'model' | null;
  /** Why the model is not drawn; null when it is. */
  why: string | null;
  /** Metres; null when the model is not drawn. */
  pastFootprintM: number | null;
  /** The neighbours it stands in; `look` when a person has to. */
  overlaps: { bid: string; areaM2: number; look: boolean }[];
}

interface BuildingRow {
  bid: string;
  /** Why the model is not drawn. */
  model_reason: string | null;
  model_past_m: number | null;
  model_overlaps: { bid: string; area_m2: number }[] | null;
}

function whyNotDrawn({ review }: ShapeFile, { model_reason: reason }: BuildingRow): string | null {
  if (reason === null) return null;
  if (reason === 'worse' && review) return `worse: ${review.why}`;
  return reason === 'score' ? 'no closer to the points' : `the model fell back: ${reason}`;
}

/** The file's review as the report has it. */
function reviewOf(file: ShapeFile): TowerRow['review'] {
  const { review, comparison } = file;
  if (!review) return null;
  const { verdict, by, date, hashes } = review;
  // with no comparison nothing here tells of the points
  const { points } = comparison?.hashes ?? hashes;
  const now = { shape: shapeHash(file), outside: outsideHash(file), points };
  return { verdict, by, date, outOfDate: !isReviewed(file, now) };
}

/** A row a shape file, in the files' order. */
export async function towerReport(i: {
  files: ReadonlyMap<string, ShapeFile>;
  /** The artifact's buildings.parquet. */
  buildings: string;
}): Promise<TowerRow[]> {
  const db = await openDuck();
  let built: Map<string, BuildingRow>;
  try {
    const rows = await db.all<BuildingRow>(`
      SELECT bid, model_reason, model_past_m, model_overlaps
      FROM read_parquet('${i.buildings.replaceAll("'", "''")}')
      WHERE method = 'modelled' OR model_reason IS NOT NULL`);
    built = new Map(rows.map((r) => [r.bid, r]));
  } finally {
    db.close();
  }
  return [...i.files].map(([bid, file]): TowerRow => {
    const own = built.get(bid);
    const { comparison } = file;
    return {
      file: shapeFileName(file),
      lots: file.lots,
      name: file.name?.text ?? null,
      review: reviewOf(file),
      comparison: comparison
        ? {
            points: comparison.points,
            trees: comparison.trees,
            today: comparison.today,
            model: comparison.model
          }
        : null,
      drawn: own ? (own.model_reason === null ? 'model' : 'today') : null,
      why: own ? whyNotDrawn(file, own) : 'the solids were made without this file',
      pastFootprintM: own?.model_past_m ?? null,
      overlaps: (own?.model_overlaps ?? []).map(({ bid: neighbour, area_m2: areaM2 }) => ({
        bid: neighbour,
        areaM2,
        look: areaM2 > TOWERS.overlapLookM2
      }))
    };
  });
}

/** A line a tower. */
export function formatTowerReport(rows: readonly TowerRow[]): string {
  const lines = rows.map((r) => {
    const drawn = r.drawn && `draws ${describeDrawn(r.drawn)}`;
    const { verdict, by, date, outOfDate } = r.review ?? {};
    const overlaps = r.overlaps.map(
      (o) => `${o.bid} ${o.areaM2.toFixed(2)} m²${o.look ? ' look' : ''}`
    );
    return [
      `${r.file}${r.name ? ` ${r.name}` : ''}, lots ${r.lots.join(', ')}`,
      r.review ? `${verdict} by ${by}, ${date}${outOfDate ? ', out of date' : ''}` : 'not reviewed',
      r.comparison
        ? `wall / roof error in metres on ${describePoints(r.comparison)}, ` +
          describeErrors(r.comparison)
        : 'not scored',
      [drawn, r.why].filter((part) => part !== null).join(': '),
      r.pastFootprintM === null ? [] : `${r.pastFootprintM.toFixed(2)} m past the footprint`,
      overlaps.length ? `stands in ${overlaps.join(', ')}` : []
    ]
      .flat()
      .join('; ');
  });
  return lines.join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const lockPath = argv.find((a) => !a.startsWith('--'));
  if (!lockPath || !existsSync(lockPath)) {
    console.error('usage: tower-report.ts <lockPath> [--json]');
    return 2;
  }
  const lock = readLock(lockPath);
  const problem = solidsLockProblem(lock);
  if (problem) {
    console.error(problem);
    return 2;
  }
  const solids = solidsFilesOf(lock, sharedCache().raw, false);
  if (!solids || !existsSync(solids.buildings)) {
    console.error(`no building-solids for ${lockPath}: run npm run pipeline -- solids`);
    return 2;
  }
  // an edited file beside what the older one drew: say so
  const files = readShapeFiles(TOWERS_DIR);
  const code = await solidsCodeHash(resolve(import.meta.dirname, '..'));
  for (const line of solidsStaleWarnings(
    lock,
    readLidarLock(LIDAR_LOCK.live),
    code,
    shapesHash(files)
  ))
    console.error(line);
  const rows = await towerReport({
    files,
    buildings: solids.buildings
  });
  console.log(argv.includes('--json') ? JSON.stringify(rows) : formatTowerReport(rows));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
  );
