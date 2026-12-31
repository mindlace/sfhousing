// Moves the hand-made shapes (pipeline/towers/) with their buildings when the outlines or the boxes
// change, and carries their reviews over. docs/dev/model-review.md, "When the ground moves", has
// the steps.
//
//   npx tsx scripts/move-shapes.ts list [--towers <dir>] > before.json
//     With the old outlines and boxes locked: each file's shape hash, its building's shift, ground
//     height and footprint, whether its review is in date, and which files are not drawn. It is
//     also run in a tree that has only this file of ours, so what that tree lacks is imported
//     where `move` needs it.
//
//   npx tsx scripts/move-shapes.ts move before.json [--ids <old-to-new.json>] [--towers <dir>]
//       [--heights <json>] [--dry-run]
//     With the new outlines, boxes and roofs locked: writes each file once, with its origin, its id
//     (`--ids`: an object from old ids to new ones), what it replaces, its lots, its name and, when
//     it carries over, its review's hashes. Prints what it did as JSON. Exit 1, nothing written,
//     when a file cannot go with its building, 2 when it cannot run. A second run changes nothing.
//     A model's heights change as much as its ground did, the other way (raise-shape.ts). Files that
//     were moved before this did so get it now, but not one that was edited since or judged since:
//     `--heights`, an object from ids to true or false, says that one's heights are to be moved all
//     the same, or never. A verdict given since the move lapses then, and so does one that was
//     carried over when the heights are left.
//
// What moved is kept in pipeline/outlines/moved-shapes.json, by the building's id of now, one line
// each (`MovedShape`):
//   from, to       the frame's origin before and after, EPSG:7131; the same when it did not move
//   oldBid         the id before, when `--ids` gave another
//   lots           { before, after }, when they changed
//   replaces       { before, after }, when it changed
//   groundMovedM   metres that the building's ground rose (or sank, below 0), from 0.02 on
//   heightsMovedM  metres that were added to the model's heights for it, so that it did not rise or
//                  sink with its ground
//   heightsLeft    why they were not, so that it did: a review that had been carried over lapsed
//   inPart         { movedM, solids, of }: so many of its solids were moved by hand by as much, and
//                  the others were made on the new ground. No run moves its heights.
//   footprint      { beforeM2, lostM2, wonM2, share } of a file with a review: the footprint as the
//                  survey has it before, what it lost and won, over 5 m² together, and their share
//                  of the footprint before
//   review         carried: its verdict still counts; lapsed: judge it again; none: it had none
//   owner          true when the verdict is the owner's
//   pending        only while a run is not through, or stopped half way, or when the file was
//                  edited after one: hashes of the file's text before the move and after it. Such
//                  a file may not have been moved.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PLAN_Z_M } from '../pipeline/assayer/buildings.js';
import { planAt, toCity } from '../pipeline/assayer/plans.js';
import { writeFileAtomic } from '../pipeline/lib/atomic.js';
import { cacheRoot, sharedCache } from '../pipeline/lib/cache-root.js';
import type { Duck } from '../pipeline/lib/duck.js';
import { canonicalJson, readLock } from '../pipeline/lib/lock.js';
import { drawnShape } from '../pipeline/lib/towers/comparison.js';
import { isReviewed, outsideHash } from '../pipeline/lib/towers/review.js';
import { reviewHashes } from '../pipeline/lib/towers/review-hashes.js';
import {
  drawnTwice,
  formatShapeFile,
  parseShapeFile,
  readShapeFiles,
  shapeFileName,
  shapeHash,
  TOWERS_DIR,
  type Point2,
  type ShapeFile,
  type ShapeReview
} from '../pipeline/lib/towers/shape.js';
import { replacedBy, siteOf, type RawFiles, type TowerSite } from '../pipeline/lib/towers/site.js';
import { openCity } from '../pipeline/steps/towers-building.js';
import { ringOps } from '../src/lib/solids/rings.js';
import { NotRaised, raiseShape } from './raise-shape.js';

const ROOT = resolve(import.meta.dirname, '..');
const RECORD = join(ROOT, 'pipeline/outlines/moved-shapes.json');

/**
 * Sutro Tower, Salesforce Tower and the Transamerica Pyramid: they stand where the survey has them
 * and not on their outlines, and towers-landmarks.test.ts holds them there.
 */
export const STAYS: ReadonlySet<string> = new Set([
  'c5cbfced-fe3d-43ce-9d7a-63302127f0f9',
  '626a57f8-ccf3-497d-a764-266e91e9253d',
  'f2170db5-bfaf-4473-8ff6-b7e858d2a1b5'
]);

/**
 * The two landmarks whose reviews carry over although the points move under them: no review of
 * theirs names a tree, whose place would move along, and they stand where the survey has them, so
 * the new shift of 0 brings the points to them. The Transamerica Pyramid's review names two trees.
 */
