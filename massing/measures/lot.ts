import type { HeightGrid } from '../geom/grid';
import type { LOT_MEASURE_IDS } from './registry';

export type LotMeasures = Record<(typeof LOT_MEASURE_IDS)[number], number>;

/** A roof level counts when it holds more than this share of the built area. */
const LEVEL_SHARE = 0.05;
/** Distance bands from the street, in metres, for the three near measures. */
const BANDS_M = [7, 14, 21];
/** The rear is the part of the depth beyond this share. */
const REAR_FROM = 0.7;
/** The trial's cells were 3 m: corners are counted per sqrt of that many cells. */
const TRIAL_CELL_M = 3;
/** Boundary-length estimate, see `boundaryLengthM`: the middle of the eight directions' sine sums. */
const DIRECTION_SUM = 5.07;
/** Contour corners: a loop is simplified to this before its turning is read. */
const CORNER_TOLERANCE_M = 0.75;
/** An outline edge this long is a straight stretch between corners. */
const STRAIGHT_M = 3;
/** A run of turns is a corner when its net turn is at least this: 30 degrees. */
const CORNER_TURN_RAD = (30 * Math.PI) / 180;

type Cell = (i: number, j: number) => number;

const storiesAt =
  (g: HeightGrid): Cell =>
  (i, j) =>
    i < 0 || j < 0 || i >= g.nx || j >= g.ny ? 0 : g.stories[j * g.nx + i];

/**
 * Length of the line between cells where `differs` holds, from pair counts along eight directions
 * (the lattice offsets (1, 0), (0, 1), (1, ±1), (2, ±1), (1, ±2)): a boundary of length s at
 * angle φ is crossed by s·l·|sin(φ − θ)| of the pairs of spacing l, and the eight sines sum to
 * 4.94 to 5.19 whatever φ, so the estimate stays within 2.5% of the line at any angle, which a
 * count of cell sides (up to 41% long on a diagonal) does not.
 */
function boundaryLengthM(g: HeightGrid, differs: (a: number, b: number) => boolean): number {
  const at = storiesAt(g);
  const offsets: [number, number, number][] = [
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, Math.SQRT2],
    [1, -1, Math.SQRT2],
    [2, 1, Math.sqrt(5)],
    [1, 2, Math.sqrt(5)],
    [2, -1, Math.sqrt(5)],
    [1, -2, Math.sqrt(5)]
  ];
  let total = 0;
  for (let j = -2; j <= g.ny + 1; j++)
    for (let i = -2; i <= g.nx + 1; i++) {
      const here = at(i, j);
      for (const [di, dj, spacing] of offsets)
        if (differs(here, at(i + di, j + dj))) total += 1 / spacing;
    }
  return (total * g.cellM) / DIRECTION_SUM;
}

type Pt = [number, number];

/** The built mask's outlines as closed loops through the midpoints between cell centres. */
function contourLoops(g: HeightGrid): Pt[][] {
  const at = storiesAt(g);
  const built = (i: number, j: number): boolean => at(i, j) > 0;
  // a crossing sits on the edge between two cell centres; h = along x, v = along y
  const keyOf = (kind: 'h' | 'v', i: number, j: number): string => `${kind}${i},${j}`;
  const pointOf = (key: string): Pt => {
    const [i, j] = key.slice(1).split(',').map(Number);
    return key[0] === 'h'
      ? [(i + 1) * g.cellM, (j + 0.5) * g.cellM]
      : [(i + 0.5) * g.cellM, (j + 1) * g.cellM];
  };
  const links = new Map<string, string[]>();
  const link = (a: string, b: string): void => {
    links.set(a, [...(links.get(a) ?? []), b]);
    links.set(b, [...(links.get(b) ?? []), a]);
  };
  for (let j = -1; j < g.ny; j++)
    for (let i = -1; i < g.nx; i++) {
      const a = built(i, j);
      const b = built(i + 1, j);
      const c = built(i + 1, j + 1);
      const d = built(i, j + 1);
      const bottom = keyOf('h', i, j);
      const right = keyOf('v', i + 1, j);
      const top = keyOf('h', i, j + 1);
      const left = keyOf('v', i, j);
      const count = [a, b, c, d].filter(Boolean).length;
      if (count === 0 || count === 4) continue;
      if (a === c && b === d) {
        // a saddle: the built cells stay joined, each unbuilt corner is cut off alone
        if (a) {
          link(bottom, right);
          link(left, top);
        } else {
          link(bottom, left);
          link(right, top);
        }
        continue;
      }
      const crossing = [
        a !== b ? bottom : null,
        b !== c ? right : null,
        d !== c ? top : null,
        a !== d ? left : null
      ].filter((k): k is string => k !== null);
      link(crossing[0], crossing[1]);
    }
  const seen = new Set<string>();
  const loops: Pt[][] = [];
  for (const start of links.keys()) {
    if (seen.has(start)) continue;
    const loop: Pt[] = [];
    let previous = '';
    let current = start;
    while (!seen.has(current)) {
      seen.add(current);
      loop.push(pointOf(current));
      const next = links.get(current)!.find((k) => k !== previous && !seen.has(k));
      if (next === undefined) break;
      previous = current;
      current = next;
    }
    loops.push(loop);
  }
  return loops;
}

