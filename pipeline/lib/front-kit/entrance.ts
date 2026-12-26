// What stands before a front's door and shops: a small roof, an awning, and a porch all across.
import type { FrontRecord } from '../fronts/record.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import { lengthOf, middleOf, usableOf, type Span } from './levels.js';
import type { Entry } from './openings.js';
import { awning, porch, verandah, type KitSolid } from './parts.js';
import { MODERN, type Plot } from './plot.js';

/**
 * Up to these a door never has a small roof over it: no ornament, or a porch or arch of its own.
 */
const NO_PORCH: ReadonlySet<FrontRecord['type']> = new Set(['PB', 'MB', 'CR', 'SS', 'OG', 'AP']);

/** The small roof over the door; none where the record has none or there is no room for one. */
export function doorRoof(
  p: Plot,
  { opening }: Entry,
  /** What stands forward of the wall. */
  beside: readonly Span[]
): KitSolid[] {
  const { r, site, wallV, tone } = p;
  if (r.entry !== 'porch' || NO_PORCH.has(r.type)) return [];
  const { besideM, thickM, overDoorM, underRoofM } = FRONT_KIT.porch;
  const lowM = opening.highM + overDoorM;
  const free = usableOf(site);
  // no room for it where a neighbour's building stands before the door or beside it
  if (lengthOf(free) < opening.to - opening.from + 2 * besideM) return [];
  const [left, right] = free;
  let [from, to] = [opening.from - besideM, opening.to + besideM];
  const isUnder = beside.some(([a, b]) => a < opening.to && b > opening.from);
  // up to what is too near for a gap beside it
  const { leastM, sunkM } = FRONT_KIT;
  for (const [a, b] of beside) {
    if (b <= opening.from && from - b < leastM) from = b - sunkM;
    if (a >= opening.to && a - to < leastM) to = a + sunkM;
  }
  if (from - left < leastM) from = left;
  if (right - to < leastM) to = right;
  const isOverDoor = from <= opening.from && to >= opening.to;
  if (isUnder || !isOverDoor || lowM + thickM > p.levels.roofM - underRoofM) return [];
  return [porch({ ...p.at([from, to]), wallV, lowM, tone })];
}

/** An awning over the widest shop. */
export function shopAwning(p: Plot, shops: readonly Span[]): KitSolid[] {
  const { r, wallV, seamM } = p;
  // before the front line, so not where a neighbour stands
  const [least, most] = usableOf(p.site);
  const [widest] = shops
    .map(([from, to]): Span => [Math.max(from, least), Math.min(to, most)])
    .filter((span) => lengthOf(span) >= FRONT_KIT.shop.leastM)
    .sort((a, b) => lengthOf(b) - lengthOf(a));
  if (!r.shop || MODERN.has(r.type) || !widest) return [];
  const { outM, dropM, leastDropM, lipM, clearM, overShopM, share, mostM } = FRONT_KIT.awning;
  const half = Math.min(mostM, share * lengthOf(widest)) / 2;
  const span: Span = [middleOf(widest) - half, middleOf(widest) + half];
  const zeroM = p.pavementAlong(span)[1];
  // clear of the bays over it
  const topM = Math.min(zeroM + overShopM, seamM - FRONT_KIT.leastM);
  // flatter over a low shop, so that its lip is clear of the pavement
  const ownDropM = Math.min(dropM, topM - lipM - clearM - zeroM);
  if (outM + wallV > 1 || ownDropM < leastDropM) return [];
  return [awning({ ...p.at(span), wallV, topM, dropM: ownDropM })];
}

/** The porch of a front that has one all across, from the stair on. */
export function porchAcross(p: Plot, stair: NonNullable<Entry['stair']>): KitSolid[] {
  const { site, limits, wallV, tone, at } = p;
  const { firstM, floorM, floors, isRooms, roofM } = p.levels;
  const { leastPorchM, overPorchM, mostSunkM } = FRONT_KIT.CR;
  const [left, right] = usableOf(site);
  const from = stair.to - FRONT_KIT.sunkM;
  // not past where a climbing pavement would bury it
  let to = right;
  while (to > from && p.pavementAt(to) > firstM + mostSunkM) to -= 0.25;
  const span: Span = [from, to];
  if (lengthOf(span) < leastPorchM) return [];
  const isOneFloor = floors === 1;
  const lowM = Math.min(firstM + floorM - FRONT_KIT.leastM, firstM + 2.6);
  return [
    ...verandah({
      ...at(span),
      wallV,
      frontV: 0,
      floorM: firstM,
      isOnGround: isRooms,
      roofM: !limits.hasExtras ? null : isOneFloor ? roofM : lowM + FRONT_KIT.sunkM,
      tone
    }),
    ...(isOneFloor || !limits.hasPorchRoof
      ? []
      : [porch({ ...at([left, right]), wallV, outM: -wallV + overPorchM, lowM, tone })])
  ];
}
