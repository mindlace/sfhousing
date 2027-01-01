// What the assayer's server asks a Node worker, and the answers: one function an ask.
import { join } from 'node:path';
import type { Duck } from '../lib/duck.js';
import { shapeMesh } from '../lib/towers/join.js';
import {
  drawnTwice,
  parseShapeFile,
  shapeFileName,
  type Comparison,
  type DrawnBy,
  type ShapeFile
} from '../lib/towers/shape.js';
import { replacedBy, siteOf, todayPieces, type TowerSite } from '../lib/towers/site.js';
import { buildingsAt, gridCorners, smallFits } from '../steps/towers-building.js';
import {
  allShapeNames,
  alsoDrawn,
  begunShapes,
  bidOf,
  describeBuilding,
  findBuilding,
  linesToModel,
  newFile,
  readShape,
  Refused,
  shapeFileNames,
  shapesIn,
  type Draft
} from './buildings.js';
import { checkShape } from './check.js';
import { bytesOf, cornersOf } from './corners.js';
import { foldFile } from './fold-file.js';
import { reviewBeside, reviewHold } from './review.js';
import { writeVerdict, type GivenVerdict } from './review-file.js';
import {
  reviewDrawn,
  scoreHeld,
  staleScores,
  writeScore,
  type Measured,
  type ScoreFiles,
  type ScoreHeld,
  type StaleScores
} from './score-file.js';
import { sharedGround, type SharedGround } from './shared-ground.js';

