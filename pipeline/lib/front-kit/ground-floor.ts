// The lowest wall of a front, under its floors of rooms: shops, or bare wall with windows where
// neither a door nor a garage breaks a long stretch of it.
import { FRONT_KIT } from '../../front-kit-config.js';
import { EPS, FOOT, groundOf, lengthOf, type Span } from './levels.js';
import { shopBase, wallLook, windowRow, type Opening, type Panel } from './parts.js';
import { pavementAtMiddle, type Plot } from './plot.js';

export interface GroundFloor {
  panels: Panel[];
  /** The shopfronts, in the layout. */
  shops: Span[];
  hasWindows: boolean;
}

export function groundFloor(
  p: Plot,
  /** `wing`: the entry's low wing at the left, up to `toM`. */
  o: { openings: readonly Opening[]; hasDoor: boolean; wing: { toM: number; topM: number } | null }
): GroundFloor {
  const { r, site, tone, seamM } = p;
  const { widthM } = site;
  const { firstM } = p.levels;
  const { bareM, bareWindowM } = FRONT_KIT.garage;
  const { endM } = FRONT_KIT.bay;
  const isShop = groundOf(r) === 'shop' && !site.corner;
  const wingM = o.wing?.toM ?? 0;
  const out: GroundFloor = { panels: [], shops: [], hasWindows: false };
  let from = wingM;
  if (o.wing) out.panels.push(p.blank([0, wingM], FOOT, o.wing.topM));
  const add = (span: Span, look?: Panel['look']): void => {
    if (lengthOf(span) > EPS)
      out.panels.push(
        look ? { ...p.at(span), lowM: FOOT, highM: seamM, look } : p.blank(span, FOOT, seamM)
      );
  };
  const taken = o.openings.filter((q) => q.from >= wingM - EPS).sort((a, b) => a.from - b.from);
  const edges = [wingM, ...taken.flatMap((q) => [q.from, q.to]), widthM];
  for (let k = 0; k < edges.length; k += 2) {
    const bare: Span = [edges[k] + endM, edges[k + 1] - endM];
    if (isShop && lengthOf(bare) >= FRONT_KIT.shop.leastM) {
      add([from, bare[0]]);
      const pavementOf = (u0: number, u1: number): number => pavementAtMiddle(p, [u0, u1]);
      out.panels.push(...shopBase({ ...p.at(bare), highM: seamM, pavementOf, tone }));
      out.shops.push(bare);
      from = bare[1];
      continue;
    }
    const zeroM = p.pavementAlong(bare)[1];
    const row = windowRow(lengthOf(bare), bareWindowM);
    const hasRoom = firstM - zeroM >= FRONT_KIT.levels.baseM[0] - 0.1;
    if (!o.hasDoor || lengthOf(bare) < bareM || !hasRoom || row.columns === 0) continue;
    add([from, bare[0]]);
    const heightM = Math.min(firstM - zeroM, FRONT_KIT.floorM[1]);
    const floors = { zeroM, floorM: heightM, topM: zeroM + heightM };
    add(bare, wallLook(p.wallKind, floors, tone, { row }));
    out.hasWindows = true;
    from = bare[1];
  }
  add([from, widthM]);
  return out;
}