const CARRIED_OFF_THE_POINTS: ReadonlySet<string> = new Set([
  'c5cbfced-fe3d-43ce-9d7a-63302127f0f9', // Sutro Tower
  '626a57f8-ccf3-497d-a764-266e91e9253d' // Salesforce Tower
]);

/** `origin` + shift that moved by less is the rounding of an origin to 1 mm. */
const POINTS_MOVED_M = 0.002;
/** Ground that a footprint lost and won: less is not told. */
const FOOTPRINT_CHANGED_M2 = 5;
/** A ground height that moved by less moves no heights: it is given to 1 cm, and rounds. */
const GROUND_MOVED_M = 0.02;
/** A split-off building with more of its ground than this under the shape is part of the shape. */
const UNDER_PLAN = 0.5;

type Replaced = NonNullable<ShapeFile['replaces']>[number];
interface BeforeAfter<T> {
  before: T;
  after: T;
}

/** What `list` says of a file, by its building's id. */
export interface Listed {
  file: string;
  /** `shapeHash` of the file. */
  shape: string;
  shift: Point2;
  /** What the file's heights stand over. */
  groundM: number;
  /** The footprint that `pointsHash` reads, moved to where the survey has it: rings, even-odd. */
  footprint: Point2[][];
  /** Whether it has a review, given on what is there. */
  reviewed: boolean;
  /** `reviewText` of its review, which tells it from one that is given later. */
  review?: string;
}

export interface Before {
  /** How many reviews are in date. */
  reviewed: number;
  /** How many files have no comparison; which shape is drawn there is not known. */
  notScored: number;
  /** The files whose shape is not drawn. */
  plain: string[];
  was: Record<string, Listed>;
}

/** What became of a footprint, in the survey's place, square metres. */
export interface FootprintChange {
  beforeM2: number;
  lostM2: number;
  wonM2: number;
  /** Lost and won over `beforeM2`. */
  share: number;
}

/** The top of this file tells what each of them means. */
export interface MovedShape {
  from: Point2;
  to: Point2;
  oldBid?: string;
  lots?: BeforeAfter<string[]>;
  replaces?: BeforeAfter<Replaced[]>;
  groundMovedM?: number;
  heightsMovedM?: number;
  heightsLeft?: string;
  inPart?: { movedM: number; solids: number; of: number };
  footprint?: FootprintChange;
  review: 'carried' | 'lapsed' | 'none';
  owner?: true;
  /** `again`: the file had been moved, only its heights are to be seen to, and `review` was this. */
  pending?: { before: string; after: string; again?: MovedShape['review'] };
}
/** By the building's id of now. */
export type Moved = Record<string, MovedShape>;

/** What the new outlines and boxes say of every building. */
export interface NewCity {
  outlines: ReadonlySet<string>;
  /** The lots each building stands on; one with none is absent. */
  lots: ReadonlyMap<string, readonly string[]>;
  ground: ReadonlyMap<string, { shift: Point2; groundM: number }>;
  /** Buildings that were part of the outline of another. */
  splits: readonly { bid: string; from: string }[];
}

/** Everything that stops a move, found before a file is written. */
export class Stopped extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const toHundredth = (m: number): number => Math.round(m * 100) / 100;
const toMillimetre = (m: number): number => Math.round(m * 1000) / 1000;
const quoted = (texts: readonly string[]): string =>
  texts.map((text) => `'${text.replaceAll("'", "''")}'`).join();
const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);

/** sha256 of a review without its hashes: a review that is carried over keeps it. */
const reviewText = ({ hashes: _hashes, ...review }: ShapeReview): string =>
  sha256(canonicalJson(review));

/** The footprint where the survey has it, to 1 mm. */
const inSurvey = ({ footprint, shift }: Pick<TowerSite, 'footprint' | 'shift'>): Point2[][] =>
  footprint.map((ring) =>
    ring.map(([x, y]): Point2 => [toMillimetre(x + shift[0]), toMillimetre(y + shift[1])])
  );

export async function listShapes(db: Duck, o: RawFiles, towersDir: string): Promise<Before> {
  const files = readShapeFiles(towersDir);
  const was: Record<string, Listed> = {};
  for (const [bid, file] of files) {
    const site = await siteOf(db, bid, replacedBy(file)).catch((cause: Error) => {
      throw new Error(`${shapeFileName(file)}: ${cause.message}`, { cause });
    });
    was[bid] = {
      file: shapeFileName(file),
      shape: shapeHash(file),
      shift: site.shift,
      groundM: site.groundM,
      footprint: inSurvey(site),
      reviewed: isReviewed(file, reviewHashes(o, file, site)),
      ...(file.review && { review: reviewText(file.review) })
    };
  }
  const isPlain = (file: ShapeFile) =>
    file.comparison ? drawnShape(file).fallback !== null : file.review?.verdict === 'worse';
  const all = [...files.values()];
  return {
    reviewed: Object.values(was).filter(({ reviewed }) => reviewed).length,
    notScored: all.filter(({ comparison }) => !comparison).length,
    plain: all.filter(isPlain).map(shapeFileName),
    was
  };
}

