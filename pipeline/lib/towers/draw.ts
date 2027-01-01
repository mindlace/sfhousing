// The hand-made towers of a `solids` run: what stops one being drawn, their models, and the pieces
// of today's shape with the models in their place.
import type { SolidMesh } from '../../../src/lib/solids/piece.js';
import type { Duck } from '../duck.js';
import type { ArtifactPiece, BuildingModel } from '../solids/assemble.js';
import { unpackMesh } from '../solids/blob.js';
import { lotsOf } from '../solids/read.js';
import { comparisonHashes, drawnShape, staleComparison } from './comparison.js';
import type { ModelInput, ModelResult } from './made.js';
import { EMPTY_MESH, type ModelledBuilding } from './pieces.js';
import { reviewHashes } from './review-hashes.js';
import { isReviewed, type Fallback } from './review.js';
import { drawnTwice, replacedElsewhere, shapeFileName, type ShapeFile } from './shape.js';
import { replacedBy, type RawFiles, type sitesOf, type TowerSite } from './site.js';

type Sites = Awaited<ReturnType<typeof sitesOf>>;

/** The file's site, where `towerProblems` has found nothing. */
function siteIn(sites: Sites, bid: string): TowerSite {
  const site = sites.get(bid)!;
  if ('problem' in site) throw new Error(site.problem);
  return site;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** The lots each of the buildings has a render piece on, sorted; a building with none is absent. */
export async function lotsInData(
  db: Duck,
  bids: readonly string[]
): Promise<Map<string, string[]>> {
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
 * before a change. A file's comparison is looked at once the rest of it is right. `sites` is what
 * `sitesOf` gives of the files, and `todayOf` a building's plain pieces.
 */
export async function towerProblems(
  db: Duck,
  o: RawFiles,
  files: ReadonlyMap<string, ShapeFile>,
  sites: Sites,
  todayOf: (bid: string) => ArtifactPiece[]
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
      const site = sites.get(bid)!;
      if ('problem' in site) own.push(`${name}: ${site.problem}`);
      else {
        const today = [bid, ...replacedBy(file)].flatMap(todayOf);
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
export function reviewNotes(
  o: RawFiles,
  files: ReadonlyMap<string, ShapeFile>,
  sites: Sites
): string[] {
  if (!files.size) return [];
  let left = 0;
  const changed: string[] = [];
  for (const [bid, file] of files) {
    const { review } = file;
    if (review && isReviewed(file, reviewHashes(o, file, siteIn(sites, bid)))) continue;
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

/** A part of a model with the ground of the model's own building, which its heights are over. */
type TowerPart = Pick<ArtifactPiece, 'mesh' | 'groundM' | 'groundMinM'>;

/** The models of a run, by building. */
export interface Towers {
  /** The buildings drawn from their files. */
  drawn: Map<string, ModelledBuilding>;
  /** Every building with a file, as buildings.parquet has it. */
  audits: Map<string, BuildingModel>;
  /** The buildings the drawn models stand in for, and those a bridge's model does. */
  replaced: Set<string>;
  /**
   * The parts of the drawn models on lots where the model's own building does not stand, by the
   * replaced building whose row draws them, then by lot.
   */
  parts: Map<string, Map<string, TowerPart>>;
  /** What a person should know: a shape that is not drawn, a part left out. */
  notes: string[];
}

export const noTowers = (): Towers => ({
  drawn: new Map(),
  audits: new Map(),
  replaced: new Set(),
  parts: new Map(),
  notes: []
});

const toHundredth = (v: number): number => Math.round(v * 100) / 100;

/** What each file's model is made from; `towerProblems` has found nothing. */
export async function* modelInputs(
  db: Duck,
  files: ReadonlyMap<string, ShapeFile>,
  sites: Sites
): AsyncGenerator<{ id: string; input: ModelInput }> {
  if (!files.size) return;
  const bids = [...files].flatMap(([bid, file]) => [bid, ...replacedBy(file)]).sort();
  const lotsUnder = await lotsInData(db, bids);
  const lots = await lotsOf(db, bids[0], bids[bids.length - 1], bids);
  for (const [bid, { review: _review, comparison: _comparison, ...file }] of files) {
    const { footprint, neighbours } = siteIn(sites, bid);
    const under = [bid, ...replacedBy(file)].flatMap((of) => lotsUnder.get(of) ?? []);
    const onLots = [...new Set(under)].sort().flatMap((lot): ModelInput['lots'] => {
      const polygons = lots.get(lot);
      return polygons ? [[lot, polygons.flat()]] : [];
    });
    const input = {
      file,
      footprint,
      neighbours: neighbours.map(({ bid, rings }) => ({ bid, rings })),
      lots: onLots
    };
    yield { id: bid, input };
  }
}

/** Why the file's shape is not drawn, or null: too curved, then the other shape, then its own fault. */
function notDrawn(file: ShapeFile, made: ModelResult): Fallback | null {
  const own = 'fallback' in made ? made : null;
  return own?.fallback === 'curved' ? own : (drawnShape(file).fallback ?? own);
}

/**
 * For each lot of the model that only buildings the file replaces stand on, the one whose row draws
 * the part there: the first that the file names. A part with nothing in it is on no row.
 */
function partsOnReplaced(
  file: ShapeFile,
  pieces: ReadonlyMap<string, SolidMesh>,
  todayOf: (bid: string) => ArtifactPiece[]
): { bid: string; lot: string; part: TowerPart }[] {
  const left = new Map([...pieces].filter(([lot, m]) => !file.lots.includes(lot) && m.x.length));
  if (!left.size) return [];
  const [{ groundM, groundMinM }] = todayOf(file.bid);
  return replacedBy(file).flatMap((bid) =>
    todayOf(bid).flatMap(({ parcelId: lot }) => {
      const mesh = lot !== null && left.get(lot);
      if (!mesh) return [];
      left.delete(lot);
      return [{ bid, lot, part: { mesh, groundM, groundMinM } }];
    })
  );
}

/**
 * The models of the files, `resultOf` giving what the work made of each and `todayOf` a building's
 * plain pieces. A file that failed is not drawn, its message kept, and the others go on; V43 then
 * fails the build and names it.
 */
export function towersOf(
  files: ReadonlyMap<string, ShapeFile>,
  resultOf: (bid: string) => ModelResult,
  todayOf: (bid: string) => ArtifactPiece[]
): Towers {
  const towers = noTowers();
  for (const [bid, file] of files) {
    const name = shapeFileName(file);
    const made = resultOf(bid);
    const kept = notDrawn(file, made);
    if (kept || 'fallback' in made) {
      const { fallback, why } = kept ?? (made as Fallback);
      const reason = fallback === 'failed' ? (`failed: ${why}` as const) : fallback;
      towers.audits.set(bid, { reason, pastM: null, overlaps: null, mesh: null });
      towers.notes.push(`${name}: not drawn: ${fallback}: ${why}`);
      continue;
    }
    const { pastM, overlaps, leftOut } = made;
    const pieces = new Map(made.pieces.map(([lot, mesh]) => [lot, unpackMesh(mesh)]));
    towers.drawn.set(bid, { pieces, pastFootprintM: pastM, leftOut, overlaps });
    towers.audits.set(bid, {
      reason: null,
      pastM: toHundredth(pastM),
      overlaps: overlaps.map((o) => ({ bid: o.bid, areaM2: toHundredth(o.areaM2) })),
      mesh: unpackMesh(made.mesh)
    });
    for (const replaced of replacedBy(file)) towers.replaced.add(replaced);
    for (const { bid: on, lot, part } of partsOnReplaced(file, pieces, todayOf))
      towers.parts.set(on, (towers.parts.get(on) ?? new Map()).set(lot, part));
    for (const { lot, volumeM3 } of leftOut)
      towers.notes.push(
        `${name}: ${volumeM3.toFixed(3)} m³ of it on lot ${lot} is too thin to draw`
      );
  }
  return towers;
}

/**
 * The pieces with the towers in: a modelled building's pieces have their lots' parts of the model,
 * the one on no lot nothing. A replaced building's draw nothing, but for the part of the model on a
 * lot where the model's own building does not stand: a lot draws only what is on a row of its own,
 * and is pressed and cleared by it. Each keeps its row: its lot, boxes and centre, and its ground
 * but for such a part, which stands on the model's.
 */
export function withTowers(
  pieces: readonly ArtifactPiece[],
  { drawn, replaced, parts }: Pick<Towers, 'drawn' | 'replaced' | 'parts'>
): ArtifactPiece[] {
  const noFault = { fallback: null, fitFallback: null, openEdges: 0, outsideVertices: 0 };
  return pieces.map((piece) => {
    const { bid, parcelId } = piece;
    if (replaced.has(bid)) {
      const part = parcelId !== null && parts.get(bid)?.get(parcelId);
      if (part) return { ...piece, ...noFault, method: 'modelled', ...part };
      return { ...piece, ...noFault, replaced: true, mesh: EMPTY_MESH };
    }
    const model = drawn.get(bid);
    if (!model) return piece;
    const mesh = parcelId === null ? EMPTY_MESH : model.pieces.get(parcelId);
    if (!mesh) throw new Error(`${bid}: its model has no part for lot ${parcelId}`);
    return { ...piece, ...noFault, method: 'modelled', mesh };
  });
}
