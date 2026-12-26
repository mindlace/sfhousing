// The street sides of the whole city's buildings: each alone first (`streetSides`), then a second,
// wider try for the ones left with none.
import { FRONTS } from '../../fronts-config.js';
import { area, type Ring } from '../../geom.js';
import type { Pt } from '../../../src/lib/solids/rings.js';
import type { Reading } from './readings.js';
import { LotsByPlace, StreetsByFace, streetSides, type Street, type StreetSide } from './sides.js';

export interface PlacedBuilding {
  bid: string;
  /** The outer ring first, then any holes. */
  footprint: Ring[];
  /** The map lots it stands on. */
  lots: readonly string[];
  /** Drawn by a tower file, which has its own fronts: it gets no side. */
  tower: boolean;
}

/**
 * Every building's street sides, in the order given, and which buildings the second try found.
 *
 * The second try is for a building of at least `second.minAreaM2` with no side, and none with a
 * side or a tower beside it on its lots, which would make it a rear one. It also takes private
 * streets, and another lot is in the way only when a building stands on it and no public street
 * runs over it: common land and the street itself are often mapped as lots. As a lot can run over
 * its own private street, the pavement stays on the near side of the centreline. Sides of the first
 * try are never changed.
 *
 * @param i.lotRings each lot's polygons, each an outer ring and its holes
 * @param i.addresses each lot's addresses by street, as `addressesByLot` counts them
 */
export function citySides(i: {
  buildings: readonly PlacedBuilding[];
  lotRings: ReadonlyMap<string, Ring[][]>;
  land: LotsByPlace;
  streets: readonly Street[];
  privateStreets: readonly Street[];
  addresses: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readings: ReadonlyMap<string, Pick<Reading, 'cnn'>>;
  groundAt(p: Pt): number;
}): { sides: StreetSide[]; second: Set<string> } {
  // by place as the lots are, each building its own
  const buildings = new LotsByPlace(i.buildings.map((b) => ({ lot: b.bid, rings: b.footprint })));
  const sidesOf = (
    b: PlacedBuilding,
    streets: StreetsByFace,
    land: LotsByPlace,
    again = false
  ): StreetSide[] => {
    const addresses = new Map<string, number>();
    for (const lot of b.lots)
      for (const [cnn, n] of i.addresses.get(lot) ?? [])
        addresses.set(cnn, (addresses.get(cnn) ?? 0) + n);
    return streetSides({
      bid: b.bid,
      footprint: b.footprint,
      lots: b.lots.flatMap((lot) => i.lotRings.get(lot)!),
      streets,
      addresses,
      readCnn: b.lots.map((lot) => i.readings.get(lot)?.cnn).find((cnn) => cnn) ?? null,
      landEndsAtStreet: again,
      inOtherLot: land.inOtherLot(b.lots),
      inOtherBuilding: buildings.inOtherLot([b.bid]),
      groundAt: (p) => i.groundAt(p)
    });
  };

  const publicStreets = new StreetsByFace(i.streets);
  const first = new Map(
    i.buildings.map((b) => [b.bid, b.tower ? [] : sidesOf(b, publicStreets, i.land)])
  );
  const fronted = new Set(
    i.buildings.filter((b) => b.tower || first.get(b.bid)!.length > 0).flatMap((b) => b.lots)
  );

  const { minAreaM2, streetOnLotM } = FRONTS.sides.second;
  const built = new Set(i.buildings.flatMap((b) => b.lots));
  const underStreet = i.land.metresOf(i.streets.map((s) => s.line));
  const inTheWay = i.land.only(
    (lot) => built.has(lot) && (underStreet.get(lot) ?? 0) < streetOnLotM
  );
  const allStreets = new StreetsByFace([...i.streets, ...i.privateStreets]);

  const second = new Set<string>();
  const sides = i.buildings.flatMap((b) => {
    const found = first.get(b.bid)!;
    if (b.tower || found.length > 0 || b.lots.length === 0) return found;
    if (area([b.footprint]) < minAreaM2 || b.lots.some((lot) => fronted.has(lot))) return found;
    const again = sidesOf(b, allStreets, inTheWay, true);
    if (again.length > 0) second.add(b.bid);
    return again;
  });
  return { sides, second };
}
