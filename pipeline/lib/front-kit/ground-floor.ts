// The lowest wall of a front, under its floors of rooms: shops, or bare wall with windows where
// neither a door nor a garage breaks a long stretch of it, or a corner side's few windows.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import { EPS, FOOT, groundOf, lengthOf, type Span } from './levels.js';
import { shopBase, wallLook, windowRow, type Opening, type Panel } from './parts.js';
import { pavementAtMiddle, type Plot } from './plot.js';

/**
 * A corner side's windows: under every second column of the floors above where their count is odd,
 * else between them. Those that the pavement leaves too little room for are left out at one end.
 */
function cornerWindows(p: Plot): { span: Span; look: Panel['look'] } | null {
  const { widthM } = p.site;
  const { firstM } = p.levels;
  const { windowM, pitchM, ground } = FRONT_KIT.corner;
  const above = windowRow(widthM, windowM, { pitchM });
  if (above.columns === 0) return null;
  const count = Math.max(1, above.columns >> 1);
  const cellM = widthM / above.columns;
  const inM = above.columns > 1 && above.columns % 2 ? cellM / 2 : 0;
  const ownM = (widthM - 2 * inM) / count;
  const levels = Array.from(
    { length: count },
    (_, k) => p.pavementAlong([inM + k * ownM, inM + (k + 1) * ownM])[1] + ground.overPavementM
  );
  let best: number[] = [];
  let run: number[] = [];
  levels.forEach((zeroM, k) => {
    run = firstM - zeroM >= ground.leastTallM ? [...run, k] : [];
    if (run.length > best.length) best = run;
  });
  if (best.length === 0) return null;
  const zeroM = Math.max(...best.map((k) => levels[k]));
  const heightM = Math.min(firstM - zeroM, FRONT_KIT.floorM[1]);
  const span: Span = [inM + best[0] * ownM, inM + (best.at(-1)! + 1) * ownM];
  const row = { columns: best.length, windowM: above.windowM };
  const floors = { zeroM, floorM: heightM, topM: zeroM + heightM };
  return { span, look: wallLook(FRONT_KIND.side, floors, p.tone, { row }) };
}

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
  const isShop = groundOf(r) === 'shop';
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
  if (site.corner) {
    const own = p.limits.hasCornerWindows && groundOf(r) === 'garage' ? cornerWindows(p) : null;
    if (own) {
      add([0, own.span[0]]);
      add(own.span, own.look);
      out.hasWindows = true;
      from = own.span[1];
    }
    add([from, widthM]);
    return out;
  }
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
    if (
      !o.hasDoor ||
      !p.limits.hasGroundWindows ||
      lengthOf(bare) < bareM ||
      !hasRoom ||
      row.columns === 0
    )
      continue;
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
