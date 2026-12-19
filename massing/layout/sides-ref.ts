import type { Side } from '../sides/types';
import type { SideRef } from './types';

/**
 * A side as a reference and back. `nth` counts the lot's sides of one label and role round the
 * ring from the first side of role front (side 0 on a lot with none), so a reading and a builder
 * count the same way whatever the ring's start.
 */

const orders = new WeakMap<readonly Side[], Side[]>();
const refs = new WeakMap<readonly Side[], Map<Side, SideRef>>();

/** The sides round the ring from the first of role front. */
function fromFront(sides: readonly Side[]): Side[] {
  let known = orders.get(sides);
  if (!known) {
    const start = Math.max(
      0,
      sides.findIndex((s) => s.role === 'front')
    );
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
