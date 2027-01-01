// What was measured of a tower's two shapes, put into its file and said in a line.
import type { Duck } from '../lib/duck.js';
import { keeperFor } from '../lib/kept.js';
import { keptCodeHash } from '../lib/kept-code.js';
import { todayOf } from '../lib/solids/today-inputs.js';
import { TODAY_WORK_CODE, unpackPieces } from '../lib/solids/today.js';
import { pastFallback, spaceOf } from '../lib/towers/boundary.js';
import {
  comparisonHashes,
  describePoints,
  placesOf,
  type ListedPlace
} from '../lib/towers/comparison.js';
import { shapeMesh } from '../lib/towers/join.js';
import { reviewHashes } from '../lib/towers/review-hashes.js';
import { isReviewed } from '../lib/towers/review.js';
import {
  parseShapeFile,
  shapeFileName,
  type Comparison,
  type ShapeErrors,
  type ShapeFile
} from '../lib/towers/shape.js';
import { fitsFileOf, replacedBy, siteOf, sitesOf, type RawFiles } from '../lib/towers/site.js';
import { Refused } from './buildings.js';
import { drawnLine, drawnTold, errorsTold, staleTold } from './drawn-told.js';
import { replaceShape } from './review-file.js';

type MeasuredErrors = Omit<ShapeErrors, 'roofM'> & { roofM: number | null };

/** The measures of the plain shape and the file's; null for an error no point measured. */
export interface Measured {
  points: number;
  versions: Record<'today' | 'model', MeasuredErrors>;
}

/** What a score takes of a file before anything is measured. */
export interface ScoreHeld {
  /** The places whose points are to be left out. */
  trees: ListedPlace[];
  /** All others of the review, which no tree may be mistaken for. */
  others: ListedPlace[];
}

