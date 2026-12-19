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
 * - `streetRunM`: a side is cut wherever the street flag changes, and a flagged run this long or
 *   longer is a street side of its own; a shorter one is street only when no run is this long.
 * - `streetRunM` also sets which street sides count for the pattern and for `throughFrontageM`.
 * - `throughFrontageM`: a lot is a through lot, with no rear, when its counted street sides
 *   facing the back total this much or more (`isThrough`, shared with `patternOf`).
 * - `wallJogM`: a rear run shorter than this, with a side at both ends, lying more than this in
 *   front of the longest rear run, is a side (a jog in a side wall); a side run between two rear
 *   runs is rear when shorter than this.
 * - `rearStepDeg`: a side run between two rear runs is rear too when it faces within this angle
 *   of the frame's back (a step in the back line, not the wall of a tail or notch).
 * - `kinkM`: turns are measured on the outline with kinks under this taken out: a vertex within
 *   this of the segment between its neighbours, or at the end of an edge shorter than this,
 *   carries no turn, unless the street flag changes there; each edge takes the side of the
 *   simplified edge whose kept ends it lies between, and a side's path is the simplified one.
 * - `minEdgeM`: a shorter edge joins the side before it, and takes the street flag of the edge
 *   before it.
 */
export const SIDES = {
  sideTurnDeg: 50,
  cornerWindowM: 8,
  rearFacingDeg: 45,
  rearFallbackDeg: 70,
  gapPieceM: 2,
  streetRunM: 2,
  throughFrontageM: 5,
  wallJogM: 3,
  rearStepDeg: 80,
  kinkM: 0.25,
  minEdgeM: 0.05
} as const;

/**
 * Whether street sides make a through lot: those of `SIDES.streetRunM` or more (all of them when
 * none is) that face the back total `SIDES.throughFrontageM` or more. `labelSides` and
 * `patternOf` both decide it here.
 */
export function isThrough(streets: readonly { lengthM: number; role: SideRole }[]): boolean {
  const long = streets.filter((side) => side.lengthM >= SIDES.streetRunM);
  const counted = long.length > 0 ? long : streets;
  const back = counted
    .filter((side) => side.role === 'back')
    .reduce((sum, side) => sum + side.lengthM, 0);
  return back >= SIDES.throughFrontageM - 1e-9;
}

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

/** The outline with its kinks taken out, a vertex where the street flag changes kept. */
interface Outline {
  /** The kept vertices, indices of lot.outer, in ring order. */
  kept: number[];
  /** The original edges each simplified edge covers, from its kept vertex to the next. */
  covers: number[][];
  units: EdgeFacts[];
  /** Each simplified edge's street flag: that of the longest edge it covers. */
  flags: boolean[];
}

function outlineOf(lot: Lot, facts: EdgeFacts[], edgeFlags: boolean[]): Outline | null {
  const count = lot.outer.length;
  const pinned = lot.outer.map((_, k) => edgeFlags[(k - 1 + count) % count] !== edgeFlags[k]);
  const kept = keptVertices(lot.outer, true, SIDES.kinkM, pinned);
  if (kept.length < 2) return null;
  const m = kept.length;
  const covers = kept.map((from, j) => {
    const to = kept[(j + 1) % m];
    const edges: number[] = [];
    for (let k = from; edges.length === 0 || k % count !== to; k++) edges.push(k % count);
    return edges;
  });
  const units: EdgeFacts[] = kept.map((from, j) => {
    const a = lot.outer[from];
    const b = lot.outer[kept[(j + 1) % m]];
    const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return {
      lengthM,
      direction: lengthM === 0 ? [0, 0] : [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM],
      middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    };
  });
  const flags = covers.map((edges) => {
    let longest = edges[0];
    for (const k of edges) if (facts[k].lengthM > facts[longest].lengthM) longest = k;
    return edgeFlags[longest];
  });
  return { kept, covers, units, flags };
}

