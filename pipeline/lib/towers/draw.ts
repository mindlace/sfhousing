// The hand-made towers of a `solids` run: what stops one being drawn, their models, and the pieces
// of today's shape with the models in their place.
import type { SolidMesh } from '../../../src/lib/solids/piece.js';
import type { Duck } from '../duck.js';
import type { ArtifactPiece, BuildingModel } from '../solids/assemble.js';
import type { Cutter } from '../solids/cut.js';
import { lotsOf } from '../solids/read.js';
import { comparisonHashes, drawnShape, staleComparison } from './comparison.js';
import { shapeMesh } from './join.js';
import {
  curvedFallback,
  EMPTY_MESH,
  modelBuilding,
  modelFit,
  modelLngLat,
  ringsOnGrid,
  snapModel,
  type ModelledBuilding
} from './pieces.js';
import { reviewHashes } from './review-hashes.js';
import { isReviewed, type Fallback } from './review.js';
import { drawnTwice, replacedElsewhere, shapeFileName, type ShapeFile } from './shape.js';
import { replacedBy, siteOf, todayPieces, type RawFiles } from './site.js';

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** The lots each of the buildings has a render piece on, sorted; a building with none is absent. */
async function lotsInData(db: Duck, bids: readonly string[]): Promise<Map<string, string[]>> {
  if (!bids.length) return new Map();
  const rows = await db.all<{ bid: string; lots: string[] | null }>(`
    SELECT bid, list_sort(list_distinct(list(parcel_id) FILTER (parcel_id IS NOT NULL))) AS lots
    FROM render_pieces WHERE bid IN (${bids.map(q).join()}) GROUP BY bid`);
  return new Map(rows.map((r) => [r.bid, r.lots ?? []]));
}

/**
 * Everything that stops the files being drawn, a line each: a building or a replaced one the data
 * lacks, lots that are not the data's, a building two files draw, a replaced one that stands on a
 * lot the file does not name, a building whose place the data does not have, and a comparison made
 * before a change. A file's comparison is looked at once the rest of it is right.
 */
export async function towerProblems(
  db: Duck,
  o: RawFiles,
  files: ReadonlyMap<string, ShapeFile>
): Promise<string[]> {
  const inData = await lotsInData(db, [
    ...new Set([...files].flatMap(([bid, file]) => [bid, ...replacedBy(file)]))
  ]);
  const problems: string[] = [];
  const twice = drawnTwice(files);
  for (const [bid, file] of files) {
    const name = shapeFileName(file);
    const own: string[] = [];
    const lots = inData.get(bid);
    if (!lots) own.push(`${name}: the data has no building ${bid}`);
    else if (lots.join() !== file.lots.join())
      own.push(
        `${name}: the building stands on ${lots.join(', ') || 'no lot'} in the data, ` +
          `on ${file.lots.join(', ')} in the file`
      );
    for (const replaced of replacedBy(file))
      if (!inData.has(replaced))
        own.push(`${name}: it replaces ${replaced}, and the data has no such building`);
    own.push(...twice.filter(({ bids }) => bids[0] === bid).map(({ problem }) => problem));
    own.push(...replacedElsewhere(file, inData));
    if (!own.length) {
      const site = await siteOf(db, bid, replacedBy(file)).catch((e: Error) => e);
      if (site instanceof Error) own.push(`${name}: ${site.message}`);
      else {
        const today = await todayPieces(db, o, [bid, ...replacedBy(file)]);
        const why = staleComparison(file, comparisonHashes(o, file, site, today));
        if (why) own.push(`${name}: ${why}: run scripts/assay score ${bid}`);
      }
    }
    problems.push(...own);
  }
  return problems;
}

/**
 * What the files' reviews leave to say, `towerProblems` having found nothing: how many shapes nobody
 * has reviewed as they are now, each that a review from before a change keeps off the map, and each
 * that the owner's `draw` would put there had it not lapsed.
 */
export async function reviewNotes(
  db: Duck,
  o: RawFiles,
  files: ReadonlyMap<string, ShapeFile>
): Promise<string[]> {
  if (!files.size) return [];
  let left = 0;
  const changed: string[] = [];
  for (const [bid, file] of files) {
    const { review } = file;
    if (review && isReviewed(file, reviewHashes(o, file, await siteOf(db, bid, replacedBy(file)))))
      continue;
    left++;
    if (review?.verdict === 'worse')
      changed.push(
        `${shapeFileName(file)}: worse, and changed since: ` +
          "today's shape stays until it is reviewed again"
      );
    else if (review?.verdict === 'draw' && review.by === 'owner' && drawnShape(file).fallback)
      changed.push(
        `${shapeFileName(file)}: draw by the owner, and changed since: ` +
          "the comparison keeps today's shape until the owner has reviewed it again"
      );
  }
  return [`${left} of ${files.size} hand-made shapes not reviewed`, ...changed];
}

