import { measureVector, partSizesOf } from '../measures';
import { fitPartRanges } from '../parts/ranges';
import type { PartRanges, PartRecord } from '../parts/types';
import type { RealBuilding } from '../population/types';
import {
  DISTANCE_MEASURES,
  fitFloorPerHome,
  fitFloorPerHomeBands,
  fitNearCopy,
  fitScaler,
  measureReal,
  sealedIds,
  type FloorPerHome,
  type FloorPerHomeBands,
  type NearCopy,
  type Scaler
} from './fitted';

/** What a strategy may see: its buildings and every table fitted on them alone. */
export interface Library {
  ids: ReadonlySet<string>;
  buildings: readonly RealBuilding[];
  floorPerHome: FloorPerHome;
  floorPerHomeBands: FloorPerHomeBands;
  scaler: Scaler;
  nearCopy: NearCopy;
  /** Every part of every library building, one record each. */
  parts: readonly PartRecord[];
  /** Each kind's p5 to p95 sizes over `parts`. */
  partRanges: PartRanges;
}

const frozenBuildings = new WeakSet<RealBuilding>();

/**
 * A real building's parts as records. The cut is the one its measures were taken from (measuring
 * cuts it), so a library does not rasterize a building again.
 */
export const partRecordsOf = (b: RealBuilding): PartRecord[] =>
  partSizesOf(b.massing, b.lot).map((p) => ({ buildingId: b.id, band: b.band, ...p }));

function deepFreeze(value: unknown): void {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return;
  if (ArrayBuffer.isView(value)) return; // typed arrays cannot be frozen
  Object.freeze(value);
  for (const inner of Object.values(value)) deepFreeze(inner);
}

/**
 * Freezes each building whole (lot, rings, neighbours, massing, columns), once. A library hands
 * strategies the same objects other folds hide, so a write in place would change the real side
 * of another fold's scores; frozen, it throws.
 */
export function freezeBuildings(buildings: readonly RealBuilding[]): void {
  for (const b of buildings) {
    if (frozenBuildings.has(b)) continue;
    deepFreeze(b);
    frozenBuildings.add(b);
  }
}

/**
 * A copy of the building whose neighbours keep only columns on lots not in `hiddenLots`; the
 * building itself when none of its neighbour lots is hidden. Frozen.
 */
export function withoutHiddenNeighbours(
  b: RealBuilding,
  hiddenLots: ReadonlySet<string>
): RealBuilding {
  if (!b.lot.neighbourLots.some((id) => hiddenLots.has(id))) return b;
  const keep = b.lot.neighbourLots.map((id) => !hiddenLots.has(id));
  const copy: RealBuilding = {
    ...b,
    lot: {
      ...b.lot,
      neighbours: {
        ...b.lot.neighbours,
        columns: b.lot.neighbours.columns.filter((_, k) => keep[k])
      },
      neighbourLots: b.lot.neighbourLots.filter((_, k) => keep[k])
    }
  };
  freezeBuildings([copy]);
  return copy;
}

/**
 * The only constructor of a `Library`: everything is fitted from `buildings` and nothing else.
 * A building loses its neighbours on `hiddenLots` before anything is fitted.
 */
export function makeLibrary(
  buildings: readonly RealBuilding[],
  opts: { hiddenLots?: ReadonlySet<string> } = {}
): Library {
  freezeBuildings(buildings);
  const hiddenLots = opts.hiddenLots;
  const own = Object.freeze(
    hiddenLots ? buildings.map((b) => withoutHiddenNeighbours(b, hiddenLots)) : [...buildings]
  );
  const ids = sealedIds(own.map((b) => b.id));
  if (ids.size !== own.length) throw new Error('a library holds each building once');
  const floorPerHome = fitFloorPerHome(own);
  const rows = own.map((b) => measureVector(measureReal(b, floorPerHome), DISTANCE_MEASURES));
  const scaler = fitScaler(
    rows,
    own.map((b) => b.id)
  );
  const parts = own.flatMap(partRecordsOf);
  const partRanges = fitPartRanges(parts);
  deepFreeze(parts);
  deepFreeze(partRanges.byKind);
  return Object.freeze({
    ids,
    buildings: own,
    floorPerHome,
    floorPerHomeBands: fitFloorPerHomeBands(own),
    scaler,
    nearCopy: fitNearCopy(own, scaler, rows),
    parts,
    partRanges: Object.freeze(partRanges)
  });
}