/** The maximal runs of equal values around a ring; one run from 0 when all are equal. */
function cyclicRuns(values: readonly boolean[]): number[][] {
  const m = values.length;
  const first = values.findIndex((v, j) => v !== values[(j - 1 + m) % m]);
  if (first < 0) return [values.map((_, j) => j)];
  const runs: number[][] = [];
  for (let step = 0; step < m; step++) {
    const j = (first + step) % m;
    if (runs.length === 0 || values[j] !== values[(j - 1 + m) % m]) runs.push([j]);
    else runs[runs.length - 1].push(j);
  }
  return runs;
}

/** A short unflagged run between two flagged simplified edges nearly in line is street. */
function gapsClosed(outline: Outline): boolean[] {
  const { units } = outline;
  const m = units.length;
  const street = [...outline.flags];
  const runs = cyclicRuns(street);
  if (runs.length < 2) return street;
  for (const run of runs) {
    if (street[run[0]]) continue;
    if (run.reduce((sum, j) => sum + units[j].lengthM, 0) >= SIDES.gapPieceM) continue;
    const before = (run[0] - 1 + m) % m;
    const after = (run[run.length - 1] + 1) % m;
    if (before === after) continue;
    if (angleBetweenDeg(units[before].direction, units[after].direction) < SIDES.sideTurnDeg) {
      for (const j of run) street[j] = true;
    }
  }
  return street;
}

interface Cutter {
  /** The cuts before each simplified edge: where `labelCut` says, and at each corner. */
  cutsFor: (labelCut: boolean[]) => boolean[];
  /** The runs of simplified edges from each cut to the next. */
  runsOf: (cut: boolean[]) => number[][];
  lengthOf: (run: number[]) => number;
}

function cutterOf(lot: Lot, outline: Outline, outwardTurn: number): Cutter {
  const { kept, units } = outline;
  const m = kept.length;
  const at = (j: number): number => ((j % m) + m) % m;
  const vertexAt = (j: number): Pt => lot.outer[kept[j]];
  const turn = units.map((u, j) => {
    const [ax, ay] = units[at(j - 1)].direction;
    const [bx, by] = u.direction;
    return (Math.atan2(ax * by - ay * bx, ax * bx + ay * by) * 180 * outwardTurn) / Math.PI;
  });
  const cutsFor = (labelCut: boolean[]): boolean[] => {
    const cut = [...labelCut];
    // a vertex that turns far enough by itself is a corner outright
    turn.forEach((angle, j) => {
      if (Math.abs(angle) >= SIDES.sideTurnDeg - 1e-9) cut[j] = true;
    });
    // vertices each turning less, linked by a window that turns far enough in all, make one
    // corner; a window never reaches over a cut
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
      const members =
        head > 0 ? [...unordered.slice(head), ...unordered.slice(0, head)] : unordered;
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
    return cut;
  };
  const runsOf = (cut: boolean[]): number[][] => {
    const first = Math.max(0, cut.findIndex(Boolean));
    const runs: number[][] = [];
    for (let step = 0; step < m; step++) {
      const j = (first + step) % m;
      if (runs.length === 0 || cut[j]) runs.push([j]);
      else runs[runs.length - 1].push(j);
    }
    return runs;
  };
  const lengthOf = (run: number[]): number => run.reduce((sum, j) => sum + units[j].lengthM, 0);
  return { cutsFor, runsOf, lengthOf };
}

/** Where a ring of labels changes: before each index whose label differs from the one before. */
const changes = <T>(labels: readonly T[]): boolean[] =>
  labels.map((label, j) => label !== labels[(j - 1 + labels.length) % labels.length]);

/**
 * The street on the simplified edges: the flags with short gaps closed; then the street sides
 * (cut where the flag changes and at corners), and one shorter than `streetRunM` is not street
 * when a longer one exists.
 */