/** An object's entries, one a line. */
function linesOf(of: Readonly<Record<string, unknown>>): string {
  const lines = Object.entries(of).map(
    ([key, v]) => `${JSON.stringify(key)}: ${JSON.stringify(v)}`
  );
  return lines.length ? `{\n${lines.join(',\n')}\n}` : '{}';
}

/** What `list` prints: a line a building. */
export const beforeText = ({ was, ...counts }: Before): string =>
  `${JSON.stringify(counts).slice(0, -1)},\n"was": ${linesOf(was)}}`;

/** The file with that list in `replaces`, or without the key when it is empty. */
function replacing(file: ShapeFile, replaces: Replaced[]): ShapeFile {
  const { replaces: _before, ...rest } = file;
  return replaces.length ? { ...rest, replaces } : rest;
}

/**
 * Buildings split off the file's own, or off one that it replaces, join `replaces` when over half
 * of their ground, `underPlan`, is under the shape.
 */
export function withSplits(
  file: ShapeFile,
  splits: readonly { bid: string; from: string; underPlan: number }[]
): ShapeFile {
  const stoodOn = new Set([file.bid, ...replacedBy(file)]);
  const joined = splits.filter(
    ({ bid, from, underPlan }) => stoodOn.has(from) && !stoodOn.has(bid) && underPlan > UNDER_PLAN
  );
  return replacing(file, [...(file.replaces ?? []), ...joined.map(({ bid }) => ({ bid }))]);
}

/** Without the replaced buildings that have no outline: their ground belongs to another now. */
export const withoutGone = (file: ShapeFile, outlines: ReadonlySet<string>): ShapeFile =>
  replacing(
    file,
    (file.replaces ?? []).filter(({ bid }) => outlines.has(bid))
  );

/** The lots of the building, and in `alsoOn` the others of those it replaces; throws without. */
export function withLots(
  file: ShapeFile,
  lotsOf: ReadonlyMap<string, readonly string[]>
): ShapeFile {
  const lots = [...(lotsOf.get(file.bid) ?? [])].sort();
  if (!lots.length) throw new Error(`${shapeFileName(file)}: ${file.bid} stands on no lot`);
  const replaces = (file.replaces ?? []).map(({ bid }): Replaced => {
    const alsoOn = (lotsOf.get(bid) ?? []).filter((lot) => !lots.includes(lot)).sort();
    return alsoOn.length ? { bid, alsoOn } : { bid };
  });
  return replacing({ ...file, lots }, replaces);
}

/** The file with the new ids; a building that became one with the file's own is not replaced. */
function withIds(file: ShapeFile, idOf: (bid: string) => string): ShapeFile {
  const bid = idOf(file.bid);
  const replaces = new Map(
    (file.replaces ?? []).map((replaced) => [idOf(replaced.bid), replaced] as const)
  );
  replaces.delete(bid);
  return replacing(
    { ...file, bid },
    [...replaces].map(([id, replaced]) => ({ ...replaced, bid: id }))
  );
}

/** Reads what a move needs of the city; the splits are in the locked outlines alone. */
export async function readNewCity(
  db: Duck,
  o: Pick<RawFiles, 'lockPath' | 'rawDir' | 'byName'>
): Promise<NewCity> {
  const { outlinesFileOf } = await import('../pipeline/lib/outlines/artifact.js');
  const outlines = await db.all<{ bid: string }>('SELECT bid FROM buildings');
  const lots = await db.all<{ bid: string; lots: string[] }>(`
    SELECT bid, list_sort(list_distinct(list(parcel_id))) AS lots
    FROM render_pieces WHERE parcel_id IS NOT NULL GROUP BY bid`);
  const ground = await db.all<{ bid: string; m: number; dx: number; dy: number }>(`
    SELECT bid, ground_m::DOUBLE AS m, shift_dx::DOUBLE AS dx, shift_dy::DOUBLE AS dy
    FROM bx_roofs
    WHERE ground_m IS NOT NULL AND shift_dx IS NOT NULL AND shift_dy IS NOT NULL`);
  const file = outlinesFileOf(readLock(o.lockPath), o.rawDir, o.byName);
  return {
    outlines: new Set(outlines.map(({ bid }) => bid)),
    lots: new Map(lots.map((row) => [row.bid, row.lots])),
    ground: new Map(ground.map(({ bid, m, dx, dy }) => [bid, { shift: [dx, dy], groundM: m }])),
    splits: await db.all<{ bid: string; from: string }>(`
      SELECT bid, split_from AS "from" FROM read_parquet(${quoted([file])})
      WHERE split_from IS NOT NULL ORDER BY bid`)
  };
}

type Rings = Point2[][];
/** Clipper works to this many decimals of a metre. */
const { area, difference, region } = ringOps(6);

