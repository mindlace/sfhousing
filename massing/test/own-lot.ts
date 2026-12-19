import { footprintOf } from '../geom/faces';
import { area } from '../geom/rings';
import { massingOfSolids } from '../judge/fitted';
import { buildLayout, prismsToSolids, type Built } from '../layout/build';
import { layoutOf, sidesOfSource } from '../layout/read';
import type { RealBuilding } from '../population/types';
import type { LabelledLot } from '../sides/types';

/**
 * The own-lot ground property the reader holds: a layout rebuilt on its own lot covers between
 * these times the building's real ground.
 */
export const OWN_LOT_GROUND_BOUNDS = { low: 0.9, high: 1.1 } as const;

/** The ground a build covers as the judge reads it: its solids made a height field at DETAIL. */
export const judgedGroundM2 = (built: Built): number =>
  built.prisms.length ? area(footprintOf(massingOfSolids(prismsToSolids(built.prisms)))) : 0;

const ownBuilds = new WeakMap<RealBuilding, Built>();

/** The building's layout built on its own lot, unmirrored, made once per building object. */
export function ownLotBuilt(b: RealBuilding): Built {
  let built = ownBuilds.get(b);
  if (!built) {
    built = buildLayout(layoutOf(b), sidesOfSource(b), { mirror: false });
    ownBuilds.set(b, built);
  }
  return built;
}

/** The building's layout built on a lot, unmirrored. */
export const builtOn = (b: RealBuilding, lot: LabelledLot): Built =>
  buildLayout(layoutOf(b), lot, { mirror: false });

/**
 * The ground the building's layout covers rebuilt on its own lot, as the judge reads it, over the
 * building's real ground (`footprintOf` of its massing, kept at DETAIL already).
 */
export function ownLotGroundRatio(b: RealBuilding): number {
  const real = area(footprintOf(b.massing));
  return real > 0 ? judgedGroundM2(ownLotBuilt(b)) / real : 0;
}
