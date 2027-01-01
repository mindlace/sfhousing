// `npx tsx scripts/solids-open-pieces.ts <lockPath> [--limit n] [--json]`: why the locked
// building-solids pieces that fell back as `open` are open. It reads those pieces, rebuilds their
// render rows as `solids` does (`loadSolidsDb`, `renderRows`, `lotsOf`), reruns `meshLadder` from
// the full rung to the rung whose reason the piece kept (this tree's mesher and fill), and prints
// one line a piece, `bid lot rings boxes openEdges loops=[edges/areaM2,…] cause=<label>` for the
// last rung's mesh as the mesher makes it, then a histogram of open edges a piece and of loop sizes
// (edges), the causes, and what becomes of the pieces now: closed by the mesher, filled, or falling
// back with their reasons. A report, never a gate. Exit 2 when it cannot run.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { pieceSolid, solidEdgeUse, type GridBox, type SolidMesh } from '../src/lib/solids/piece';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck } from '../pipeline/lib/duck';
import { readLock } from '../pipeline/lib/lock';
import { outlinesRefusal } from '../pipeline/lib/outlines/gate';
import {
  assemblePiecesCounting,
  boxesUnitMetres,
  pieceGrid
} from '../pipeline/lib/solids/assemble';
import { solidsFilesOf, solidsLockProblem } from '../pipeline/lib/solids/artifact';
import {
  loopAreaM2,
  openLoops,
  solidStructure,
  type StructuralMesh
} from '../pipeline/lib/solids/repair';
import { lotsOf, renderRows } from '../pipeline/lib/solids/read';
import { loadSolidsDb } from '../pipeline/steps/solids';

/** A loop's shape, read from its corners: what the cause labels are made of. */
export interface LoopShape {
  edges: number;
  areaM2: number;
  /** The same area in square grid steps. */
  areaSteps: number;
  /** The loop's height range, decimetres. */
  zSpanDm: number;
  /** The loop's plan extent (largest bbox side), grid steps. */
  planSpan: number;
}

export interface OpenPiece {
  bid: string;
  parcelId: string | null;
  rings: number;
  boxes: number;
  openEdges: number;
  loops: LoopShape[];
  cause: string;
  /**
   * Whether the ladder, rerun with this tree's code, fills the piece's holes and keeps its mesh.
   */
  holeFilled: boolean;
  /** The reason the piece falls back with this tree's code; null when it keeps its mesh. */
  fallback: string | null;
  /** The last rung's boxes, as the mesher was given them (grid steps). */
  meshed: GridBox[];
}

function loopShape(m: StructuralMesh, loop: number[], unitMetres: number): LoopShape {
  const axis = (v: number, k: number): number => m.positions[3 * v + k];
  const span = (k: number): number =>
    Math.max(...loop.map((v) => axis(v, k))) - Math.min(...loop.map((v) => axis(v, k)));
  const areaM2 = loopAreaM2(m, loop);
  return {
    edges: loop.length,
    areaM2,
    areaSteps: areaM2 / unitMetres ** 2,
    zSpanDm: span(2),
    planSpan: Math.max(span(0), span(1))
  };
}

/** A loop under this area in square grid steps has none: its corners are on one line. */
const NO_AREA_STEPS = 0.01;
/** A flat loop of at most this area in square grid steps is a sliver. */
const SLIVER_STEPS = 2;

/**
 * A loop's kind, read from its shape: `seam` (no area: a corner on an edge the far side does not
 * split), `sliver` (flat, at most 2 step²), `face gap` (flat and larger), `wall gap` (it has a
 * height range).
 */
export function loopKind(l: LoopShape): string {
  if (l.areaSteps < NO_AREA_STEPS) return 'seam';
  if (l.zSpanDm > 0) return 'wall gap';
  return l.areaSteps <= SLIVER_STEPS ? 'sliver' : 'face gap';
}

/**
 * The piece's cause: its loops' one kind, `mixed` for several; `closed` when the mesher now leaves
 * no open edge, `no loop` when its open edges chain into none. (The caller labels a piece whose
 * last rung threw `MeshWeldError` `mesher`, and one never meshed `collapsed`.)
 */
export function causeOf(openEdges: number, loops: readonly LoopShape[]): string {
  if (openEdges === 0) return 'closed';
  if (loops.length === 0) return 'no loop';
  const kinds = new Set(loops.map(loopKind));
  return kinds.size === 1 ? [...kinds][0] : 'mixed';
}

function histogram(values: number[]): string {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([v, n]) => `${v}:${n}`)
    .join(' ');
}

const fmt = (l: LoopShape): string => `${l.edges}/${l.areaM2.toFixed(3)}`;