/** The outlines that the SQL condition picks, by building. */
async function outlinesWhere(db: Duck, condition: string): Promise<Map<string, Rings>> {
  const rows = await db.all<{ bid: string; g: string }>(
    `SELECT bid, ST_AsGeoJSON(geom) AS g FROM buildings WHERE ${condition} ORDER BY bid`
  );
  return new Map(
    rows.map(({ bid, g }) => {
      const { type, coordinates } = JSON.parse(g) as { type: string; coordinates: unknown };
      const rings = type === 'Polygon' ? (coordinates as Rings) : (coordinates as Rings[]).flat();
      return [bid, region(rings)];
    })
  );
}

const shared = (one: Rings, other: Rings): number => area(one) - area(difference(one, other));

/** The ground that the file's shape stands on, in EPSG:7131. */
const groundOf = ({ shape, frame }: ShapeFile): Rings =>
  planAt(shape, PLAN_Z_M).map((ring) => ring.map((point) => toCity(frame, point)));

/** What became of the ground of a building that is gone, by the model that stands on it. */
async function whoHolds(db: Duck, file: ShapeFile): Promise<string> {
  const plan = groundOf(file);
  const corners = plan.flat();
  if (!corners.length) return 'its shape shows no ground to look for';
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const envelope = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].join();
  const near = await outlinesWhere(db, `ST_Intersects(geom, ST_MakeEnvelope(${envelope}))`);
  const whole = ringOps(6).union(plan);
  const [most] = [...near]
    .map(([bid, rings]) => ({ bid, share: shared(whole, rings) / area(whole) }))
    .filter(({ share }) => share > 0.005)
    .sort((a, b) => b.share - a.share);
  return most
    ? `${most.bid} holds ${Math.round(100 * most.share)}% of its ground`
    : 'no outline holds its ground';
}

/** What the footprint lost and won since `list`; null when it is too little to tell. */
function footprintChange(before: Rings, now: Rings): FootprintChange | null {
  const [old, made] = [region(before), region(now)];
  const [beforeM2, lostM2] = [area(old), area(difference(old, made))];
  const wonM2 = area(difference(made, old));
  if (lostM2 + wonM2 <= FOOTPRINT_CHANGED_M2) return null;
  const rounded = (v: number, steps: number) => Math.round(v * steps) / steps;
  return {
    beforeM2: rounded(beforeM2, 100),
    lostM2: rounded(lostM2, 100),
    wonM2: rounded(wonM2, 100),
    share: rounded((lostM2 + wonM2) / beforeM2, 1000)
  };
}

/** Why the verdict does not hold for the file as it is moved, or null. `movedM`: `pointsMovedM`. */
function lapsesBy(
  file: ShapeFile,
  made: ShapeFile,
  movedM: number,
  { reviewed }: Listed,
  idOf: (bid: string) => string
): string | null {
  if (!reviewed) return 'it was out of date before the move';
  const { shape, outside } = file.review!.hashes;
  if (outside !== outsideHash(file)) return 'its `outside` changed after the list';
  if (shape !== shapeHash(file)) return 'its review changed after the list';
  const [before, after] = [replacedBy(file).map(idOf), replacedBy(made)];
  const joined = after.filter((bid) => !before.includes(bid));
  if (joined.length) return `it now replaces ${joined.join(', ')}`;
  const left = before.filter((bid) => !after.includes(bid));
  if (left.length) return `it no longer replaces ${left.join(', ')}`;
  return movedM > POINTS_MOVED_M && !CARRIED_OFF_THE_POINTS.has(file.bid)
    ? `the points moved ${toHundredth(movedM)} m under it`
    : null;
}

export interface MoveOptions {
  db: Duck;
  o: RawFiles;
  city: NewCity;
  towersDir: string;
  recordPath: string;
  before: Before;
  /** From old ids to new ones. */
  ids?: Readonly<Record<string, string>>;
  /** By the ids of now: whether to move the heights of a file that is left otherwise, or never. */
  heights?: Readonly<Record<string, boolean>>;
  dryRun?: boolean;
  /** Called before each file is written, with its name. */
  beforeWrite?: (name: string) => void;
}

/** What `move` prints; the files by the names they have now. */
export interface MoveReport {
  /** How many files were written. */
  files: number;
  /** Of those, how many got another origin. */
  moved: number;
  /** How many an earlier run had done. */
  already: number;
  /** How many reviews carried over. */
  carried: number;
  renamed: { from: string; to: string }[];
  /** The files left as they are, and why. */
  left: { file: string; why: string }[];
  /** The reviews that do not count any more; `owner`: the verdict is the owner's. */
  reviewAgain: { file: string; why: string; owner?: true }[];
  /** The models whose ground rose or sank, and why the heights of one were `left` as they were. */
  ground: { file: string; movedM: number; left?: string; owner?: true }[];
  /** The files with a review whose footprint changed, the largest share first. */
  footprints: ({ file: string; owner?: true } & FootprintChange)[];
  /** The landmarks whose reviews carried over, and how far the points moved under them. */
  landmarks: { file: string; pointsMovedM: number; owner?: true }[];
  /** With `--dry-run`: what would be recorded. */
  record?: Moved;
}

