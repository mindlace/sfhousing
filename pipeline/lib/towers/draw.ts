// The hand-made towers of a `solids` run: what stops one being drawn, their models, and the pieces
// of today's shape with the models in their place.
import type { Duck } from '../duck.js';
import type { ArtifactPiece, BuildingModel } from '../solids/assemble.js';
import type { Cutter } from '../solids/cut.js';
import { lotsOf } from '../solids/read.js';
import { shapeMesh } from './join.js';
import {
  EMPTY_MESH,
  modelBuilding,
  modelFit,
  modelLngLat,
  ringsOnGrid,
  snapModel,
  type ModelledBuilding
} from './pieces.js';
import { staleScores } from './scores.js';
import { replacedElsewhere, shapeFileName, type ShapeFile } from './shape.js';
import { replacedBy, scoreHashes, siteOf, todayPieces, type RawFiles } from './site.js';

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
 * lot the file does not name, and scores made before a change. A file's scores are looked at once
 * the rest of it is right.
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
  const replacedIn = new Map<string, string>();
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
    for (const replaced of replacedBy(file)) {
      const itself = files.get(replaced);
      const first = replacedIn.get(replaced);
      if (!inData.has(replaced))
        own.push(`${name}: it replaces ${replaced}, and the data has no such building`);
      if (itself)
        own.push(`${name}: it replaces ${replaced}, which ${shapeFileName(itself)} draws`);
      if (first) own.push(`${replaced} is replaced by both ${first} and ${name}`);
      replacedIn.set(replaced, name);
    }
    own.push(...replacedElsewhere(file, inData));
    if (!own.length) {
      const site = await siteOf(db, bid, replacedBy(file)).catch((e: Error) => e);
      if (site instanceof Error) own.push(`${name}: ${site.message}`);
      else {
        const today = await todayPieces(db, o, [bid, ...replacedBy(file)]);
        const why = staleScores(file, scoreHashes(o, site, today));
        if (why) own.push(`${name}: ${why}: run npm run pipeline -- towers score ${bid}`);
      }
    }
    problems.push(...own);
  }
  return problems;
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

/** Models every file; `towerProblems` has found nothing. */
export async function modelTowers(
  db: Duck,
  files: ReadonlyMap<string, ShapeFile>,
  cutter: Cutter
): Promise<Towers> {
  const towers: Towers = { drawn: new Map(), audits: new Map(), replaced: new Set(), notes: [] };
  for (const [bid, file] of files) {
    const name = shapeFileName(file);
    const { footprint, neighbours } = await siteOf(db, bid, replacedBy(file));
    const [ownGround, ...theirs] = await ringsOnGrid(db, [
      footprint,
      ...neighbours.map((n) => n.rings)
    ]);
    const fitOf = async (version: 'plain' | 'detailed') => {
      const mesh = await shapeMesh(file, version);
      return modelFit(mesh, await modelLngLat(db, mesh, file.frame));
    };
    const plain = await fitOf('plain');
    const lots = await lotsOf(db, bid, bid);
    const built = modelBuilding({
      file,
      plain,
      detailed: file.detailed ? await fitOf('detailed') : plain,
      lots: new Map([...lots].map(([lot, polygons]) => [lot, polygons.flat()])),
      footprint: ownGround,
      neighbours: neighbours.map((n, i) => ({ bid: n.bid, rings: theirs[i] })),
      cutter
    });
    if ('fallback' in built) {
      const { fallback, why } = built;
      const notDrawn = { near: 'today', pastM: null, overlaps: null, mesh: null } as const;
      towers.audits.set(bid, { ...notDrawn, reason: fallback });
      towers.notes.push(`${name}: not drawn: ${fallback}: ${why}`);
      continue;
    }
    towers.drawn.set(bid, built);
    towers.audits.set(bid, {
      near: built.near,
      reason: built.detailedFallback,
      pastM: toHundredth(built.pastFootprintM),
      overlaps: built.overlaps.map((o) => ({ bid: o.bid, areaM2: toHundredth(o.areaM2) })),
      mesh: snapModel(plain)
    });
    for (const replaced of replacedBy(file)) towers.replaced.add(replaced);
    if (built.detailedFallback)
      towers.notes.push(`${name}: the detailed shape is not drawn: ${built.detailedFallback}`);
    for (const { lot, version, volumeM3 } of built.leftOut)
      towers.notes.push(
        `${name}: ${volumeM3.toFixed(3)} m³ of the ${version} shape on lot ${lot} is too thin to draw`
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
    const part =
      parcelId === null ? { plain: EMPTY_MESH, detailed: EMPTY_MESH } : model.pieces.get(parcelId);
    if (!part) throw new Error(`${bid}: its model has no part for lot ${parcelId}`);
    const { plain: mesh, detailed } = part;
    return { ...piece, ...noFault, method: 'modelled', mesh, detailed };
  });
}