function streetOf(lot: Lot, outline: Outline, outwardTurn: number): boolean[] {
  const street = gapsClosed(outline);
  const { cutsFor, runsOf, lengthOf } = cutterOf(lot, outline, outwardTurn);
  // until nothing changes, so a scrap left at a run's end by the one before it goes too
  for (;;) {
    const runs = runsOf(cutsFor(changes(street)));
    const n = runs.length;
    if (!runs.some((run) => street[run[0]] && lengthOf(run) >= SIDES.streetRunM)) break;
    const short = runs.filter((run, r) => {
      if (!street[run[0]] || lengthOf(run) >= SIDES.streetRunM) return false;
      // a short street side between two street sides stays: only a run's end scrap goes
      return !street[runs[(r - 1 + n) % n][0]] || !street[runs[(r + 1) % n][0]];
    });
    if (short.length === 0) break;
    for (const run of short) for (const j of run) street[j] = false;
  }
  return street;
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
    const path: Pt[] = edges.map((k) => lot.outer[k]);
    path.push(lot.outer[0]);
    const side: Side = {
      index: 0,
      label: 'street',
      role: 'front',
      edges,
      path,
      lengthM: facts.reduce((sum, fact) => sum + fact.lengthM, 0),
      normal: [0, 0]
    };
    return { lot, sides: count === 0 ? [] : [side] };
  };

  // the street flag of each edge; an edge shorter than minEdgeM takes the flag of the edge before
  const raw = lot.outer.map((_, k) => Boolean(lot.streetSides[k]));
  const real = facts.map((fact) => fact.lengthM >= SIDES.minEdgeM);
  const edgeFlags = raw.map((flag, k) => {
    if (real[k] || !real.some(Boolean)) return flag;
    let j = k;
    do j = (j - 1 + count) % count;
    while (!real[j]);
    return raw[j];
  });

  let outline = outlineOf(lot, facts, edgeFlags);
  if (!outline) return whole();
  let street: boolean[];
  let referenceEdge = -1;
  if (!edgeFlags.some(Boolean)) {
    // no street in the data: the longest simplified edge is the street, ties by position
    const units = outline.units;
    const longest = Math.max(...units.map((u) => u.lengthM));
    const tied = units.map((_, j) => j).filter((j) => units[j].lengthM >= longest - EPSILON);
    referenceEdge = tied.sort((a, b) => byPosition(units[a].middle, units[b].middle))[0];
    street = units.map((_, j) => j === referenceEdge);
  } else {
    // the street rules settle each edge's flag; the outline is then drawn again from them, so a
    // closed gap or a dropped short street side keeps no vertex for its own sake
    const settledUnits = streetOf(lot, outline, outwardTurn);
    const settled = new Array<boolean>(count).fill(false);
    outline.covers.forEach((edges, j) => {
      for (const k of edges) settled[k] = settledUnits[j];
    });
    if (settled.some((flag, k) => flag !== edgeFlags[k])) {
      outline = outlineOf(lot, facts, settled);
      if (!outline) return whole();
    }
    street = outline.flags;
  }
  const { kept, covers, units } = outline;
  const m = kept.length;
  const at = (j: number): number => ((j % m) + m) % m;

  // normals in the frame turned so that the street's is the frame's front (0, -1)
  const reference: Pt =
    referenceEdge >= 0 ? outwardOf(units[referenceEdge].direction) : FRONT_NORMAL;
  const turnToFront = (n: Pt): Pt => [
    n[0] * -reference[1] + n[1] * reference[0],
    n[0] * -reference[0] + n[1] * -reference[1]
  ];
  const edgeNormal = units.map((u) => turnToFront(outwardOf(u.direction)));
  const vertexAt = (j: number): Pt => lot.outer[kept[j]];
  const { cutsFor, runsOf, lengthOf } = cutterOf(lot, outline, outwardTurn);
  const streetCut = changes(street);

  /** The role of a run of original edges: the nearest of the four directions to its normal. */
  const normalOf = (edges: number[]): Pt => {
    let sum: Pt = [0, 0];
    for (const edge of edges) {
      const n = outwardOf(facts[edge].direction);
      sum = [sum[0] + n[0] * facts[edge].lengthM, sum[1] + n[1] * facts[edge].lengthM];
    }
    const size = Math.hypot(sum[0], sum[1]);
    return size === 0 ? [0, 0] : [sum[0] / size, sum[1] / size];
  };
  const roleOf = (normal: Pt): SideRole => {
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
    return role;
  };

  // a through lot (enough street frontage facing the back) has no rear
  const through = isThrough(
    runsOf(cutsFor(streetCut))
      .filter((run) => street[run[0]])
      .map((run) => ({
        lengthM: lengthOf(run),
        role: roleOf(normalOf(run.flatMap((j) => covers[j])))
      }))
  );

  // rear edges: facing the back squarely, else the non-street ones most nearly opposite the street
  const angleToBack = edgeNormal.map((n) => angleBetweenDeg(n, [0, 1]));
  const open = through ? [] : units.map((_, j) => j).filter((j) => !street[j]);
  const rear = units.map(
    (_, j) => open.includes(j) && angleToBack[j] <= SIDES.rearFacingDeg + 1e-6
  );
  if (!rear.some(Boolean) && open.length > 0) {
    const long = open.filter((j) => units[j].lengthM >= REAR_MIN_EDGE_M);
    const pool = long.length > 0 ? long : open;
    const best = Math.min(...pool.map((j) => angleToBack[j]));
    if (best <= SIDES.rearFallbackDeg) {
      for (const j of pool) if (angleToBack[j] <= best + REAR_SPREAD_DEG) rear[j] = true;
    }
  }
  const labelOf = (j: number): SideLabel => (street[j] ? 'street' : rear[j] ? 'rear' : 'side');
  const labelCuts = (): boolean[] => changes(units.map((_, j) => labelOf(j)));
  let runs = runsOf(cutsFor(labelCuts()));
  const neighbours = (r: number): [number, number] => {
    const n = runs.length;
    return [runs[(r - 1 + n) % n][0], runs[(r + 1) % n][0]];
  };

  // how far back a run lies: its middle along the frame's back, the length-weighted mean
  const depthOf = (run: number[]): number =>
    run.reduce(
      (sum, j) =>
        sum -
        (units[j].middle[0] * reference[0] + units[j].middle[1] * reference[1]) * units[j].lengthM,
      0
    ) / Math.max(lengthOf(run), EPSILON);

  // a short rear run with a side at both ends, lying more than wallJogM in front of the longest
  // rear run, is a jog in a side wall
  const rearRuns = runs.filter((run) => rear[run[0]]);
  const longestRear = rearRuns.reduce<number[] | null>(
    (best, run) => (best === null || lengthOf(run) > lengthOf(best) ? run : best),
    null
  );
  const jogs = runs.filter((run, r) => {
    if (runs.length < 3 || !rear[run[0]] || lengthOf(run) >= SIDES.wallJogM) return false;
    if (longestRear === null || longestRear === run) return false;
    const [before, after] = neighbours(r);
    return (
      labelOf(before) === 'side' &&
      labelOf(after) === 'side' &&
      depthOf(run) < depthOf(longestRear) - SIDES.wallJogM
    );
  });
  for (const run of jogs) for (const j of run) rear[j] = false;
  // on a lot with a rear, a side run between two rear runs is rear when it is short or faces
  // nearly back (a step in the back line); the walls of a tail or a notch stay sides
  const between = runs.filter((run, r) => {
    if (runs.length < 3 || labelOf(run[0]) !== 'side') return false;
    const [before, after] = neighbours(r);
    if (!rear[before] || !rear[after]) return false;
    const facing = angleBetweenDeg(turnToFront(normalOf(run.flatMap((j) => covers[j]))), [0, 1]);
    return lengthOf(run) < SIDES.wallJogM || facing < SIDES.rearStepDeg;
  });
  for (const run of between) for (const j of run) rear[j] = true;
  if (jogs.length > 0 || between.length > 0) runs = runsOf(cutsFor(labelCuts()));

  const sides: Side[] = runs.map((run) => {
    const edges = run.flatMap((j) => covers[j]);
    const path: Pt[] = [];
    for (const j of [...run, at(run[run.length - 1] + 1)]) {
      const p = vertexAt(j);
      const last = path[path.length - 1];
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-12) path.push(p);
    }
    if (path.length === 1) path.push(path[0]);
    const normal = normalOf(edges);
    let role = roleOf(normal);
    const label = labelOf(run[0]);
    if (label === 'rear') role = 'back';
    return { index: 0, label, role, edges, path, lengthM: lengthOf(run), normal };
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