/** A file as it is on disk. */
interface OnDisk {
  name: string;
  text: string;
  file: ShapeFile;
}
interface Planned extends OnDisk {
  made: ShapeFile;
  madeText: string;
  entry: MovedShape;
  /** Why its review lapses. */
  lapses: string | null;
  /** How far the points moved under the model. */
  pointsMovedM: number;
  /** An earlier run had moved the file and only its heights are seen to: its entry before. */
  again?: MovedShape;
}

function readFolder(dir: string): OnDisk[] {
  const names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  return names.sort().map((name) => {
    const text = readFileSync(join(dir, name), 'utf8');
    return { name, text, file: parseShapeFile(text, name) };
  });
}

const readRecord = (path: string): Moved =>
  existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Moved) : {};

function writeRecord(path: string, record: Moved): void {
  const sorted = Object.keys(record).sort();
  writeFileAtomic(
    path,
    `${linesOf(Object.fromEntries(sorted.map((bid) => [bid, record[bid]])))}\n`
  );
}

/** Through git where it knows the file, so that the change shows as a rename. */
function rename(dir: string, from: string, to: string): void {
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', from], { cwd: dir, stdio: 'ignore' });
  } catch {
    renameSync(join(dir, from), join(dir, to));
    return;
  }
  execFileSync('git', ['mv', '--', from, to], { cwd: dir });
}

/** The file as it was before it was moved, but for its review. */
function asListed(file: ShapeFile, entry: MovedShape): ShapeFile {
  const { oldBid: bid = file.bid, from, lots, replaces } = entry;
  const old = { ...file, bid, lots: lots?.before ?? file.lots };
  const placed = { ...old, frame: { ...file.frame, origin: from } };
  return replaces ? replacing(placed, replaces.before) : placed;
}

type Heights = Pick<MovedShape, 'groundMovedM' | 'heightsMovedM' | 'heightsLeft'>;

/** The file over ground that rose by `roseM`: its heights the other way, or as they are, and why. */
function overGround(file: ShapeFile, roseM: number, stays = false): [ShapeFile, Heights] {
  if (Math.abs(roseM) < GROUND_MOVED_M) return [file, {}];
  if (stays) return [file, { groundMovedM: roseM, heightsLeft: 'told to' }];
  try {
    const raised = raiseShape(file, -roseM);
    return [raised, { groundMovedM: roseM, heightsMovedM: -roseM }];
  } catch (e) {
    if (!(e instanceof NotRaised)) throw e;
    return [file, { groundMovedM: roseM, heightsLeft: e.message }];
  }
}

/** Why a review lapses whose model rose or sank with its ground. */
const offThePoints = (roseM: number): string =>
  `its heights were left, ${Math.abs(roseM)} m too ${roseM > 0 ? 'high' : 'low'} over the points`;

/** A problem for each building that two of the files draw, as they will be. */
function claimedTwice(files: readonly ShapeFile[]): string[] {
  const byBid = Map.groupBy(files, ({ bid }) => bid);
  const twice = [...byBid].flatMap(([bid, of]) =>
    of.length > 1 ? `${of.map(shapeFileName).join(' and ')}: both would draw ${bid}` : []
  );
  const first = new Map([...byBid].map(([bid, [file]]) => [bid, file]));
  return [...twice, ...drawnTwice(first).map(({ problem }) => problem)];
}

/**
 * Moves the files of the folder with their buildings. Every file is worked out and checked before
 * the first is written: throws `Stopped` with all that is wrong.
 */
