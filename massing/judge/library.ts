import { measureVector } from '../measures';
import type { PartRanges, PartRecord } from '../parts/types';
import type { RealBuilding } from '../population/types';
import {
  DISTANCE_MEASURES,
  fitFloorPerHome,
  fitFloorPerHomeBands,
  fitNearCopy,
  fitScaler,
  measureReal,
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
  /** Filled from Task 9. */
  parts: readonly PartRecord[];
  partRanges: PartRanges | null;
}

/** The only constructor of a `Library`: everything is fitted from `buildings` and nothing else. */
export function makeLibrary(buildings: readonly RealBuilding[]): Library {
  const own = Object.freeze([...buildings]);
  const ids = new Set(own.map((b) => b.id));
  if (ids.size !== own.length) throw new Error('a library holds each building once');
  const floorPerHome = fitFloorPerHome(own);
  const rows = own.map((b) => measureVector(measureReal(b, floorPerHome), DISTANCE_MEASURES));
  const scaler = fitScaler(
    rows,
    own.map((b) => b.id)
  );
  return Object.freeze({
    ids,
    buildings: own,
    floorPerHome,
    floorPerHomeBands: fitFloorPerHomeBands(own),
    scaler,
    nearCopy: fitNearCopy(own, scaler, rows),
    parts: Object.freeze([]),
    partRanges: null
  });
}
