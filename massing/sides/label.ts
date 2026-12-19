import type { Pt } from '../geom/frame';
import type { Lot } from '../population/types';
import { byPosition, keptVertices } from './simplify';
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
 * - `kinkM`: turns are measured on the outline with kinks under this taken out: a vertex within
 *   this of the line through its neighbours, or at the end of an edge shorter than this, carries
 *   no turn; each edge takes the side of the simplified edge it lies along.
 * - `minEdgeM`: a shorter edge joins the side before it.
 */
export const SIDES = {
  sideTurnDeg: 50,
  cornerWindowM: 8,
  rearFacingDeg: 45,
  rearFallbackDeg: 70,
  gapPieceM: 2,
  kinkM: 0.25,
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
  // the outline with its kinks taken out: each simplified edge covers the original edges
  // between its two kept vertices
  const kept = keptVertices(lot.outer, true, SIDES.kinkM);
  if (kept.length < 2) return whole();
  const m = kept.length;
  const at = (j: number): number => ((j % m) + m) % m;
  const covers = kept.map((from, j) => {
    const to = kept[at(j + 1)];
    const edges: number[] = [];
    for (let k = from; edges.length === 0 || k % count !== to; k++) edges.push(k % count);
    return edges;
  });
  const units: EdgeFacts[] = kept.map((from, j) => {
    const a = lot.outer[from];
    const b = lot.outer[kept[at(j + 1)]];
    const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return {
      lengthM,
      direction: lengthM === 0 ? [0, 0] : [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM],
      middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    };
  });

  // the street flag of a simplified edge: street for at least half of the length it covers
  let street = covers.map((edges) => {
    let flagged = 0;
    let total = 0;
    for (const k of edges) {
      total += facts[k].lengthM;
      if (lot.streetSides[k]) flagged += facts[k].lengthM;
    }
    return total > 0 ? flagged * 2 >= total : edges.some((k) => Boolean(lot.streetSides[k]));
  });
  let referenceEdge = -1;
  if (!street.some(Boolean)) {
    const longest = Math.max(...units.map((u) => u.lengthM));
    const tied = units.map((_, j) => j).filter((j) => units[j].lengthM >= longest - EPSILON);
    referenceEdge = tied.sort((a, b) => byPosition(units[a].middle, units[b].middle))[0];
    street = units.map((_, j) => j === referenceEdge);
  } else {
    // a short unflagged piece between two flagged, nearly collinear ones is street too
    const flagged = street;
    street = flagged.map((flag, j) => {
      if (flag || units[j].lengthM >= SIDES.gapPieceM) return flag;
      return (
        flagged[at(j - 1)] &&
        flagged[at(j + 1)] &&
        angleBetweenDeg(units[at(j - 1)].direction, units[at(j + 1)].direction) < SIDES.sideTurnDeg
      );
    });
  }

  // normals in the frame turned so that the street's is the frame's front (0, -1)
  const reference: Pt =
    referenceEdge >= 0 ? outwardOf(units[referenceEdge].direction) : FRONT_NORMAL;
  const turnToFront = (n: Pt): Pt => [
    n[0] * -reference[1] + n[1] * reference[0],
    n[0] * -reference[0] + n[1] * -reference[1]
  ];
  const edgeNormal = units.map((u) => turnToFront(outwardOf(u.direction)));

  // rear edges: facing the back squarely, else the non-street ones most nearly opposite the street
  const angleToBack = edgeNormal.map((n) => angleBetweenDeg(n, [0, 1]));
  let rear = units.map((_, j) => !street[j] && angleToBack[j] <= SIDES.rearFacingDeg + 1e-6);
  if (!rear.some(Boolean)) {
    const open = units.map((_, j) => j).filter((j) => !street[j]);
    const long = open.filter((j) => units[j].lengthM >= REAR_MIN_EDGE_M);
    const pool = long.length > 0 ? long : open;
    const best = Math.min(...pool.map((j) => angleToBack[j]));
    if (best <= SIDES.rearFallbackDeg) {
      rear = units.map((_, j) => pool.includes(j) && angleToBack[j] <= best + REAR_SPREAD_DEG);
    }
  }

  // cut before simplified edge j: the label changes, or a corner is turned there
  const cut = units.map((_, j) => street[j] !== street[at(j - 1)] || rear[j] !== rear[at(j - 1)]);
  const vertexAt = (j: number): Pt => lot.outer[kept[j]];
  const turn = units.map((u, j) => {
    const [ax, ay] = units[at(j - 1)].direction;
    const [bx, by] = u.direction;
    return (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180 * outwardTurn) / Math.PI;
  });
  // a vertex that turns far enough by itself is a corner outright
  turn.forEach((angle, j) => {
    if (Math.abs(angle) >= SIDES.sideTurnDeg - 1e-9) cut[j] = true;
  });
  // vertices each turning less, linked by a window that turns far enough in all, make one corner;
  // a window never reaches over a cut
  const parent = units.map((_, j) => j);
  const root = (j: number): number => (parent[j] === j ? j : (parent[j] = root(parent[j])));
  const marked = units.map(() => false);
  for (let i = 0; i < m; i++) {
    if (cut[i]) continue;
    let sum = turn[i];
    let along = 0;
    for (let len = 0; len < m; len++) {
      if (len > 0) {
        along += units[at(i + len - 1)].lengthM;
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

  // the runs: from each cut to the next, the original edges the simplified edges cover
  const firstUnit = Math.max(0, cut.findIndex(Boolean));
  const runs: number[][] = [];
  const runUnit: number[] = [];
  for (let step = 0; step < m; step++) {
    const j = (firstUnit + step) % m;
    if (runs.length === 0 || cut[j]) {
      runs.push([...covers[j]]);
      runUnit.push(j);
    } else runs[runs.length - 1].push(...covers[j]);
  }

  const sides: Side[] = runs.map((edges, r) => {
    const j = runUnit[r];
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
