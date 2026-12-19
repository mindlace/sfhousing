import type { Pt } from '../geom/frame';
import type { Lot } from '../population/types';
import type { LabelledLot, Side, SideLabel, SideRole } from './types';

/**
 * Builder's calls, to be set on group 0's library (Task 21).
 *
 * - `sideTurnDeg` / `cornerWindowM`: a side ends at a corner, where the path turns this much or
 *   more within this length of path. A long curve that turns further than this over a longer
 *   stretch is one side.
 * - `rearFacingDeg`: rear is a run facing within this angle of the frame's back (0, 1).
 * - `rearFallbackDeg`: when no edge faces that squarely, the non-street edges most nearly
 *   opposite the street are rear, up to this far off the back.
 * - `gapPieceM`: an unflagged piece shorter than this between two flagged, nearly collinear
 *   pieces is part of the street.
 * - `minEdgeM`: a shorter edge joins the side before it.
 */
export const SIDES = {
  sideTurnDeg: 50,
  cornerWindowM: 8,
  rearFacingDeg: 45,
  rearFallbackDeg: 70,
  gapPieceM: 2,
  minEdgeM: 0.05
} as const;

const FRONT_NORMAL: Pt = [0, -1];
const ROLE_NORMALS: readonly [SideRole, Pt][] = [
  ['front', [0, -1]],
  ['right', [1, 0]],
  ['back', [0, 1]],
  ['left', [-1, 0]]
];
const EPSILON = 1e-9;
/** Fallback rear edges: those within this many degrees of the best-facing edge. */
const REAR_SPREAD_DEG = 5;
/** Rear edges the fallback picks from need this much length, when any have it. */
const REAR_MIN_EDGE_M = 2;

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
  middle: Pt;
}

/** Orders points by position alone, so a tie never depends on where the ring starts. */
const byPosition = (a: Pt, b: Pt): number => {
  const dy = Math.round(a[1] * 1e6) - Math.round(b[1] * 1e6);
  return dy !== 0 ? dy : Math.round(a[0] * 1e6) - Math.round(b[0] * 1e6);
};

function pathOf(lot: Lot, edges: number[]): Pt[] {
  const count = lot.outer.length;
  const path: Pt[] = [];
  const push = (p: Pt) => {
    const last = path[path.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-12) path.push(p);
  };
  for (const edge of edges) push(lot.outer[edge]);
  push(lot.outer[(edges[edges.length - 1] + 1) % count]);
  if (path.length === 1) path.push(path[0]);
  return path;
}