export async function moveShapes(options: MoveOptions): Promise<MoveReport> {
  const { db, o, city, towersDir, recordPath, before, dryRun, beforeWrite } = options;
  const { ids = {}, heights = {} } = options;
  const idOf = (bid: string): string => (Object.hasOwn(ids, bid) ? ids[bid] : bid);
  const onDisk = readFolder(towersDir);
  const record = readRecord(recordPath);
  const [problems, planned, finals]: [string[], Planned[], ShapeFile[]] = [[], [], []];
  const report: MoveReport = {
    ...{ files: 0, moved: 0, already: 0, carried: 0 },
    ...{ renamed: [], left: [], reviewAgain: [], ground: [], footprints: [], landmarks: [] }
  };
  /** Written by a run that stopped before it could say so. */
  const written: string[] = [];

  const splitRings = await outlinesWhere(
    db,
    `bid IN (${quoted(['', ...splitsOf(onDisk, city, idOf)])})`
  );

  /**
   * The file with the hashes of its review as they are over that ground. Over the ground from before
   * the move they are those of another place, and the review is old.
   */
  const withHashes = (file: ShapeFile, site: TowerSite, groundM: number): ShapeFile => {
    const hashes = reviewHashes(o, file, { ...site, groundM });
    return { ...file, review: { ...file.review!, hashes } };
  };

  /** The file as it goes with its building; throws what is wrong with it. */
  async function plan(disk: OnDisk, listed: Listed): Promise<Planned> {
    const { name, text, file } = disk;
    const now = city.ground.get(idOf(file.bid));
    if (!now) throw new Error(`${name}: the boxes have no ground height or shift for its building`);
    const placed: ShapeFile = {
      ...withIds(file, idOf),
      frame: { ...file.frame, origin: originAt(file, listed.shift, now.shift) }
    };
    const ground = groundOf(placed);
    const splits = city.splits.flatMap(({ bid, from }) => {
      const rings = splitRings.get(bid);
      return rings && [placed.bid, ...replacedBy(placed)].includes(idOf(from))
        ? { bid, from: idOf(from), underPlan: shared(rings, ground) / area(rings) }
        : [];
    });
    const settled = withoutGone(withSplits(placed, splits), city.outlines);
    const roseM = toMillimetre(now.groundM - listed.groundM);
    const stays = heights[settled.bid] === false;
    const [raised, ofGround] = overGround(withLots(settled, city.lots), roseM, stays);
    let made = raised;

    const [was, is] = [file, made].map(({ frame }) => frame.origin);
    const pointsMovedM = Math.hypot(
      ...[0, 1].map((k) => is[k] + now.shift[k] - was[k] - listed.shift[k])
    );
    const lapsed = file.review ? lapsesBy(file, made, pointsMovedM, listed, idOf) : null;
    const isOff = !!file.review && lapsed === null && ofGround.heightsLeft !== undefined;
    const lapses = isOff ? offThePoints(roseM) : lapsed;
    let footprint: FootprintChange | null = null;
    if (file.review) {
      const site = await siteOf(db, made.bid, replacedBy(made));
      footprint = footprintChange(listed.footprint, inSurvey(site));
      if (lapsed === null) made = withHashes(made, site, isOff ? listed.groundM : site.groundM);
    }
    const madeText = formatShapeFile(made);
    const read = parseShapeFile(madeText, shapeFileName(made));
    if (!same(read.shape, made.shape) || !same(read.described, made.described))
      throw new Error(`${name}: its shape would change`);

    const [oldReplaces, newReplaces] = [file.replaces ?? [], made.replaces ?? []];
    const entry: MovedShape = {
      from: file.frame.origin,
      to: made.frame.origin,
      ...(made.bid !== file.bid && { oldBid: file.bid }),
      ...(!same(file.lots, made.lots) && { lots: { before: file.lots, after: made.lots } }),
      ...(!same(oldReplaces, newReplaces) && {
        replaces: { before: oldReplaces, after: newReplaces }
      }),
      ...ofGround,
      ...(footprint && { footprint }),
      review: file.review ? (lapses === null ? 'carried' : 'lapsed') : 'none',
      ...(file.review?.by === 'owner' && { owner: true as const })
    };
    return { ...disk, text, made, madeText, entry, lapses, pointsMovedM };
  }

  /** Of a file that was moved, whether its ground is to be seen to yet, and its new entry and text. */
  async function planAgain(disk: OnDisk, done: MovedShape): Promise<Planned | MovedShape | null> {
    const { file, text } = disk;
    const told = Object.hasOwn(heights, file.bid) ? heights[file.bid] : undefined;
    if (done.heightsMovedM !== undefined || (done.heightsLeft && !told)) return null;
    const oldBid = done.oldBid ?? file.bid;
    const listed = Object.hasOwn(before.was, oldBid) ? before.was[oldBid] : undefined;
    const now = city.ground.get(file.bid);
    if (!listed || !now) return null;
    const roseM = toMillimetre(now.groundM - listed.groundM);
    if (Math.abs(roseM) < GROUND_MOVED_M) return null;
    const { heightsLeft: _left, ...entry } = done;
    const leave = (heightsLeft: string) => ({ ...entry, groundMovedM: roseM, heightsLeft });

    const site = await siteOf(db, file.bid, replacedBy(file));
    const inDate = !!file.review && isReviewed(file, reviewHashes(o, file, site));
    const isEdited = shapeHash(asListed(file, done)) !== listed.shape;
    const isListed = inDate && !isEdited && done.review === 'carried';
    const isCarried = isListed && reviewText(file.review!) === listed.review;
    /** On the heights that the file has now. */
    const isGivenSince = inDate && !isCarried && !(isListed && listed.review === undefined);
    if (!told) {
      if (isEdited) return leave('edited since it was moved');
      if (isGivenSince) return leave('judged since it was moved');
    }
    const [raised, ofGround] = overGround(file, roseM, told === false);
    const isLeft = ofGround.heightsLeft !== undefined;
    // one given since was given where the model stands now
    if (isLeft && (!inDate || isGivenSince)) return { ...entry, ...ofGround };

    let lapses: string | null = null;
    if (isLeft) lapses = offThePoints(roseM);
    else if (isGivenSince) lapses = 'it was given after the file was moved, on the heights of then';
    else if (inDate && !isCarried)
      lapses = 'the list does not say whether it was given before the file was moved';
    let made = raised;
    if (inDate) made = withHashes(raised, site, lapses === null ? site.groundM : listed.groundM);
    const ofReview = lapses !== null && {
      review: 'lapsed' as const,
      ...(file.review!.by === 'owner' && { owner: true as const })
    };
    return {
      ...{ ...disk, text, made, madeText: formatShapeFile(made) },
      ...{ entry: { ...entry, ...ofGround, ...ofReview }, lapses, pointsMovedM: 0, again: done }
    };
  }
  /** Files that keep their text and get another entry. */
  const reentered: { name: string; bid: string; entry: MovedShape }[] = [];

  const bids = new Set(onDisk.map(({ file }) => file.bid));
  for (const disk of onDisk) {
    const { name, text, file } = disk;
    const bid = idOf(file.bid);
    const done = Object.hasOwn(record, file.bid) ? record[file.bid] : undefined;
    const entry = done ?? (Object.hasOwn(record, bid) ? record[bid] : undefined);
    // a file with the old id is not the one that was moved, wherever it stands
    if (entry && !entry.pending && !(done && same(file.frame.origin, entry.to))) {
      problems.push(
        `${name}: the record has ${bid} as moved to ${entry.to.join(', ')}, and this file ` +
          `${done ? `stands at ${file.frame.origin.join(', ')}` : `has its old id`}: is it of ` +
          'another folder?'
      );
      finals.push(file);
      continue;
    }
    const pending = entry?.pending;
    const isWritten = pending?.after === sha256(text) && pending.before !== pending.after;
    if (isWritten) written.push(file.bid);
    const isAgain = pending?.again && pending.before === sha256(text);
    if (done && !isWritten && (!pending || isAgain)) {
      const { pending: _pending, ...entry } = done;
      if (isAgain) {
        entry.review = pending.again!;
        delete entry.heightsMovedM;
        delete entry.heightsLeft;
      }
      if (entry.inPart && heights[bid]) {
        const { movedM, solids, of } = entry.inPart;
        const what = `${solids} of its ${of} solids were moved by ${movedM} m by hand`;
        report.left.push({ file: name, why: `${what} already: no run moves them again` });
      }
      const next = entry.inPart ? null : await planAgain(disk, entry);
      if (next && 'made' in next) {
        planned.push(next);
        finals.push(next.made);
        continue;
      }
      if (next) reentered.push({ name, bid, entry: next });
    }
    if (isWritten || (done && (!pending || isAgain))) {
      report.already++;
      finals.push(file);
      continue;
    }
    const leave = (why: string) => {
      report.left.push({ file: name, why });
      finals.push(file);
    };
    if (pending && pending.before !== sha256(text)) {
      leave('edited after a run that stopped half way');
      continue;
    }
    // a run may have stopped between the new name and the new text
    if (!pending && name !== shapeFileName(file))
      problems.push(`${name}: its building and lots make the name ${shapeFileName(file)}`);
    const listed = Object.hasOwn(before.was, file.bid) ? before.was[file.bid] : undefined;
    if (!city.outlines.has(bid)) {
      // the outlines are at the survey, and so is the model once its old shift is in its origin
      const origin = listed ? originAt(file, listed.shift, [0, 0]) : file.frame.origin;
      const held = await whoHolds(db, { ...file, frame: { ...file.frame, origin } });
      problems.push(`${name}: the new outlines have no building ${bid}; ${held}`);
      finals.push(file);
    } else if (bid !== file.bid && bids.has(bid)) {
      problems.push(`${name}: it would get the id ${bid}, which another file has`);
      finals.push(file);
    } else if (listed?.shape !== shapeHash(file)) leave('not the file that was listed');
    else
      try {
        const one = await plan(disk, listed);
        planned.push(one);
        finals.push(one.made);
      } catch (error) {
        problems.push((error as Error).message);
        finals.push(file);
      }
  }
  if (!problems.length) problems.push(...claimedTwice(finals));
  if (problems.length) throw new Stopped(problems);

  if (dryRun)
    report.record = Object.fromEntries([
      ...planned.map((one) => [one.made.bid, one.entry] as const),
      ...reentered.map(({ bid, entry }) => [bid, entry] as const)
    ]);
  else if (planned.length || written.length || reentered.length) {
    for (const bid of written) delete record[bid].pending;
    for (const { bid, entry } of reentered) record[bid] = entry;
    for (const { made, text, madeText, entry, again } of planned) {
      const hashes = { before: sha256(text), after: sha256(madeText) };
      record[made.bid] = {
        ...entry,
        pending: { ...hashes, ...(again && { again: again.review }) }
      };
    }
    // before any file: a run that stops from here on is gone on with by what the entries say
    writeRecord(recordPath, record);
  }
  const tellGround = (file: string, { groundMovedM, heightsLeft, owner }: MovedShape) => {
    if (groundMovedM === undefined) return;
    const left = heightsLeft !== undefined && { left: heightsLeft };
    report.ground.push({ file, movedM: groundMovedM, ...left, ...(owner && { owner }) });
  };
  for (const { name, entry } of reentered) tellGround(name, entry);
  for (const one of planned) {
    const { name, text, file, made, madeText, entry, lapses, pointsMovedM, again } = one;
    const owner = entry.owner && { owner: entry.owner };
    const newName = shapeFileName(made);
    if (!dryRun) {
      beforeWrite?.(name);
      if (readFileSync(join(towersDir, name), 'utf8') !== text) {
        if (again) record[made.bid] = again;
        else delete record[made.bid];
        report.left.push({ file: name, why: 'edited while the files were moved' });
        continue;
      }
      if (name !== newName) rename(towersDir, name, newName);
      writeFileAtomic(join(towersDir, newName), madeText);
      record[made.bid] = entry;
    }
    report.files++;
    tellGround(newName, entry);
    if (lapses !== null) report.reviewAgain.push({ file: newName, why: lapses, ...owner });
    if (again) {
      if (lapses === null && !same(made.review, file.review)) report.carried++;
      continue;
    }
    if (!same(entry.from, entry.to)) report.moved++;
    if (entry.review === 'carried') report.carried++;
    if (name !== newName) report.renamed.push({ from: name, to: newName });
    if (entry.footprint) report.footprints.push({ file: newName, ...entry.footprint, ...owner });
    if (entry.review === 'carried' && CARRIED_OFF_THE_POINTS.has(file.bid))
      report.landmarks.push({ file: newName, pointsMovedM: toHundredth(pointsMovedM), ...owner });
  }
  report.footprints.sort((a, b) => b.share - a.share);
  if (!dryRun && planned.length) writeRecord(recordPath, record);
  return report;
}