/** What tells of the plain shapes, and where they are kept. */
export interface ScoreFiles extends RawFiles {
  repoRoot: string;
  /** `sharedCache().kept`, which `solids` keeps them in too; null keeps none past the ask. */
  keptDir: string | null;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** By tree. A hash once taken is of the code this process runs, whatever becomes of the files. */
const workCodes = new Map<string, string>();
/** Refuses a tree whose code changed since this process loaded it (`keptCodeHash`). */
function workCode(repoRoot: string): string {
  const code = workCodes.get(repoRoot) ?? keptCodeHash(repoRoot, TODAY_WORK_CODE);
  workCodes.set(repoRoot, code);
  return code;
}

type HashesNow = Comparison['hashes'] | { problem: string };

/**
 * What a comparison of each file would be held to now, by the file's name, or why that cannot be
 * told. Each is of another building. A plain shape comes from the store that `solids` keeps, under
 * the same key, or is made and kept. None is made again to be checked: each run of `solids` does
 * that.
 */
async function hashesNow(
  o: ScoreFiles,
  db: Duck,
  named: ReadonlyMap<string, ShapeFile>
): Promise<Map<string, HashesNow>> {
  const files = [...named.values()];
  const replaced = new Map(files.map((file) => [file.bid, replacedBy(file)]));
  if (replaced.size < files.length) throw new Error('two of the files are of one building');
  const sites = await sitesOf(db, replaced);
  const drawnBy = (file: ShapeFile) => [file.bid, ...replacedBy(file)];
  const bids = files.flatMap(drawnBy);
  const keeper = keeperFor({ keptDir: o.keptDir, out: (line) => console.error(line) });
  try {
    const plain = await todayOf(
      db,
      { fitsParquet: fitsFileOf(o), code: workCode(o.repoRoot) },
      { ...keeper, sample: 0 },
      bids
    );
    const rows = bids.length
      ? await db.all<{ bid: string }>(
          `SELECT DISTINCT bid FROM render_pieces WHERE bid IN (${bids.map(q).join()})`
        )
      : [];
    const hasPieces = new Set(rows.map(({ bid }) => bid));
    return new Map(
      [...named].map(([name, file]): [string, HashesNow] => {
        const site = sites.get(file.bid)!;
        if ('problem' in site) return [name, site];
        const today = drawnBy(file)
          .filter((bid) => hasPieces.has(bid))
          .flatMap((bid) => unpackPieces(plain.read(bid)));
        return [name, comparisonHashes(o, file, site, today)];
      })
    );
  } finally {
    keeper.close();
  }
}

export interface StaleScores {
  stale: { name: string; bid: string; why: string }[];
  /** A file that cannot be asked about: no such building, a file that does not parse. */
  failed: { name: string; why: string }[];
}

/** Which of the files, by name, have a comparison out of date, and why, in their order. */
export async function staleScores(
  o: ScoreFiles,
  db: Duck,
  files: ReadonlyMap<string, ShapeFile>
): Promise<StaleScores> {
  const now = await hashesNow(o, db, files);
  const scores: StaleScores = { stale: [], failed: [] };
  for (const [name, file] of files) {
    const hashes = now.get(name)!;
    if ('problem' in hashes) {
      scores.failed.push({ name, why: hashes.problem });
      continue;
    }
    const why = staleTold(file, hashes);
    if (why) scores.stale.push({ name, bid: file.bid, why });
  }
  return scores;
}

/** A packet's line that says which of the two shapes the map draws, and why. */
export async function reviewDrawn(
  o: ScoreFiles,
  db: Duck,
  { name, text }: { name: string; text: string }
): Promise<string> {
  const file = parseShapeFile(text, name);
  const now = (await hashesNow(o, db, new Map([[name, file]]))).get(name)!;
  if ('problem' in now) throw new Error(now.problem);
  return drawnLine(file, now);
}

/** The places that the file's review lists, for a score of it. */
export async function scoreHeld(o: RawFiles, db: Duck, file: ShapeFile): Promise<ScoreHeld> {
  const site = await siteOf(db, file.bid, replacedBy(file));
  return placesOf(file, reviewHashes(o, file, site));
}

/** Why no point of a building was left out as a tree. */
function whyAllCount(o: RawFiles, file: ShapeFile, site: Awaited<ReturnType<typeof siteOf>>) {
  if (!file.review) return 'nobody has reviewed it';
  if (!isReviewed(file, reviewHashes(o, file, site))) return 'its review is old';
  return file.review.excused ? 'its review excuses no tree' : 'its review lists no places';
}

/**
 * Puts what was measured into the file, unless it is a dry run, and gives both errors, what of the
 * points was left out and what is drawn, with every reason against the model: one line.
 */
export async function writeScore(
  o: ScoreFiles,
  db: Duck,
  given: {
    towersDir: string;
    name: string;
    text: string;
    measured: Measured;
    trees: Comparison['trees'];
    dryRun: boolean;
  }
): Promise<string> {
  const { towersDir, name, text, measured, trees, dryRun } = given;
  const file = parseShapeFile(text, name);
  const errorsOf = (of: 'today' | 'model'): ShapeErrors => {
    const { wallM, roofM, triangles } = measured.versions[of];
    if (roofM === null) {
      const whose = of === 'today' ? "the plain shape's" : "the model's";
      throw new Refused(`${name}: no point measures ${whose} roofs: no score`, 1);
    }
    return { wallM, roofM, triangles };
  };
  const site = await siteOf(db, file.bid, replacedBy(file));
  const beyond = pastFallback(await shapeMesh(file), spaceOf(site, file.frame));
  if (beyond) throw new Refused(`${name}: ${beyond.why}: no score`, 1);
  const hashes = (await hashesNow(o, db, new Map([[name, file]]))).get(name)!;
  if ('problem' in hashes) throw new Error(hashes.problem);
  const comparison: Comparison = {
    hashes,
    points: measured.points,
    trees,
    today: errorsOf('today'),
    model: errorsOf('model')
  };
  const scored: ShapeFile = { ...file, comparison };
  if (!dryRun) replaceShape(towersDir, file, scored, 'scored');

  const { drawn, against, why } = drawnTold({ ...file, comparison });
  const said = against.map((f) => `${f.fallback}: ${f.why}`);
  const which = trees ? '' : `, all points count: ${whyAllCount(o, file, site)}`;
  return (
    `${shapeFileName(file)}: wall / roof error in metres on ${describePoints(comparison)}${which}; ` +
    `${errorsTold(comparison)}; draws ${drawn}: ` +
    (said.join('; ') || why)
  );
}