function distanceToChord(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length;
}

/** Douglas-Peucker on an open chain, keeping both ends. */
function simplifyChain(chain: Pt[], toleranceM: number): Pt[] {
  if (chain.length < 3) return chain;
  const first = chain[0];
  const last = chain[chain.length - 1];
  let worst = -1;
  let worstAt = 0;
  for (let k = 1; k < chain.length - 1; k++) {
    const d = distanceToChord(chain[k], first, last);
    if (d > worst) {
      worst = d;
      worstAt = k;
    }
  }
  if (worst <= toleranceM) return [first, last];
  return [
    ...simplifyChain(chain.slice(0, worstAt + 1), toleranceM).slice(0, -1),
    ...simplifyChain(chain.slice(worstAt), toleranceM)
  ];
}

/** A closed loop simplified: split at the point farthest from its first, each half simplified. */
function simplifyLoop(loop: Pt[], toleranceM: number): Pt[] {
  if (loop.length < 4) return loop;
  let far = 0;
  let farthest = -1;
  loop.forEach((p, k) => {
    const d = Math.hypot(p[0] - loop[0][0], p[1] - loop[0][1]);
    if (d > farthest) {
      farthest = d;
      far = k;
    }
  });
  const one = simplifyChain(loop.slice(0, far + 1), toleranceM);
  const two = simplifyChain([...loop.slice(far), loop[0]], toleranceM);
  return [...one.slice(0, -1), ...two.slice(0, -1)];
}

/**
 * Corners of the built shape, read off the raster's outlines. Each outline is simplified to
 * 0.75 m, then cut into runs of turns joined by edges under 3 m; the runs are told apart by the
 * straight stretches (3 m or more) between them. A run's signed turns are added, so a stair
 * wiggle (one way, then back) cancels. A run whose net turn is 30 degrees or more is a corner,
 * one per right angle (at least one): a right-angle corner, even with its tip cut off by the
 * raster, counts 1.
 */
function cornerCount(g: HeightGrid): number {
  let corners = 0;
  for (const loop of contourLoops(g)) {
    const points = simplifyLoop(loop, CORNER_TOLERANCE_M);
    const n = points.length;
    if (n < 3) continue;
    const turns: number[] = [];
    const edgeAfter: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = points[(k + n - 1) % n];
      const b = points[k];
      const c = points[(k + 1) % n];
      turns.push(
        Math.atan2(
          (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]),
          (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])
        )
      );
      edgeAfter.push(Math.hypot(c[0] - b[0], c[1] - b[1]));
    }
    // start the walk after a straight stretch, so no run is split by the start
    const start = edgeAfter.findIndex((length) => length >= STRAIGHT_M);
    if (start < 0) {
      corners += Math.max(
        1,
        Math.round(Math.abs(turns.reduce((s, t) => s + t, 0)) / (Math.PI / 2))
      );
      continue;
    }
    let net = 0;
    const close = (): void => {
      if (Math.abs(net) >= CORNER_TURN_RAD)
        corners += Math.max(1, Math.round(Math.abs(net) / (Math.PI / 2)));
      net = 0;
    };
    for (let step = 1; step <= n; step++) {
      const k = (start + step) % n;
      net += turns[k];
      if (edgeAfter[k] >= STRAIGHT_M) close();
    }
  }
  return corners;
}

