import type { Pt } from '../geom/frame';
import type { Lot } from '../population/types';
import type { LabelledLot, Side, SideLabel, SideRole } from './types';

/**
 * A side ends where the label changes or the direction turns by more than SIDE_TURN_DEG from the
 * side's start; rear is a non-street run whose normal is within REAR_FACING_DEG of the frame's
 * back (0, 1). Builder's calls, set on group 0's library (Task 21). Roles pick the nearest of the
 * four directions, so a rear facing is capped at 45 degrees in effect.
 */
export const SIDES = { sideTurnDeg: 50, rearFacingDeg: 45, minEdgeM: 0.05 } as const;

const FRONT_NORMAL: Pt = [0, -1];
const ROLE_NORMALS: readonly [SideRole, Pt][] = [
  ['front', [0, -1]],
  ['right', [1, 0]],
  ['back', [0, 1]],
  ['left', [-1, 0]]
];

function signedArea(ring: Pt[]): number {
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[(i + 1) % ring.length];
    twice += ax * by - bx * ay;
  }
  return twice / 2;
}

const angleBetweenDeg = (a: Pt, b: Pt): number =>
  (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * 180) / Math.PI;

interface EdgeFacts {
  lengthM: number;
  direction: Pt;
}

/** Which edges are street: the lot's flags, or on a fallback the longest edge alone. */
function streetFlags(lot: Lot, facts: EdgeFacts[]): boolean[] {
  const flags = lot.streetSides.slice(0, lot.outer.length);
  while (flags.length < lot.outer.length) flags.push(false);
  if (flags.some((flag, k) => flag && facts[k].lengthM >= SIDES.minEdgeM)) return flags;
  let longest = 0;
  facts.forEach((fact, k) => {
    if (fact.lengthM > facts[longest].lengthM) longest = k;
  });
  return flags.map((_, k) => k === longest);
}

function pathOf(lot: Lot, edges: number[], facts: EdgeFacts[]): Pt[] {
  const count = lot.outer.length;
  const path: Pt[] = [];
  const push = (p: Pt) => {
    const last = path[path.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-12) path.push(p);
  };
  for (const edge of edges) push(lot.outer[edge]);
  push(lot.outer[(edges[edges.length - 1] + 1) % count]);
  if (path.length === 1 && facts[edges[0]].lengthM === 0) path.push(path[0]);
  return path;
}

export function labelSides(lot: Lot): LabelledLot {
  const count = lot.outer.length;
  const outwardTurn = signedArea(lot.outer) >= 0 ? 1 : -1;
  const facts: EdgeFacts[] = lot.outer.map((a, k) => {
    const b = lot.outer[(k + 1) % count];
    const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const direction: Pt =
      lengthM === 0 ? [0, 0] : [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM];
    return { lengthM, direction };
  });
  const real = facts.map((fact) => fact.lengthM >= SIDES.minEdgeM);
  const outwardOf = (direction: Pt): Pt =>
    outwardTurn > 0 ? [direction[1], -direction[0]] : [-direction[1], direction[0]];

  // a short edge takes the flag of the real edge before it
  const raw = streetFlags(lot, facts);
  const street = raw.slice();
  const firstReal = real.indexOf(true);
  for (let step = 0; step < count; step++) {
    const k = (firstReal + step) % count;
    if (!real[k]) street[k] = street[(k - 1 + count) % count];
  }

  // cut the ring into runs: where the flag changes, or the direction has turned too far
  let start = 0;
  for (let k = 0; k < count; k++) {
    if (street[k] !== street[(k - 1 + count) % count] && real[k]) {
      start = k;
      break;
    }
  }
  const runs: number[][] = [];
  let startDirection: Pt = [0, 0];
  for (let step = 0; step < count; step++) {
    const k = (start + step) % count;
    const run = runs[runs.length - 1];
    let cut = !run;
    if (run && real[k]) {
      cut =
        street[k] !== street[run[0]] ||
        angleBetweenDeg(startDirection, facts[k].direction) > SIDES.sideTurnDeg;
    }
    if (cut) {
      runs.push([k]);
      startDirection = facts[k].direction;
    } else {
      run.push(k);
    }
  }

  // the reference normal: the frame's front, or the longest side's when no side faced a street
  const fallback = !lot.streetSides.some((flag, k) => flag && real[k]);
  const longestEdge = street.indexOf(true);
  const reference: Pt = fallback ? outwardOf(facts[longestEdge].direction) : FRONT_NORMAL;
  // turn the reference onto the frame's front: (reference -> (0, -1))
  const turnToFront = (n: Pt): Pt => [
    n[0] * -reference[1] + n[1] * reference[0],
    n[0] * -reference[0] + n[1] * -reference[1]
  ];

  const sides: Side[] = runs.map((edges) => {
    const path = pathOf(lot, edges, facts);
    let sum: Pt = [0, 0];
    let lengthM = 0;
    for (const edge of edges) {
      const n = outwardOf(facts[edge].direction);
      sum = [sum[0] + n[0] * facts[edge].lengthM, sum[1] + n[1] * facts[edge].lengthM];
      lengthM += facts[edge].lengthM;
    }
    const size = Math.hypot(sum[0], sum[1]);
    const normal: Pt = size === 0 ? [0, 0] : [sum[0] / size, sum[1] / size];
    const turned = turnToFront(normal);
    let role: SideRole = 'front';
    let best = -Infinity;
    for (const [name, direction] of ROLE_NORMALS) {
      const alignment = turned[0] * direction[0] + turned[1] * direction[1];
      if (alignment > best + 1e-9) {
        best = alignment;
        role = name;
      }
    }
    let label: SideLabel = 'side';
    if (street[edges[0]]) label = 'street';
    else if (angleBetweenDeg(turned, [0, 1]) <= SIDES.rearFacingDeg) {
      label = 'rear';
      role = 'back';
    }
    return { index: 0, label, role, edges, path, lengthM, normal };
  });

  // start the list at the side holding edge 0, in ring order
  const first = Math.max(
    0,
    sides.findIndex((side) => side.edges.includes(0))
  );
  const ordered = [...sides.slice(first), ...sides.slice(0, first)];
  ordered.forEach((side, index) => {
    side.index = index;
  });
  return { lot, sides: ordered };
}
