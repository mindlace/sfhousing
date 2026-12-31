// The objects that the work on a building's plain shape gets (today.ts), read from the tables that
// `loadSolidsDb` makes and the locked roof fits, and the work on them, kept.
import type { Duck } from '../duck.js';
import { keepEach, type Keeper, type KeptRun } from '../kept.js';
import { readLock } from '../lock.js';
import { roofFitsFileOf } from '../roofs/artifact.js';
import type { RoofFitReason } from '../roofs/fit-solid.js';
import type { RawFiles } from '../towers/site.js';
import { createCutter, createFrontsUnion, type Cutter } from './cut.js';
import type { FitRow } from './fitted.js';
import { fitsOf, lotsOf, renderRows } from './read.js';
import { packFit, todayWork, type Assemble, type TodayInput, type TodayResult } from './today.js';

/** Buildings read at a time (an engineering batch size, not a data parameter). */
export const BATCH_BUILDINGS = 2000;

/** Every building with a render piece, or those of `bids` that have one, by id. */
export async function* todayInputs(
  db: Duck,
  fitsParquet: string | null,
  bids?: readonly string[]
): AsyncGenerator<{ id: string; input: TodayInput }> {
  const all = bids
    ? [...new Set(bids)].sort()
    : (await db.all<{ bid: string }>('SELECT DISTINCT bid FROM render_pieces ORDER BY bid')).map(
        (r) => r.bid
      );
  for (let at = 0; at < all.length; at += BATCH_BUILDINGS) {
    const batch = all.slice(at, at + BATCH_BUILDINGS);
    const [first, last, among] = [batch[0], batch[batch.length - 1], bids && batch];
    const rows = Map.groupBy(await renderRows(db, first, last, among), (r) => r.bid);
    const lots = await lotsOf(db, first, last, among);
    const { fits, reasons } = fitsParquet
      ? await fitsOf(db, fitsParquet, first, last, among)
      : { fits: new Map<string, FitRow>(), reasons: new Map<string, RoofFitReason>() };
    for (const [bid, own] of rows) {
      const named = [...new Set(own.map((r) => r.parcelId))].sort();
      const fit = fits.get(bid);
      const input: TodayInput = {
        rows: own,
        lots: named.flatMap((lot) => {
          const polygons = lot === null ? undefined : lots.get(lot);
          return polygons ? [[lot!, polygons]] : [];
        }),
        fit: fit ? packFit(fit) : null,
        fitReason: reasons.get(bid) ?? null
      };
      yield { id: bid, input };
    }
  }
}

/**
 * The plain shape of every building, or of `bids`, from the store or made and kept. A building of
 * `bids` with no render piece has none. `code`: `keptCodeHash` of TODAY_WORK_CODE, taken when the
 * command started. `swapped`: what a test puts in the place of the library or the assembly.
 */
export async function todayOf(
  db: Duck,
  o: RawFiles & { code: string },
  keeper: Keeper,
  bids?: readonly string[],
  swapped: { cutter?: Cutter; assemble?: Assemble } = {}
): Promise<KeptRun<TodayResult>> {
  const fits = o.roofFitsFile ?? roofFitsFileOf(readLock(o.lockPath), o.rawDir, o.byName);
  const cutter = swapped.cutter ?? (await createCutter());
  return keepEach(keeper, {
    step: 'solids',
    code: o.code,
    items: todayInputs(db, fits, bids),
    work: todayWork(cutter, await createFrontsUnion(), swapped.assemble)
  });
}