/** Open in-lot cells the lot's edge cannot be walked to, over the open and built cells. */
function enclosedCells(g: HeightGrid): number {
  const open = (k: number): boolean => g.inLot[k] === 1 && g.stories[k] === 0;
  const reached = new Uint8Array(g.inLot.length);
  const stack: number[] = [];
  const outsideLot = (i: number, j: number): boolean =>
    i < 0 || j < 0 || i >= g.nx || j >= g.ny || g.inLot[j * g.nx + i] === 0;
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      const k = j * g.nx + i;
      if (!open(k)) continue;
      if (
        outsideLot(i - 1, j) ||
        outsideLot(i + 1, j) ||
        outsideLot(i, j - 1) ||
        outsideLot(i, j + 1)
      ) {
        reached[k] = 1;
        stack.push(k);
      }
    }
  while (stack.length) {
    const k = stack.pop()!;
    const i = k % g.nx;
    const j = (k - i) / g.nx;
    for (const [di, dj] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1]
    ]) {
      const x = i + di;
      const y = j + dj;
      if (outsideLot(x, y)) continue;
      const r = y * g.nx + x;
      if (open(r) && !reached[r]) {
        reached[r] = 1;
        stack.push(r);
      }
    }
  }
  let enclosed = 0;
  for (let k = 0; k < reached.length; k++) if (open(k) && !reached[k]) enclosed++;
  return enclosed;
}

/** Every lot measure from one raster. A lot with no building gives 0 for the shape measures. */
export function measureLot(g: HeightGrid, lotAreaM2: number, homes: number): LotMeasures {
  const cellArea = g.cellM * g.cellM;
  let lotCells = 0;
  let builtCells = 0;
  let storiesSum = 0;
  let top = 0;
  let farthest = 1;
  const levels = new Map<number, number>();
  const near = BANDS_M.map(() => ({ ground: 0, built: 0 }));
  for (let k = 0; k < g.inLot.length; k++) {
    if (!g.inLot[k]) continue;
    lotCells++;
    farthest = Math.max(farthest, g.toStreet[k]);
    const stories = g.stories[k];
    const slot = Math.floor(g.toStreet[k] / BANDS_M[0]);
    if (slot < BANDS_M.length) {
      near[slot].ground++;
      if (stories > 0) near[slot].built++;
    }
    if (stories === 0) continue;
    builtCells++;
    storiesSum += stories;
    top = Math.max(top, stories);
    levels.set(stories, (levels.get(stories) ?? 0) + 1);
  }
  let rearGround = 0;
  let rearBuilt = 0;
  for (let k = 0; k < g.inLot.length; k++)
    if (g.inLot[k] && g.toStreet[k] > REAR_FROM * farthest) {
      rearGround++;
      if (g.stories[k] > 0) rearBuilt++;
    }
  const share = (built: number, ground: number): number => (ground ? built / ground : 0);
  const logs = {
    logLotArea: Math.log(Math.max(1, lotAreaM2)),
    logHomes: Math.log(Math.max(1, homes))
  };
  if (!lotCells || !builtCells)
    return {
      coverage: 0,
      floorAreaRatio: 0,
      topStories: 0,
      meanStories: 0,
      roofLevels: 0,
      wallPerArea: 0,
      stepPerArea: 0,
      cornersPerArea: 0,
      enclosedCourt: lotCells ? enclosedCells(g) / lotCells : 0,
      upperShare: 0,
      crownShare: 0,
      builtNearStreet: share(near[0].built, near[0].ground),
      builtMiddle: share(near[1].built, near[1].ground),
      builtDeep: share(near[2].built, near[2].ground),
      builtRear: 0,
      ...logs
    };
  let upper = 0;
  let crown = 0;
  let roofLevels = 0;
  for (const [stories, cells] of levels) {
    if (stories > top / 2) upper += cells;
    if (stories >= top - 1) crown += cells;
    if (cells > LEVEL_SHARE * builtCells) roofLevels++;
  }
  const builtM2 = builtCells * cellArea;
  const wallM = boundaryLengthM(g, (a, b) => a > 0 !== b > 0);
  const stepM = boundaryLengthM(g, (a, b) => a > 0 && b > 0 && a !== b);
  return {
    coverage: builtCells / lotCells,
    floorAreaRatio: storiesSum / lotCells,
    topStories: top,
    meanStories: storiesSum / builtCells,
    roofLevels,
    wallPerArea: wallM / (4 * Math.sqrt(builtM2)),
    stepPerArea: stepM / Math.sqrt(builtM2),
    cornersPerArea:
      cornerCount(g) / Math.sqrt((lotCells * cellArea) / (TRIAL_CELL_M * TRIAL_CELL_M)),
    enclosedCourt: enclosedCells(g) / lotCells,
    upperShare: upper / builtCells,
    crownShare: crown / builtCells,
    builtNearStreet: share(near[0].built, near[0].ground),
    builtMiddle: share(near[1].built, near[1].ground),
    builtDeep: share(near[2].built, near[2].ground),
    builtRear: rearGround ? rearBuilt / rearGround : 0,
    ...logs
  };
}
