import type { StartLot } from '../lib/form';
import {
  foundFloor,
  groupOf,
  isUnread,
  isVacant,
  sizedLots,
  usualFloor,
  type FoundFloor,
  type LotFloorSources
} from './floor';

/**
 * How far off the floor of lots that is carried back is, for the one range it has (`CARRIED_BACK`,
 * floor.ts): each kind of it on lots where it can be held to something known.
 */

/** What is carried back over what is known, and the part of the start's lots it stands for. */
export interface OffBy {
  ratio: number;
  weight: number;
}
export type Kind = 'shape' | 'demolition' | 'estimate';

/**
 * - A shape is held to the roll's floor, where nothing was built since, and stands for the start's
 *   lots of its use that have a shape's floor; on vacant lots, of which the roll sizes hardly any,
 *   it is taken to be as far off as on the others.
 * - A demolition is held to the roll's floor.
 * - An estimate is held to the shape of a lot that the roll does not size, as it sizes none of those
 *   that have one, and to that of a vacant lot with that lot left out of what is asked. It stands
 *   for the lots in use, or the vacant ones, that have an estimate.
 */
export function carriedBackOff(o: LotFloorSources): Record<Kind, OffBy[]> {
  const { useOf, of, demolished, shape } = foundFloor(o);
  const found = o.lots.map(of);
  const usual = usualFloor(sizedLots(o.lots, found, useOf), o.lots);
  const estimate = (lot: StartLot) => usual(lot, groupOf(lot, useOf(lot)));
  const by = (kind: FoundFloor['by'] | undefined) => o.lots.filter((_, i) => found[i]?.by === kind);
  const floorOf = new Map(o.lots.map((lot, i) => [lot.lot, found[i]?.squareFeet]));

  /** Each measured lot stands for an equal part of `lots`. */
  const offBy = (
    of: StartLot[],
    given: (lot: StartLot) => number | null,
    lots: number
  ): OffBy[] => {
    const ratios = of.flatMap((lot) => {
      const value = given(lot);
      return value ? [value / floorOf.get(lot.lot)!] : [];
    });
    return ratios.map((ratio) => ({ ratio, weight: lots / ratios.length }));
  };

  const sized = Map.groupBy(
    by('roll').filter((lot) => lot.use !== null && !isVacant(lot)),
    useOf
  );
  const shapes = by('shape');
  const inUse = shapes.filter((lot) => lot.use !== null && !isVacant(lot));
  const each = shapes.length / inUse.length;
  const estimated = by(undefined).filter((lot) => estimate(lot) !== null && !isUnread(lot));
  const estimates = [true, false].flatMap((vacant) =>
    offBy(
      shapes.filter((lot) => !isUnread(lot) && isVacant(lot) === vacant),
      estimate,
      estimated.filter((lot) => isVacant(lot) === vacant).length
    )
  );
  return {
    shape: [...Map.groupBy(inUse, useOf)].flatMap(([use, lots]) =>
      offBy(sized.get(use) ?? [], shape, lots.length * each)
    ),
    demolition: offBy(by('roll'), demolished, by('demolition').length),
    estimate: estimates
  };
}

/** The part of it, by weight, that lies from low to high. */
export function heldBy(off: OffBy[], { low, high }: { low: number; high: number }): number {
  const sum = (of: OffBy[]): number => of.reduce((n, { weight }) => n + weight, 0);
  return sum(off.filter(({ ratio }) => ratio >= low && ratio <= high)) / sum(off);
}

/** The ratio that a part of it, by weight, lies under. */
export function centileOf(off: OffBy[], share: number): number {
  const sorted = [...off].sort((a, b) => a.ratio - b.ratio);
  const all = sorted.reduce((n, { weight }) => n + weight, 0);
  let under = 0;
  return sorted.find(({ weight }) => (under += weight) >= share * all)?.ratio ?? NaN;
}