/** The split-off buildings that one of the files may have to stand in for. */
function splitsOf(onDisk: readonly OnDisk[], city: NewCity, idOf: (bid: string) => string) {
  const stoodOn = new Set(onDisk.flatMap(({ file }) => [file.bid, ...replacedBy(file)].map(idOf)));
  return city.splits.filter(({ from }) => stoodOn.has(idOf(from))).map(({ bid }) => bid);
}

/** Origin and shift together stay, and with them the model's place among the survey's points. */
function originAt({ bid, frame }: ShapeFile, before: Point2, now: Point2): Point2 {
  const [x, y] = frame.origin;
  return STAYS.has(bid)
    ? [x, y]
    : [toMillimetre(x + before[0] - now[0]), toMillimetre(y + before[1] - now[1])];
}

const USAGE = `usage: move-shapes.ts list [--towers <dir>]
       move-shapes.ts move <before.json> [--ids <old-to-new.json>] [--towers <dir>]
           [--heights <json>] [--dry-run]`;

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ids: { type: 'string' },
      heights: { type: 'string' },
      towers: { type: 'string', default: TOWERS_DIR },
      'dry-run': { type: 'boolean', default: false }
    }
  });
  const [mode, beforePath] = positionals;
  const ofMove = values.ids ?? values.heights ?? values['dry-run'];
  const isList = mode === 'list' && positionals.length === 1 && !ofMove;
  if (!isList && !(mode === 'move' && positionals.length === 2)) {
    console.error(USAGE);
    return 2;
  }
  const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
  const before = isList ? null : (readJson(beforePath) as Before);
  if (
    before &&
    Object.values(before.was).some(
      ({ groundM, footprint }) => !Number.isFinite(groundM) || !Array.isArray(footprint)
    )
  )
    throw new Error(
      `${beforePath}: no ground heights or footprints: make it with move-shapes.ts list`
    );
  const ids = values.ids ? (readJson(values.ids) as Record<string, string>) : {};
  const heights = values.heights ? (readJson(values.heights) as Record<string, boolean>) : {};

  const o = {
    lockPath: join(ROOT, 'pipeline/sources.lock.json'),
    rawDir: sharedCache(cacheRoot()).raw,
    byName: false,
    repoRoot: ROOT,
    err: console.error
  };
  const db = await openCity(o, join(ROOT, 'pipeline/.cache/towers'));
  try {
    const towersDir = resolve(values.towers);
    const said = before
      ? JSON.stringify(
          await moveShapes({
            ...{ db, o, towersDir, before, ids, heights, dryRun: values['dry-run'] },
            city: await readNewCity(db, o),
            recordPath: RECORD
          }),
          null,
          2
        )
      : beforeText(await listShapes(db, o, towersDir));
    console.log(said);
    return 0;
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
    console.error(`${error.message}\n${error.problems.length} to settle first; nothing is written`);
    return 1;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 2;
    }
  );
