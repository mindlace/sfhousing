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

/** Every lot measure from one raster; `corners` is the outline's (outline.ts). A lot with no building gives 0 for the shape measures. */
export function measureLot(
  g: HeightGrid,
  corners: number,
  lotAreaM2: number,
  homes: number
): LotMeasures {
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
    cornersPerArea: corners / Math.sqrt((lotCells * cellArea) / (TRIAL_CELL_M * TRIAL_CELL_M)),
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