/** The models of a run, by building. */
export interface Towers {
  /** The buildings drawn from their files. */
  drawn: Map<string, ModelledBuilding>;
  /** Every building with a file, as buildings.parquet has it. */
  audits: Map<string, BuildingModel>;
  /** The buildings the drawn models stand in for. */
  replaced: Set<string>;
  /** What a person should know: a shape that is not drawn, a part left out. */
  notes: string[];
}

const toHundredth = (v: number): number => Math.round(v * 100) / 100;

/**
 * Whether an error is the run's and not one file's: it was cancelled, or memory ran out. Every file
 * after it would fail too, so it ends the run.
 */
export function endsTheRun(error: unknown): boolean {
  if (!(error instanceof Error)) return true;
  // the join's library does not work on after a trap
  if (error instanceof RangeError || error instanceof WebAssembly.RuntimeError) return true;
  return (
    error.name === 'AbortError' ||
    /out of memory|cannot enlarge memory|bad_alloc|interrupt error/i.test(error.message)
  );
}

/** One file's model, with its mesh whole on the grid, or why it is not drawn. */
async function modelTower(
  db: Duck,
  file: ShapeFile,
  cutter: Cutter
): Promise<{ built: ModelledBuilding; mesh: SolidMesh } | Fallback> {
  const { bid } = file;
  const mesh = await shapeMesh(file);
  const tooCurved = curvedFallback(mesh);
  if (tooCurved) return tooCurved;
  const { fallback } = drawnShape(file);
  if (fallback) return fallback;
  const { footprint, neighbours } = await siteOf(db, bid, replacedBy(file));
  const [ownGround, ...theirs] = await ringsOnGrid(db, [
    footprint,
    ...neighbours.map((n) => n.rings)
  ]);
  const fit = modelFit(mesh, await modelLngLat(db, mesh, file.frame));
  const lots = await lotsOf(db, bid, bid);
  const built = modelBuilding({
    file,
    fit,
    lots: new Map([...lots].map(([lot, polygons]) => [lot, polygons.flat()])),
    footprint: ownGround,
    neighbours: neighbours.map((n, i) => ({ bid: n.bid, rings: theirs[i] })),
    cutter
  });
  return 'fallback' in built ? built : { built, mesh: snapModel(fit) };
}

/**
 * Models every file; `towerProblems` has found nothing. A file that throws is not drawn, its
 * message kept, and the others go on; V43 then fails the build and names it. An error that ends the
 * run is thrown on, once `err` has the file's name.
 */
export async function modelTowers(
  db: Duck,
  files: ReadonlyMap<string, ShapeFile>,
  cutter: Cutter,
  err: (line: string) => void
): Promise<Towers> {
  const towers: Towers = { drawn: new Map(), audits: new Map(), replaced: new Set(), notes: [] };
  for (const [bid, file] of files) {
    const name = shapeFileName(file);
    const made = await modelTower(db, file, cutter).catch((error: unknown): Fallback => {
      if (endsTheRun(error)) {
        // one file's own fault can look like memory running out
        err(`${name}: the run stopped while this tower was modelled`);
        throw error;
      }
      return { fallback: 'failed', why: (error as Error).message };
    });
    if ('fallback' in made) {
      const { fallback, why } = made;
      const reason = fallback === 'failed' ? (`failed: ${why}` as const) : fallback;
      towers.audits.set(bid, { reason, pastM: null, overlaps: null, mesh: null });
      towers.notes.push(`${name}: not drawn: ${fallback}: ${why}`);
      continue;
    }
    const { built, mesh } = made;
    towers.drawn.set(bid, built);
    towers.audits.set(bid, {
      reason: null,
      pastM: toHundredth(built.pastFootprintM),
      overlaps: built.overlaps.map((o) => ({ bid: o.bid, areaM2: toHundredth(o.areaM2) })),
      mesh
    });
    for (const replaced of replacedBy(file)) towers.replaced.add(replaced);
    for (const { lot, volumeM3 } of built.leftOut)
      towers.notes.push(
        `${name}: ${volumeM3.toFixed(3)} m³ of it on lot ${lot} is too thin to draw`
      );
  }
  return towers;
}

/**
 * The pieces with the towers in: a modelled building's pieces have their lots' parts of the model,
 * the one on no lot nothing, and a replaced building's draw nothing. Each keeps its row: its lot,
 * ground, boxes and centre.
 */
export function withTowers(
  pieces: readonly ArtifactPiece[],
  { drawn, replaced }: Pick<Towers, 'drawn' | 'replaced'>
): ArtifactPiece[] {
  const noFault = { fallback: null, fitFallback: null, openEdges: 0, outsideVertices: 0 };
  return pieces.map((piece) => {
    const { bid, parcelId } = piece;
    if (replaced.has(bid)) return { ...piece, ...noFault, replaced: true, mesh: EMPTY_MESH };
    const model = drawn.get(bid);
    if (!model) return piece;
    const mesh = parcelId === null ? EMPTY_MESH : model.pieces.get(parcelId);
    if (!mesh) throw new Error(`${bid}: its model has no part for lot ${parcelId}`);
    return { ...piece, ...noFault, method: 'modelled', mesh };
  });
}