export function labelSides(lot: Lot): LabelledLot {
  const count = lot.outer.length;
  const outwardTurn = signedArea(lot.outer) >= 0 ? 1 : -1;
  const outwardOf = (direction: Pt): Pt =>
    outwardTurn > 0 ? [direction[1], -direction[0]] : [-direction[1], direction[0]];
  const facts: EdgeFacts[] = lot.outer.map((a, k) => {
    const b = lot.outer[(k + 1) % count];
    const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return {
      lengthM,
      direction: lengthM === 0 ? [0, 0] : [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM],
      middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    };
  });
  // the real edges, in ring order; a short one belongs to the real edge before it
  const real: number[] = [];
  facts.forEach((fact, k) => {
    if (fact.lengthM >= SIDES.minEdgeM) real.push(k);
  });
  const whole = (): LabelledLot => {
    const edges = lot.outer.map((_, k) => k);
    const side: Side = {
      index: 0,
      label: 'street',
      role: 'front',
      edges,
      path: pathOf(lot, edges),
      lengthM: facts.reduce((sum, fact) => sum + fact.lengthM, 0),
      normal: [0, 0]
    };
    return { lot, sides: count === 0 ? [] : [side] };
  };
  if (real.length < 2) return whole();
  const m = real.length;
  const at = (j: number): number => ((j % m) + m) % m;

  // the street flags of the real edges; with none, the longest edge, ties by position
  let street = real.map((k) => Boolean(lot.streetSides[k]));
  let referenceEdge = -1;
  if (!street.some(Boolean)) {
    const longest = Math.max(...real.map((k) => facts[k].lengthM));
    const tied = real.filter((k) => facts[k].lengthM >= longest - EPSILON);
    referenceEdge = tied.sort((a, b) => byPosition(facts[a].middle, facts[b].middle))[0];
    street = real.map((k) => k === referenceEdge);
  } else {
    // a short unflagged piece between two flagged, nearly collinear ones is street too
    const flagged = street;
    street = flagged.map((flag, j) => {
      if (flag || facts[real[j]].lengthM >= SIDES.gapPieceM) return flag;
      const before = facts[real[at(j - 1)]];
      const after = facts[real[at(j + 1)]];
      return (
        flagged[at(j - 1)] &&
        flagged[at(j + 1)] &&
        angleBetweenDeg(before.direction, after.direction) < SIDES.sideTurnDeg
      );
    });
  }

  // normals in the frame turned so that the street's is the frame's front (0, -1)
  const reference: Pt =
    referenceEdge >= 0 ? outwardOf(facts[referenceEdge].direction) : FRONT_NORMAL;
  const turnToFront = (n: Pt): Pt => [
    n[0] * -reference[1] + n[1] * reference[0],
    n[0] * -reference[0] + n[1] * -reference[1]
  ];
  const edgeNormal = real.map((k) => turnToFront(outwardOf(facts[k].direction)));

  // rear edges: facing the back squarely, else the non-street ones most nearly opposite the street
  const angleToBack = edgeNormal.map((n) => angleBetweenDeg(n, [0, 1]));
  let rear = real.map((_, j) => !street[j] && angleToBack[j] <= SIDES.rearFacingDeg + 1e-6);
  if (!rear.some(Boolean)) {
    const open = real.map((_, j) => j).filter((j) => !street[j]);
    const long = open.filter((j) => facts[real[j]].lengthM >= REAR_MIN_EDGE_M);
    const pool = long.length > 0 ? long : open;
    const best = Math.min(...pool.map((j) => angleToBack[j]));
    if (best <= SIDES.rearFallbackDeg) {
      rear = real.map((_, j) => pool.includes(j) && angleToBack[j] <= best + REAR_SPREAD_DEG);
    }
  }

  // cut before real edge j: the label changes, or a corner is turned there
  const cut = real.map((_, j) => street[j] !== street[at(j - 1)] || rear[j] !== rear[at(j - 1)]);
  const vertexAt = (j: number): Pt => lot.outer[real[j]];
  const turn = real.map((k, j) => {
    const [ax, ay] = facts[real[at(j - 1)]].direction;
    const [bx, by] = facts[k].direction;
    return (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180 * outwardTurn) / Math.PI;
  });
  // a vertex that turns far enough by itself is a corner outright
  turn.forEach((angle, j) => {
    if (Math.abs(angle) >= SIDES.sideTurnDeg - 1e-9) cut[j] = true;
  });
  // vertices each turning less, linked by a window that turns far enough in all, make one corner;
  // a window never reaches over a cut
  const parent = real.map((_, j) => j);
  const root = (j: number): number => (parent[j] === j ? j : (parent[j] = root(parent[j])));
  const marked = real.map(() => false);
  for (let i = 0; i < m; i++) {
    if (cut[i]) continue;
    let sum = turn[i];
    let along = 0;
    for (let len = 0; len < m; len++) {
      if (len > 0) {
        along += facts[real[at(i + len - 1)]].lengthM;
        if (along > SIDES.cornerWindowM || cut[at(i + len)]) break;
        sum += turn[at(i + len)];
      }
      if (Math.abs(sum) >= SIDES.sideTurnDeg - 1e-9) {
        for (let k = 0; k <= len; k++) {
          marked[at(i + k)] = true;
          parent[root(at(i + k))] = root(i);
        }
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let j = 0; j < m; j++) {
    if (!marked[j]) continue;
    const key = root(j);
    groups.set(key, [...(groups.get(key) ?? []), j]);
  }
  // each corner is cut once, at its middle by turn; a tie goes by position
  for (const unordered of groups.values()) {
    const head = unordered.findIndex((v) => !unordered.includes(at(v - 1)));
    const members = head > 0 ? [...unordered.slice(head), ...unordered.slice(0, head)] : unordered;
    if (!members.some((v) => cut[v])) {
      const total = members.reduce((sum, v) => sum + Math.abs(turn[v]), 0);
      let before = 0;
      let best = members[0];
      let bestImbalance = Infinity;
      for (const v of members) {
        const imbalance = Math.abs(2 * before + Math.abs(turn[v]) - total);
        const better =
          imbalance < bestImbalance - 1e-6 ||
          (Math.abs(imbalance - bestImbalance) <= 1e-6 &&
            byPosition(vertexAt(v), vertexAt(best)) < 0);
        if (better) {
          best = v;
          bestImbalance = imbalance;
        }
        before += Math.abs(turn[v]);
      }
      cut[best] = true;
    }
  }

  // the runs: from each cut to the next, the short edges with the real edge before them
  const startReal = cut.findIndex(Boolean);
  const labelOf = new Map<number, number>();
  real.forEach((k, j) => labelOf.set(k, j));
  const runs: number[][] = [];
  const firstEdge = startReal >= 0 ? real[startReal] : 0;
  for (let step = 0; step < count; step++) {
    const k = (firstEdge + step) % count;
    const j = labelOf.get(k);
    if (runs.length === 0 || (j !== undefined && cut[j])) runs.push([k]);
    else runs[runs.length - 1].push(k);
  }

  const sides: Side[] = runs.map((edges) => {
    const j = labelOf.get(edges[0])!;
    const path = pathOf(lot, edges);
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
      if (alignment > best + EPSILON) {
        best = alignment;
        role = name;
      }
    }
    const label: SideLabel = street[j] ? 'street' : rear[j] ? 'rear' : 'side';
    if (label === 'rear') role = 'back';
    return { index: 0, label, role, edges, path, lengthM, normal };
  });

  // start the list at the side holding edge 0, in ring order
  const holding = Math.max(
    0,
    sides.findIndex((side) => side.edges.includes(0))
  );
  const ordered = [...sides.slice(holding), ...sides.slice(0, holding)];
  ordered.forEach((side, index) => {
    side.index = index;
  });
  return { lot, sides: ordered };
}
