import type { Pt } from '../geom/frame';
import { byPosition } from '../sides/simplify';
import type { LabelledLot, Side } from '../sides/types';
import type { SideRef } from './types';

/**
 * A side as a reference and back. `nth` counts the lot's sides of one label and role round the
 * ring from the first side: of the front sides (of all the sides on a lot with none) the one whose
 * outward normal faces the frame's front (-y) most, a tie by the position of its path's middle
 * (`byPosition`). So a reading and a builder count the same way whatever vertex the ring starts at.
 */

const orders = new WeakMap<readonly Side[], Side[]>();
const refs = new WeakMap<readonly Side[], Map<Side, SideRef>>();
/** Normals this close in facing are a tie. */
const FACING_TIE = 1e-6;

const middleOf = (side: Side): Pt => {
  const [a, z] = [side.path[0], side.path[side.path.length - 1]];
  return [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
};

/** The sides round the ring from the first side. */
function fromFront(sides: readonly Side[]): Side[] {
  let known = orders.get(sides);
  if (!known) {
    const fronts = sides.filter((s) => s.role === 'front');
    const first = (fronts.length ? fronts : sides).reduce(
      (best, s) => {
        const d = -s.normal[1] - -best.normal[1];
        if (d > FACING_TIE) return s;
        if (d < -FACING_TIE) return best;
        return byPosition(middleOf(s), middleOf(best)) < 0 ? s : best;
      },
      (fronts.length ? fronts : sides)[0]
    );
    const start = Math.max(0, sides.indexOf(first));
    known = Array.from({ length: sides.length }, (_, k) => sides[(start + k) % sides.length]);
    orders.set(sides, known);
  }
  return known;
}

/** The side's label, role and `nth` among the lot's sides of that label and role. */
export function refOfSide(sides: readonly Side[], side: Side): SideRef {
  let known = refs.get(sides);
  if (!known) {
    known = new Map();
    const seen = new Map<string, number>();
    for (const s of fromFront(sides)) {
      const key = `${s.label}|${s.role}`;
      const nth = seen.get(key) ?? 0;
      seen.set(key, nth + 1);
      known.set(s, { label: s.label, role: s.role, nth });
    }
    refs.set(sides, known);
  }
  return known.get(side)!;
}

/**
 * The side with the reference's label, role and `nth`; the last side of that label and role when
 * there are fewer; undefined when the lot has none of them.
 */
export function sideOfRef(sides: readonly Side[], ref: SideRef): Side | undefined {
  const same = fromFront(sides).filter((s) => s.label === ref.label && s.role === ref.role);
  return same.length ? same[Math.min(ref.nth, same.length - 1)] : undefined;
}

/** A reference as a key: `label|role|nth`. */
export const sideKey = (ref: SideRef): string => `${ref.label}|${ref.role}|${ref.nth}`;

/** The least distance from a point to a polyline. */
export function distanceToPath(p: Pt, path: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const [ax, ay] = path[i];
    const dx = path[i + 1][0] - ax;
    const dy = path[i + 1][1] - ay;
    const len2 = dx * dx + dy * dy;
    const t =
      len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / len2));
    best = Math.min(best, Math.hypot(p[0] - (ax + t * dx), p[1] - (ay + t * dy)));
  }
  return best;
}

/**
 * The lot's depth front to back: the greatest distance of a lot vertex from its first side (the
 * front side whose outward normal faces the frame's front most, the count's first side).
 */
export function lotDepthM(lot: LabelledLot): number {
  const first = fromFront(lot.sides)[0];
  return Math.max(...lot.lot.outer.map((p) => distanceToPath(p, first.path)));
}