export interface WorkerOptions extends ScoreFiles {
  /** The folder of the city's tables. */
  cityDir: string;
  /** The process that a worker ends with; without it, the one that started the worker. */
  startedBy?: number;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

type AskOf<Kind extends Ask['kind']> = Extract<Ask, { kind: Kind }>;

/** `name` is a shape file's name and `text` what is in it; `towersDir` holds the others. */
export type Ask =
  | { kind: 'find'; towersDir: string; building: string }
  | { kind: 'site'; bid: string; replaces: string[] }
  | { kind: 'check'; towersDir: string; name: string; text: string }
  | {
      kind: 'meshes';
      name: string | null;
      text: string | null;
      bid: string;
      frame: ShapeFile['frame'];
      want: ('today' | 'model')[];
    }
  | { kind: 'score-hold'; towersDir: string; name: string; text: string }
  /** Reads the files of those names as they are now, or with no names every file. */
  | { kind: 'score-stale'; towersDir: string; names: string[] }
  | {
      kind: 'score-write';
      towersDir: string;
      name: string;
      text: string;
      measured: Measured;
      trees: Comparison['trees'];
      dryRun: boolean;
    }
  | { kind: 'fold'; towersDir: string; name: string; text: string }
  | { kind: 'review-hold'; towersDir: string; name: string; text: string }
  /** Which of the two shapes the map draws, as a packet says it. */
  | { kind: 'review-drawn'; towersDir: string; name: string; text: string }
  | { kind: 'review-beside'; towersDir: string; name: string; text: string; names: string[] }
  | ({ kind: 'verdict-write' } & GivenVerdict)
  | { kind: 'new'; towersDir: string; bid: string; draft: Draft }
  | { kind: 'list'; towersDir: string; building: string | null; json: boolean };

export interface Found {
  bid: string;
  lots: string[];
  topM: number;
  /** Its shape file's name. */
  name: string | null;
}

export interface Checked {
  ok: boolean;
  lines: string[];
  /** Null when the file cannot be read. */
  frame: ShapeFile['frame'] | null;
  replaces: string[];
  /** Of the finished pieces, whose corners come first; 0 when a fault left none. */
  triangles: number;
  /** Of the shape before it is cut by lot, whose corners come after; 0 when a fault left no pieces. */
  joined: number;
  /** The other files whose shapes stand on ground of this one's, the widest first: no fault. */
  shared: SharedGround[];
  /** The names of the neighbours' files that could not be read, and so are not among those. */
  unread: string[];
}

/** An answer, and triangle corners beside it: little-endian float64, nine a triangle. */
interface Answered<T> {
  answer: T;
  data?: Buffer;
}

async function find(db: Duck, { towersDir, building }: AskOf<'find'>): Promise<Answered<Found>> {
  const names = shapeFileNames(towersDir);
  const { bid, lots, topM } = await findBuilding(db, building, names);
  return { answer: { bid, lots, topM, name: names.get(bid) ?? null } };
}

async function site(db: Duck, { bid, replaces }: AskOf<'site'>): Promise<Answered<TowerSite>> {
  return { answer: await siteOf(db, bid, replaces) };
}

/** What stops the file being read, as `check` says a fault; every problem, or why it is no JSON. */
function unreadable({ message, cause }: Error): string[] {
  if (cause) return [`  FAULT ${message.replace(/\s+/g, ' ')}`];
  const [where, ...problems] = message.split('\n');
  return [where, ...problems.map((problem) => `  FAULT ${problem.trim()}`)];
}

/** Those of the ids that the data has a building of. */
async function buildingsOf(db: Duck, bids: readonly string[]): Promise<string[]> {
  if (!bids.length) return [];
  const rows = await db.all<{ bid: string }>(
    `SELECT bid FROM buildings WHERE bid IN (${bids.map(q).join()})`
  );
  const known = new Set(rows.map((row) => row.bid));
  return bids.filter((bid) => known.has(bid));
}

async function check(
  db: Duck,
  { towersDir, name, text }: AskOf<'check'>
): Promise<Answered<Checked>> {
  let file: ShapeFile;
  try {
    file = parseShapeFile(text, name);
  } catch (error) {
    const lines = unreadable(error as Error);
    const none = { frame: null, replaces: [], triangles: 0, joined: 0, shared: [], unread: [] };
    return { answer: { ok: false, lines, ...none } };
  }
  const bid = bidOf(name);
  const folder = shapesIn(towersDir);
  // as it is asked about, whatever the folder has
  const files = new Map<string, DrawnBy>(folder.files).set(bid, file);
  // one that is not there leaves the rest of the shape to be checked
  const there = await buildingsOf(db, replacedBy(file));
  const lost = replacedBy(file).filter((replaced) => !there.includes(replaced));
  const place = await siteOf(db, bid, there);
  const { ok, lines, pieces, mesh } = await checkShape(db, file, place, [
    ...lost.map(
      (replaced) =>
        `\`replaces\` names ${replaced}, and the data has no building of that id: ` +
        'scripts/assay list <lot> gives the ids on a lot'
    ),
    ...alsoDrawn(files, bid)
  ]);
  const [ofPieces, ofWhole] = [
    pieces ?? new Float64Array(),
    mesh ? cornersOf(mesh) : new Float64Array()
  ];
  return {
    answer: {
      ok,
      lines,
      frame: file.frame,
      replaces: replacedBy(file),
      triangles: ofPieces.length / 9,
      joined: ofWhole.length / 9,
      ...(await sharedGround(db, towersDir, folder, file, place))
    },
    data: Buffer.concat([ofPieces, ofWhole].map(bytesOf))
  };
}

/**
 * The meshes asked for, one after another, and how many corners each has, three a triangle: what is
 * drawn there today, turned into `frame`, and the file's shape joined and cleaned, before it is cut.
 */
async function meshes(
  o: WorkerOptions,
  db: Duck,
  { name, text, bid, frame, want }: AskOf<'meshes'>
): Promise<Answered<{ corners: number[] }>> {
  const file = name !== null && text !== null ? parseShapeFile(text, name) : undefined;
  const made: Float64Array[] = [];
  for (const which of want)
    if (which === 'model') {
      if (!file) throw new Refused(`${bid} has no shape file: run scripts/assay new`, 2);
      made.push(cornersOf(await shapeMesh(file)));
    } else {
      const replaced = replacedBy(file);
      if (replaced.length) await siteOf(db, bid, replaced); // names one the data does not have
      const pieces = await todayPieces(db, o, [bid, ...replaced]);
      made.push(
        await gridCorners(
          db,
          pieces.map((p) => p.mesh),
          frame
        )
      );
    }
  return {
    answer: { corners: made.map((corners) => corners.length / 3) },
    data: Buffer.concat(made.map(bytesOf))
  };
}

/** Refuses a file whose building another draws too. */
async function scoreHold(
  o: WorkerOptions,
  db: Duck,
  { towersDir, name, text }: AskOf<'score-hold'>
): Promise<Answered<ScoreHeld>> {
  const file = parseShapeFile(text, name);
  const files = new Map<string, DrawnBy>(shapesIn(towersDir).files).set(file.bid, file);
  const twice = alsoDrawn(files, file.bid);
  if (twice.length) throw new Refused(noScore(twice), 1);
  return { answer: await scoreHeld(o, db, file) };
}

const noScore = (problems: readonly string[]): string => `${problems.join('\n')}: no score`;

/** Which files have to be scored again, by the files' names; one that cannot be is told apart. */
async function scoreStale(
  o: WorkerOptions,
  db: Duck,
  { towersDir, names }: AskOf<'score-stale'>
): Promise<Answered<StaleScores>> {
  const files = new Map<string, ShapeFile>();
  const failed: StaleScores['failed'] = [];
  for (const name of [...new Set(names.length ? names : allShapeNames(towersDir))].sort())
    try {
      files.set(name, readShape(towersDir, name));
    } catch (error) {
      failed.push({ name, why: (error as Error).message });
    }
  // by file: what is in a file may be of another building than its name says
  const inFolder = new Map<string, DrawnBy>(shapesIn(towersDir).all.map((f) => [f.name, f]));
  for (const [name, file] of files) inFolder.set(name, file);
  const namesOf = Map.groupBy(inFolder.keys(), (name) => inFolder.get(name)!.bid);
  const twice = drawnTwice(new Map([...inFolder.values()].map((file) => [file.bid, file])));
  for (const [name, file] of files) {
    const fits = shapeFileName(file);
    const others = namesOf.get(file.bid)!.filter((other) => other !== name);
    const problems = [
      ...(name === fits ? [] : [`its building and lots make the name ${fits}`]),
      ...(others.length ? [`building ${file.bid} has the file ${others.join(', ')} too`] : []),
      ...twice.filter(({ bids }) => bids.includes(file.bid)).map(({ problem }) => problem)
    ];
    if (!problems.length) continue;
    failed.push({ name, why: noScore(problems) });
    files.delete(name);
  }
  const scores = await staleScores(o, db, files);
  const inOrder = [...failed, ...scores.failed].sort((a, b) => (a.name < b.name ? -1 : 1));
  return { answer: { stale: scores.stale, failed: inOrder } };
}

async function fold(
  db: Duck,
  { towersDir, name, text }: AskOf<'fold'>
): Promise<Answered<{ line: string }>> {
  return { answer: { line: await foldFile(db, towersDir, parseShapeFile(text, name)) } };
}

async function newShape(
  db: Duck,
  { towersDir, bid, draft }: AskOf<'new'>
): Promise<Answered<{ path: string }>> {
  const names = shapeFileNames(towersDir);
  const building = await findBuilding(db, bid, names);
  const name = names.get(building.bid);
  if (name) throw new Refused(`${join(towersDir, name)} exists`, 2);
  const { origin } = await siteOf(db, building.bid);
  return { answer: { path: newFile(towersDir, building, origin, draft) } };
}

/** The buildings on a lot, or without one every tower still to model; a note a file not read. */
async function list(
  o: WorkerOptions,
  db: Duck,
  { towersDir, building, json }: AskOf<'list'>
): Promise<Answered<{ lines: string[]; notes: string[] }>> {
  if (building !== null) {
    const names = shapeFileNames(towersDir);
    const found = await buildingsAt(db, building);
    if (!found.length) throw new Refused(`no building or lot ${building}`, 2);
    return {
      answer: { lines: found.map((b) => describeBuilding(b, names.get(b.bid))), notes: [] }
    };
  }
  const notes: string[] = [];
  const files = begunShapes(towersDir, (error) => notes.push(`not read: ${error.message}`));
  return { answer: { lines: await linesToModel(o, db, files, json), notes } };
}

/**
 * The options with the kept roof fits as they are now: used again, so that they are not taken away
 * as old while this worker lives, and made again when they were.
 */
async function withFits(o: WorkerOptions): Promise<WorkerOptions> {
  return o.roofFitsFile ? { ...o, roofFitsFile: await smallFits(o, o.cityDir) } : o;
}

/** Answers one ask from the city's tables; throws `Refused` when it is asked wrongly. */
export async function answer(o: WorkerOptions, db: Duck, ask: Ask): Promise<Answered<unknown>> {
  switch (ask.kind) {
    case 'find':
      return find(db, ask);
    case 'site':
      return site(db, ask);
    case 'check':
      return check(db, ask);
    case 'meshes':
      return meshes(ask.want.includes('today') ? await withFits(o) : o, db, ask);
    case 'score-hold':
      return scoreHold(o, db, ask);
    case 'score-stale':
      return scoreStale(await withFits(o), db, ask);
    case 'score-write':
      return { answer: { line: await writeScore(await withFits(o), db, ask) } };
    case 'fold':
      return fold(db, ask);
    case 'review-hold':
      return { answer: await reviewHold(o, db, ask) };
    case 'review-drawn':
      return { answer: { line: await reviewDrawn(await withFits(o), db, ask) } };
    case 'review-beside': {
      const made = await reviewBeside(db, ask);
      return {
        answer: { corners: made.map((corners) => corners.length / 3) },
        data: Buffer.concat(made.map(bytesOf))
      };
    }
    case 'verdict-write':
      return { answer: { line: await writeVerdict(o, db, ask) } };
    case 'new':
      return newShape(db, ask);
    case 'list':
      return list(await withFits(o), db, ask);
  }
}