export async function main(argv: string[]): Promise<number> {
  const args = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--limit');
  const limitAt = argv.indexOf('--limit');
  const limit = limitAt >= 0 ? Number(argv[limitAt + 1]) : Infinity;
  const json = argv.includes('--json');
  const lockPath = args[0];
  if (!lockPath || !existsSync(lockPath) || !(limit > 0)) {
    console.error('usage: solids-open-pieces.ts <lockPath> [--limit n] [--json]');
    return 2;
  }
  const rawDir = sharedCache().raw;
  const lock = readLock(lockPath);
  // Pieces made from other outlines or solids than the lock's would be explained by geometry they
  // were not made from.
  const refused = outlinesRefusal(lock, false) ?? solidsLockProblem(lock);
  if (refused) {
    console.error(refused);
    return 2;
  }
  const files = solidsFilesOf(lock, rawDir, false);
  if (!files || !existsSync(files.pieces)) {
    console.error(
      `no building-solids pieces for ${lockPath}: run npm run pipeline -- fetch --restore`
    );
    return 2;
  }
  const meta = await openDuck();
  const open = await meta.all<{ bid: string; parcel_id: string | null }>(
    `SELECT bid, parcel_id FROM read_parquet('${files.pieces.replaceAll("'", "''")}')
     WHERE fallback = 'open' ORDER BY bid, parcel_id NULLS LAST`
  );
  meta.close();
  const db = await loadSolidsDb({ lockPath, rawDir, byName: false, repoRoot: process.cwd() });
  const pieces: OpenPiece[] = [];
  try {
    for (const { bid, parcel_id: parcelId } of open.slice(0, limit)) {
      const rows = (await renderRows(db, bid, bid)).filter((r) => r.parcelId === parcelId);
      let meshed: GridBox[] = [];
      let mesh: SolidMesh | null = null;
      let calls = 0;
      // the last mesher call is the rung whose reason the piece kept: the full rung, or the
      // last rung of the coverage ladder; a call that throws leaves no mesh
      const spy = (boxes: readonly GridBox[]): SolidMesh => {
        calls++;
        [meshed, mesh] = [[...boxes], null];
        const made = pieceSolid(boxes);
        mesh = made;
        return made;
      };
      const rerun = assemblePiecesCounting(rows, await lotsOf(db, bid, bid), spy);
      const last: SolidMesh | null = mesh;
      const unitMetres = boxesUnitMetres(pieceGrid(rows));
      const structure = last ? solidStructure(last, unitMetres) : null;
      const loops = structure
        ? openLoops(structure).map((loop) => loopShape(structure, loop, unitMetres))
        : [];
      const openEdges = last ? solidEdgeUse(last).open : 0;
      pieces.push({
        bid,
        parcelId,
        rings: meshed.reduce((s, b) => s + b.rings.length, 0),
        boxes: meshed.length,
        openEdges,
        loops,
        cause: calls === 0 ? 'collapsed' : last ? causeOf(openEdges, loops) : 'mesher',
        holeFilled: rerun.holeFilled > 0,
        fallback: rerun.pieces[0]?.fallback ?? null,
        meshed
      });
    }
  } finally {
    db.close();
  }
  if (json) {
    console.log(JSON.stringify(pieces));
    return 0;
  }
  for (const p of pieces)
    console.log(
      `${p.bid} ${p.parcelId ?? 'none'} ${p.rings} ${p.boxes} ${p.openEdges} ` +
        `loops=[${p.loops.map(fmt).join(',')}] cause=${p.cause}`
    );
  console.log(`pieces: ${pieces.length} of ${Math.min(open.length, limit)} given`);
  console.log(`open edges a piece: ${histogram(pieces.map((p) => p.openEdges))}`);
  console.log(`loop edges: ${histogram(pieces.flatMap((p) => p.loops.map((l) => l.edges)))}`);
  const causes = new Map<string, number>();
  for (const p of pieces) causes.set(p.cause, (causes.get(p.cause) ?? 0) + 1);
  console.log(
    `causes: ${[...causes.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([c, n]) => `${c}:${n}`)
      .join(' ')}`
  );
  const closed = pieces.filter((p) => p.openEdges === 0).length;
  const filled = pieces.filter((p) => p.holeFilled).length;
  const reasons = new Map<string, number>();
  for (const p of pieces)
    if (p.fallback) reasons.set(p.fallback, (reasons.get(p.fallback) ?? 0) + 1);
  console.log(
    `now: ${closed} closed by the mesher, ${filled} filled, falling back ` +
      ([...reasons.entries()].map(([r, n]) => `${r}:${n}`).join(' ') || 'none')
  );
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
  );
