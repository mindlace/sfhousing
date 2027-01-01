/** The pieces of buildings on today's lots, measured from the meshes of the building solids. */
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { CannotRun } from '../lib/cannot-run';
import type { ShapePiece } from './form';
import { meshVolume } from './mesh-volume';

/** What a mesh gives. */
type Measured = Pick<ShapePiece, 'volume' | 'footprint' | 'top'>;

interface PieceRow {
  parcel_id: string;
  bid: string;
  /** The hash of the mesh's bytes. */
  mesh: string;
  centre_y: number;
  vertices: Uint8Array;
  indices: Uint8Array;
  after_flight: boolean;
  /** The older file has the same mesh at the same middle for this lot and building. */
  same: boolean;
}

/**
 * The boxes say which buildings are newer than the flight. A hand-made model is made from the
 * flight's points, so a part of one on the row of a building it replaced is not, whatever the boxes
 * say of that building: such a row is `modelled` and its building is not.
 */
const AFTER_FLIGHT =
  'bid IN (SELECT bid FROM read_parquet($roofs) WHERE fallback = $flown) AND NOT ' +
  '(method = $modelled AND bid NOT IN ' +
  '(SELECT bid FROM read_parquet($buildings) WHERE method = $modelled))';
const SAME =
  'EXISTS (FROM read_parquet($before) b WHERE b.parcel_id = p.parcel_id AND b.bid = p.bid ' +
  'AND b.mesh = p.mesh AND b.centre_y = p.centre_y)';

const tenth = (n: number): number => Math.round(n * 10) / 10;
const idOf = (lot: string, building: string): string => `${lot}:${building}`;

function measure({ vertices, indices, centre_y }: PieceRow): Measured {
  const { volume, footprint, top } = meshVolume({ vertices, indices, centreY: centre_y });
  return { volume: tenth(volume), footprint: tenth(footprint), top: tenth(top) };
}

/** Whether a file of pieces holds the hash of each mesh. */
async function hasMeshes(conn: DuckDBConnection, pieces: string): Promise<boolean> {
  const found = await conn.runAndReadAll(
    "SELECT name FROM parquet_schema($pieces) WHERE name = 'mesh'",
    { pieces }
  );
  return found.currentRowCount > 0;
}

/** Throws where a piece that was taken as committed is not what its mesh gives. */
function check(taken: { row: PieceRow; shape: ShapePiece }[]): void {
  for (const { row, shape } of taken) {
    const { volume, footprint, top } = measure(row);
    if (volume === shape.volume && footprint === shape.footprint && top === shape.top) continue;
    throw new CannotRun(
      `${shape.lot} ${shape.building}: the committed shape is not what its mesh gives: ` +
        'run it again with --force'
    );
  }
}

/**
 * Every building's piece on every lot; one on no lot is left out. `before` is the file that the
 * committed shapes were made from, with those shapes: a piece with the same mesh at the same middle
 * there takes its measures from them, and `sample` of these, picked at random, are measured again.
 */
export async function readPieces(o: {
  pieces: string;
  roofs: string;
  buildings: string;
  before: { pieces: string; shapes: ShapePiece[] } | null;
  sample: number;
}): Promise<{ shapes: ShapePiece[]; measured: number; kept: number; checked: number }> {
  const { pieces, roofs, buildings, sample } = o;
  const db = await DuckDBInstance.create();
  const conn = await db.connect();
  try {
    const before = o.before && (await hasMeshes(conn, o.before.pieces)) ? o.before : null;
    const committed = new Map(before?.shapes.map((p) => [idOf(p.lot, p.building), p]));
    const found = await conn.stream(
      'SELECT parcel_id, bid, mesh, centre_y, vertices, indices, ' +
        `${AFTER_FLIGHT} AS after_flight, ${before ? SAME : 'false'} AS same ` +
        'FROM read_parquet($pieces) p WHERE parcel_id IS NOT NULL',
      {
        pieces,
        roofs,
        buildings,
        flown: 'new_building',
        modelled: 'modelled',
        ...(before && { before: before.pieces })
      }
    );
    const out: { piece: ShapePiece; mesh: string }[] = [];
    /** A building's mesh -> the first lot that holds it; not of a piece that draws nothing. */
    const holder = new Map<string, string>();
    const again: { row: PieceRow; shape: ShapePiece }[] = [];
    let kept = 0;
    for await (const rows of found.yieldRowObjectJs())
      for (const row of rows as unknown as PieceRow[]) {
        const { parcel_id: lot, bid: building } = row;
        const mesh = idOf(building, row.mesh);
        const first = holder.get(mesh);
        if (row.vertices.length > 0 && (first === undefined || lot < first)) holder.set(mesh, lot);
        const shape = row.same ? committed.get(idOf(lot, building)) : undefined;
        if (shape) {
          kept++;
          // Each has the same chance to be among those picked, however many come after it.
          const place = again.length < sample ? again.length : Math.floor(Math.random() * kept);
          if (place < sample) again[place] = { row, shape };
        }
        const { volume, footprint, top } = shape ?? measure(row);
        const afterFlight = row.after_flight;
        out.push({ piece: { lot, building, volume, footprint, top, afterFlight }, mesh });
      }
    check(again);
    const shapes = out.map(({ piece, mesh }) => {
      const first = holder.get(mesh) ?? piece.lot;
      return first === piece.lot ? piece : { ...piece, sameAs: first };
    });
    return { shapes, measured: out.length - kept, kept, checked: again.length };
  } finally {
    conn.closeSync();
    db.closeSync();
  }
}
