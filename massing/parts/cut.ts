import type { Pt } from '../geom/frame';
import type { HeightGrid } from '../geom/grid';
import type { Lot } from '../population/types';
import type { Change, Part, PartCut, PartKind } from './types';

export type { Part, PartCut, PartKind } from './types';

/**
 * The cut's rules, set by looking at group 0's library (groups 1 to 4) only and frozen; every
 * value is written in docs/dev/massing-judge.md ("Parts").
 */
export const PART_RULES = {
  /** A base is 1 to this many stories. */
  baseMaxStories: 2,
  /** Its plate holds at least this share of the built cells. */
  baseCover: 0.5,
  /** Taller parts stand on under this share of its plate. */
  baseCarry: 0.5,
  /** And rise at least this many stories above it. */
  baseRise: 2,
  /** A tower's plate: both sides this long or more. */
  towerMinSideM: 12,
  /** Its long side under this many times its short side. */
  towerMaxAspect: 2.5,
  /** Its plate fills at least this share of its bounding box (a cross plan fills about 0.45). */
  towerFill: 0.4,
  /** Its plate is no larger than this. */
  towerMaxPlateM2: 1600,
  /** It rises this many stories or more above the median of what is built round it. */
  towerRise: 4,
  /** With nothing built round it (open ground), it rises this many stories or more. */
  towerAloneStories: 8,
  /** It holds under this share of the built cells... */
  towerMaxShare: 0.5,
  /** ...unless it has towerAloneStories and the building covers under this share of its lot. */
  towerAloneCover: 0.5,
  /** A stepped top's plate is under this share of the plate below. */
  stepShare: 0.8,
  /** And set back from that plate's street face by this much, or inside it on every side. */
  stepBackM: 1.5,
  /** A bar ends where the built share falls under this share of its peak. */
  barDrop: 0.5,
  /** No bar is deeper than this. */
  barMaxDepthM: 30,
  /** A piece behind a street bar this shallow or less is the bar's ragged back edge. */
  barRaggedM: 3,
  /** Street sides whose directions agree this closely (a cosine) are one street side. */
  sameSide: 0.95,
  /** A street bar starts within this of its street side. */
  barMaxSetbackM: 8,
  /** A rear bar starts within this of the rear: the back of the building, past its rear yard. */
  rearMaxSetbackM: 8,
  /** A rear bar shorter than deep still is one across this share of the lot where it stands. */
  rearAcross: 0.6,
  /** A side wing is a strip at most this wide, running back no shorter than it is wide. */
  wingMaxWidthM: 15,
  /** A piece of a bar, wing or the rest under this (DETAIL's roof part) joins its neighbour. */
  minPartM2: 20,
  /** Like parts (same kind and stories) whose plates differ by under this share are a run. */
  likeShare: 0.15,
  /** Open ground walled on this many sides or more is a court. */
  courtSides: 3
} as const;

/**
 * How a part may change when it is not one of a run. Set on group 0's library: a kind whose
 * size along its run (a street bar's frontage, a wing's length back, a rear bar's length, else
 * the long side) spreads from p5 to p95 over twice as much as its size across is stretched;
 * only street bars do (9.2 times against 3.9). The rest are kept.
 */
export const CHANGE_BY_KIND: Record<PartKind, Change> = {
  'street-bar': 'stretched',
  'side-wing': 'kept',
  'rear-bar': 'kept',
  base: 'kept',
  tower: 'kept',
  'stepped-top': 'kept',
  court: 'kept',
  'rear-yard': 'kept',
  other: 'kept'
};

const OPEN_KINDS: readonly PartKind[] = ['court', 'rear-yard'];

/** A part with floor: everything but courts and rear yards. */
export const isBuilt = (p: Part): boolean => !OPEN_KINDS.includes(p.kind);

const BUILT_KINDS: readonly PartKind[] = [
  'base',
  'tower',
  'stepped-top',
  'street-bar',
  'side-wing',
  'rear-bar',
  'other'
];

interface Draft {
  kind: PartKind;
  cells: number[];
}

function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** 4-connected components of the cells `inSet` marks, in index order. */
function components(g: HeightGrid, inSet: (k: number) => boolean, cells?: number[]): number[][] {
  const seen = new Uint8Array(g.nx * g.ny);
  const out: number[][] = [];
  const starts = cells ?? Array.from({ length: g.nx * g.ny }, (_, k) => k);
  for (const start of starts) {
    if (seen[start] || !inSet(start)) continue;
    const found: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      found.push(k);
      const i = k % g.nx;
      const j = (k - i) / g.nx;
      if (i > 0) visit(k - 1);
      if (i < g.nx - 1) visit(k + 1);
      if (j > 0) visit(k - g.nx);
      if (j < g.ny - 1) visit(k + g.nx);
    }
    found.sort((a, b) => a - b);
    out.push(found);
    function visit(r: number): void {
      if (!seen[r] && inSet(r)) {
        seen[r] = 1;
        stack.push(r);
      }
    }
  }
  return out;
}

/** Each cell's 4 neighbours inside the grid. */
function neighbours(g: HeightGrid, k: number): number[] {
  const i = k % g.nx;
  const j = (k - i) / g.nx;
  const out: number[] = [];
  if (i > 0) out.push(k - 1);
  if (i < g.nx - 1) out.push(k + 1);
  if (j > 0) out.push(k - g.nx);
  if (j < g.ny - 1) out.push(k + g.nx);
  return out;
}

const onEdge = (g: HeightGrid, k: number): boolean => {
  const i = k % g.nx;
  const j = (k - i) / g.nx;
  return i === 0 || j === 0 || i === g.nx - 1 || j === g.ny - 1;
};

/** Bounding box of cells in metres along x and y. */
function extents(g: HeightGrid, cells: readonly number[]): { widthM: number; depthM: number } {
  let minI = Infinity;
  let maxI = -Infinity;
  let minJ = Infinity;
  let maxJ = -Infinity;
  for (const k of cells) {
    const i = k % g.nx;
    const j = (k - i) / g.nx;
    minI = Math.min(minI, i);
    maxI = Math.max(maxI, i);
    minJ = Math.min(minJ, j);
    maxJ = Math.max(maxJ, j);
  }
  return { widthM: (maxI - minI + 1) * g.cellM, depthM: (maxJ - minJ + 1) * g.cellM };
}

/** Extent of a per-cell distance over cells, cell edge to cell edge. */
function spanOf(values: ArrayLike<number>, cells: readonly number[], cellM: number): number {
  let low = Infinity;
  let high = -Infinity;
  for (const k of cells) {
    low = Math.min(low, values[k]);
    high = Math.max(high, values[k]);
  }
  return high - low + cellM;
}

/** Twice the most steps from a cell of the set to the nearest cell outside it: its width. */
function inscribedWidthM(g: HeightGrid, cells: readonly number[]): number {
  const inSet = new Uint8Array(g.nx * g.ny);
  for (const k of cells) inSet[k] = 1;
  const steps = new Int32Array(g.nx * g.ny);
  const queue: number[] = [];
  for (const k of cells)
    if (onEdge(g, k) || neighbours(g, k).some((r) => !inSet[r])) {
      steps[k] = 1;
      queue.push(k);
    }
  let most = 0;
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head];
    most = Math.max(most, steps[k]);
    for (const r of neighbours(g, k))
      if (inSet[r] && !steps[r]) {
        steps[r] = steps[k] + 1;
        queue.push(r);
      }
  }
  return 2 * most * g.cellM;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Cuts a building's raster into parts by what they do, in floor voxels (a cell's stories), so the
 * built parts partition `gridFloorAreaM2` exactly. In order: the base, towers, stepped tops, then
 * street bars, rear bars and side wings by distance and width; what is left is `other`. Open
 * ground is a court when walled on three sides or more, a rear yard along the rear, else plain
 * ground (no part). `homes` only fills `homesHeld`, by share of floor area. See PART_RULES.
 */
export function cutParts(g: HeightGrid, lot: Lot, homes = 0): PartCut {
  const cells = g.nx * g.ny;
  const cellArea = g.cellM * g.cellM;
  let maxStories = 1;
  let builtCount = 0;
  let lotCount = 0;
  for (let k = 0; k < cells; k++) if (g.inLot[k]) lotCount++;
  for (let k = 0; k < cells; k++)
    if (g.inLot[k] && g.stories[k]) {
      builtCount++;
      maxStories = Math.max(maxStories, g.stories[k]);
    }
  const built = (k: number): boolean => g.inLot[k] === 1 && g.stories[k] > 0;

  // distance to the front: the nearest street side, or y when the lot has none
  const streetEdges: [Pt, Pt][] = [];
  lot.outer.forEach((a, i) => {
    const b = lot.outer[(i + 1) % lot.outer.length];
    if (lot.streetSides[i] && Math.hypot(b[0] - a[0], b[1] - a[1]) > 0) streetEdges.push([a, b]);
  });
  // street sides in one direction (within cos 0.95, as street.ts) are one side
  const sideOf: number[] = [];
  const sides: [Pt, Pt][] = [];
  const unit = ([a, b]: [Pt, Pt]): Pt => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  };
  for (const edge of streetEdges) {
    const [ux, uy] = unit(edge);
    const same = sides.findIndex((side) => {
      const [vx, vy] = unit(side);
      return ux * vx + uy * vy >= PART_RULES.sameSide;
    });
    sideOf.push(same >= 0 ? same : sides.push(edge) - 1);
  }
  const frontDist = new Float32Array(cells);
  const streetSide = new Int32Array(cells);
  for (let k = 0; k < cells; k++) {
    if (!g.inLot[k]) continue;
    const i = k % g.nx;
    const j = (k - i) / g.nx;
    if (!streetEdges.length) {
      frontDist[k] = (j + 0.5) * g.cellM;
      continue;
    }
    const p: Pt = [(i + 0.5) * g.cellM, (j + 0.5) * g.cellM];
    let best = Infinity;
    streetEdges.forEach(([a, b], side) => {
      const d = segmentDistance(p, a, b);
      if (d < best - 1e-9) {
        best = d;
        streetSide[k] = sideOf[side];
      }
    });
    frontDist[k] = g.toStreet[k];
  }

  const voxelPart = new Int16Array(cells * maxStories).fill(-1);
  const drafts: Draft[] = [];
  const assign = (part: number, k: number, from: number, to: number): void => {
    for (let s = from; s < to; s++) voxelPart[k * maxStories + s] = part;
  };

  // (1) the base
  let baseTop = 0;
  for (let h = 1; h <= PART_RULES.baseMaxStories && builtCount; h++) {
    let plate = 0;
    let taller = 0;
    for (let k = 0; k < cells; k++) {
      if (!built(k)) continue;
      if (g.stories[k] >= h) plate++;
      if (g.stories[k] > h) taller++;
    }
    if (
      plate >= PART_RULES.baseCover * builtCount &&
      taller > 0 &&
      taller < PART_RULES.baseCarry * plate &&
      maxStories >= h + PART_RULES.baseRise
    ) {
      baseTop = h;
      break;
    }
  }
  if (baseTop) {
    const part = drafts.push({ kind: 'base', cells: [] }) - 1;
    for (let k = 0; k < cells; k++)
      if (built(k)) {
        drafts[part].cells.push(k);
        assign(part, k, 0, Math.min(baseTop, g.stories[k]));
      }
  }
  const body = (k: number): boolean => built(k) && g.stories[k] > baseTop;

  // (2) towers: the lowest threshold at which a compact plate rises well above what is round it
  const towerOf = new Int32Array(cells).fill(-1);
  const towers: number[][] = [];
  const levels = [...new Set(Array.from(g.stories).filter((s) => s > baseTop))].sort(
    (a, b) => a - b
  );
  for (const level of levels) {
    const found = components(g, (k) => body(k) && towerOf[k] < 0 && g.stories[k] >= level);
    for (const plate of found) {
      const { widthM, depthM } = extents(g, plate);
      const shortM = Math.min(widthM, depthM);
      const longM = Math.max(widthM, depthM);
      if (shortM < PART_RULES.towerMinSideM || longM >= PART_RULES.towerMaxAspect * shortM)
        continue;
      if (plate.length * cellArea < PART_RULES.towerFill * widthM * depthM) continue;
      if (plate.length * cellArea > PART_RULES.towerMaxPlateM2) continue;
      const inPlate = new Set(plate);
      const round: number[] = [];
      let lowest = Infinity;
      for (const k of plate) {
        lowest = Math.min(lowest, g.stories[k]);
        for (const r of neighbours(g, k)) if (!inPlate.has(r) && built(r)) round.push(g.stories[r]);
      }
      const support = round.length ? median(round) : 0;
      const standsOn = Math.max(support, baseTop);
      if (lowest - standsOn < PART_RULES.towerRise) continue;
      if (!standsOn && lowest < PART_RULES.towerAloneStories) continue;
      const share = plate.length / builtCount;
      const alone =
        lowest >= PART_RULES.towerAloneStories &&
        builtCount < PART_RULES.towerAloneCover * lotCount;
      if (share >= PART_RULES.towerMaxShare && !alone) continue;
      for (const k of plate) towerOf[k] = towers.length;
      towers.push(plate);
    }
  }

  // (3) stepped tops, in each tower and each connected mass of the rest
  const lowerTop = new Int32Array(cells);
  for (let k = 0; k < cells; k++) lowerTop[k] = g.stories[k];
  const steps: { cells: number[]; from: number }[] = [];
  const inside = (upper: number[], lower: Set<number>): boolean => {
    let frontUpper = Infinity;
    let frontLower = Infinity;
    for (const k of upper) frontUpper = Math.min(frontUpper, frontDist[k]);
    for (const k of lower) frontLower = Math.min(frontLower, frontDist[k]);
    if (frontUpper - frontLower >= PART_RULES.stepBackM) return true;
    return upper.every((k) => !onEdge(g, k) && neighbours(g, k).every((r) => lower.has(r)));
  };
  const findSteps = (mass: number[], from: number): void => {
    for (let s = from; s < maxStories; s++) {
      const plate = mass.filter((k) => g.stories[k] > s);
      const upper = plate.filter((k) => g.stories[k] > s + 1);
      if (!upper.length) return;
      if (upper.length < PART_RULES.stepShare * plate.length && inside(upper, new Set(plate))) {
        steps.push({ cells: upper, from: s + 1 });
        for (const k of upper) lowerTop[k] = Math.min(lowerTop[k], s + 1);
        findSteps(upper, s + 1);
        return;
      }
    }
  };
  for (const tower of towers) findSteps(tower, baseTop);
  const rest = (k: number): boolean => body(k) && towerOf[k] < 0;
  for (const mass of components(g, rest)) findSteps(mass, baseTop);

  for (const tower of towers) {
    const part = drafts.push({ kind: 'tower', cells: tower }) - 1;
    for (const k of tower) assign(part, k, baseTop, lowerTop[k]);
  }
  for (const step of steps) {
    const part = drafts.push({ kind: 'stepped-top', cells: step.cells }) - 1;
    for (const k of step.cells) assign(part, k, step.from, g.stories[k]);
  }

  // (4) bars and wings, by plan position over the rest's lower voxels
  const kindOf = new Array<PartKind | null>(cells).fill(null);
  const barCells: number[] = [];
  for (let k = 0; k < cells; k++) if (rest(k)) barCells.push(k);

  const reach = (values: ArrayLike<number>, region: readonly number[], setbackM: number) => {
    const bins = Math.ceil((setbackM + PART_RULES.barMaxDepthM) / g.cellM) + 1;
    const ground = new Float64Array(bins);
    const hit = new Float64Array(bins);
    const inRegion = new Uint8Array(cells);
    for (const k of region) inRegion[k] = 1;
    let farthest = 0;
    for (let k = 0; k < cells; k++) {
      if (!g.inLot[k]) continue;
      const bin = Math.floor(values[k] / g.cellM);
      farthest = Math.max(farthest, bin);
      if (bin >= bins) continue;
      ground[bin]++;
      if (inRegion[k]) hit[bin]++;
    }
    const share = Array.from(ground, (n, b) => (n ? hit[b] / n : 0));
    const peak = Math.max(0, ...share);
    if (!peak) return null;
    const start = share.findIndex((v) => v >= PART_RULES.barDrop * peak);
    if (start * g.cellM > setbackM) return null;
    let end = start;
    while (end < bins && end <= farthest && share[end] >= PART_RULES.barDrop * peak) end++;
    const depthM = Math.min((end - start) * g.cellM, PART_RULES.barMaxDepthM);
    return { startM: start * g.cellM, depthM };
  };

  const street = reach(frontDist, barCells, PART_RULES.barMaxSetbackM);
  if (street)
    for (const k of barCells)
      if (frontDist[k] < street.startM + street.depthM) kindOf[k] = 'street-bar';
  if (street) {
    // a ragged back edge: a shallow piece behind a street bar is the bar's own back
    const behind = barCells.filter((k) => kindOf[k] === null);
    const isBehind = new Uint8Array(cells);
    for (const k of behind) isBehind[k] = 1;
    for (const piece of components(g, (k) => isBehind[k] === 1, behind)) {
      const farthest = Math.max(...piece.map((k) => frontDist[k])) + g.cellM / 2;
      if (
        spanOf(frontDist, piece, g.cellM) <= PART_RULES.barRaggedM &&
        farthest <= street.startM + PART_RULES.barMaxDepthM &&
        piece.some((k) => neighbours(g, k).some((r) => kindOf[r] === 'street-bar'))
      )
        for (const k of piece) kindOf[k] = 'street-bar';
    }
  }
  const rear = reach(g.toRear, barCells, PART_RULES.rearMaxSetbackM);
  if (rear) {
    const candidates = barCells.filter(
      (k) => kindOf[k] === null && g.toRear[k] < rear.startM + rear.depthM
    );
    const isCandidate = new Uint8Array(cells);
    for (const k of candidates) isCandidate[k] = 1;
    // lot cells over the bar's span of distance from the rear
    const spanGround = (bar: number[]): number => {
      let low = Infinity;
      let high = -Infinity;
      for (const k of bar) {
        low = Math.min(low, g.toRear[k]);
        high = Math.max(high, g.toRear[k]);
      }
      let n = 0;
      for (let k = 0; k < cells; k++)
        if (g.inLot[k] && g.toRear[k] >= low && g.toRear[k] <= high) n++;
      return n;
    };
    for (const bar of components(g, (k) => isCandidate[k] === 1, candidates)) {
      if (bar.some((k) => frontDist[k] < g.cellM)) continue;
      const depthM = spanOf(g.toRear, bar, g.cellM);
      // a length along the back: longer than deep, or across most of the lot where it stands
      const alongM = (bar.length * cellArea) / depthM;
      const lotAlongM = (spanGround(bar) * cellArea) / depthM;
      if (alongM < depthM && alongM < PART_RULES.rearAcross * lotAlongM) continue;
      if (!isBack(bar)) continue;
      for (const k of bar) kindOf[k] = 'rear-bar';
    }
  }
  const isBar = (k: number): boolean => kindOf[k] === 'street-bar' || kindOf[k] === 'rear-bar';
  const left = barCells.filter((k) => kindOf[k] === null);
  const isLeft = new Uint8Array(cells);
  for (const k of left) isLeft[k] = 1;
  for (const piece of components(g, (k) => isLeft[k] === 1, left)) {
    const lengthM = spanOf(frontDist, piece, g.cellM);
    const widthM = (piece.length * cellArea) / lengthM;
    const touchesBar = piece.some((k) => neighbours(g, k).some(isBar));
    const wing = touchesBar && widthM <= PART_RULES.wingMaxWidthM && widthM <= lengthM;
    if (wing) for (const k of piece) kindOf[k] = 'side-wing';
    else splitPiece(piece);
  }

  /** The next cell along the axis, on the side farther from the street; -1 off the grid. */
  function awayFromStreet(
    k: number,
    step: number,
    sameLine: (k: number, r: number) => boolean
  ): number {
    let best = -1;
    for (const r of [k + step, k - step])
      if (sameLine(k, r) && (best < 0 || frontDist[r] > frontDist[best])) best = r;
    if (best >= 0 && frontDist[best] <= frontDist[k] && g.inLot[best]) return -1;
    return best;
  }

  /** Cells run back along y when most of them face a street side lying along x. */
  function runsBackAlongY(piece: readonly number[]): boolean {
    let facingX = 0;
    for (const k of piece) {
      const edge = sides[streetSide[k]];
      if (!edge || Math.abs(edge[1][0] - edge[0][0]) >= Math.abs(edge[1][1] - edge[0][1]))
        facingX++;
    }
    return facingX * 2 >= piece.length;
  }

  /** The building's back: from most of the strip's back edge, nothing built further back. */
  function isBack(strip: readonly number[]): boolean {
    const backIsY = runsBackAlongY(strip);
    const step = backIsY ? g.nx : 1;
    const sameLine = (k: number, r: number): boolean =>
      backIsY ? r >= 0 && r < cells : r >= 0 && Math.floor(r / g.nx) === Math.floor(k / g.nx);
    const inStrip = new Set(strip);
    let edges = 0;
    let clear = 0;
    for (const k of strip) {
      const away = awayFromStreet(k, step, sameLine);
      if (away >= 0 && inStrip.has(away)) continue;
      edges++;
      let r = away;
      let blocked = false;
      while (r >= 0 && g.inLot[r]) {
        if (built(r)) {
          blocked = true;
          break;
        }
        r = awayFromStreet(r, step, sameLine);
      }
      if (!blocked) clear++;
    }
    return edges > 0 && clear * 2 >= edges;
  }

  /**
   * A piece that is no wing whole is taken apart by its runs of cells: a strip at most a wing
   * wide across and longer back is a wing where it joins a bar; one at most that deep and longer
   * across, with open ground behind most of its back edge, is the building's rear bar; the rest
   * is `other`.
   */
  function splitPiece(piece: number[]): void {
    const inPiece = new Uint8Array(cells);
    for (const k of piece) inPiece[k] = 1;
    const runX = new Int32Array(cells);
    const runY = new Int32Array(cells);
    for (let j = 0; j < g.ny; j++)
      for (let i = 0; i < g.nx;) {
        if (!inPiece[j * g.nx + i]) {
          i++;
          continue;
        }
        let end = i;
        while (end < g.nx && inPiece[j * g.nx + end]) end++;
        for (let x = i; x < end; x++) runX[j * g.nx + x] = end - i;
        i = end;
      }
    for (let i = 0; i < g.nx; i++)
      for (let j = 0; j < g.ny;) {
        if (!inPiece[j * g.nx + i]) {
          j++;
          continue;
        }
        let end = j;
        while (end < g.ny && inPiece[end * g.nx + i]) end++;
        for (let y = j; y < end; y++) runY[y * g.nx + i] = end - j;
        j = end;
      }
    const backIsY = runsBackAlongY(piece);
    const wingCells = PART_RULES.wingMaxWidthM / g.cellM;
    const role = new Uint8Array(cells); // 1 cross strip, 2 strip running back
    for (const k of piece) {
      const back = backIsY ? runY[k] : runX[k];
      const across = backIsY ? runX[k] : runY[k];
      if (back <= wingCells && across > back) role[k] = 1;
      else if (across <= wingCells && back >= across) role[k] = 2;
    }
    for (const strip of components(g, (k) => role[k] === 1, piece)) {
      const back = isBack(strip);
      for (const k of strip) kindOf[k] = back ? 'rear-bar' : null;
    }
    for (const strip of components(g, (k) => role[k] === 2, piece)) {
      const joinsBar = strip.some((k) => neighbours(g, k).some(isBar));
      for (const k of strip) kindOf[k] = joinsBar ? 'side-wing' : 'other';
    }
    for (const k of piece) if (kindOf[k] === null) kindOf[k] = 'other';
  }

  // one part per kind, connected piece and (for street bars) street side; a piece under
  // minPartM2 joins the touching piece it shares most cell sides with
  const sideKey = (k: number): number => (kindOf[k] === 'street-bar' ? streetSide[k] : -1);
  const label = new Int32Array(cells).fill(-1);
  const pieces: number[][] = [];
  for (const k of barCells) {
    if (label[k] >= 0) continue;
    const own = components(
      g,
      (r) => rest(r) && kindOf[r] === kindOf[k] && sideKey(r) === sideKey(k),
      [k]
    )[0];
    for (const r of own) label[r] = pieces.length;
    pieces.push(own);
  }
  const smallest = pieces
    .map((piece, id) => ({ id, size: piece.length }))
    .filter((p) => p.size * cellArea < PART_RULES.minPartM2)
    .sort((x, y) => x.size - y.size || x.id - y.id);
  for (const { id } of smallest) {
    const contacts = new Map<number, number>();
    for (const k of pieces[id])
      for (const r of neighbours(g, k))
        if (label[r] >= 0 && label[r] !== id)
          contacts.set(label[r], (contacts.get(label[r]) ?? 0) + 1);
    if (!contacts.size) continue;
    const into = [...contacts].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
    const to = pieces[into][0];
    for (const k of pieces[id]) {
      label[k] = into;
      kindOf[k] = kindOf[to];
      streetSide[k] = streetSide[to];
    }
    pieces[into] = [...pieces[into], ...pieces[id]].sort((x, y) => x - y);
    pieces[id] = [];
  }
  for (const kind of ['street-bar', 'side-wing', 'rear-bar', 'other'] as const)
    for (const own of pieces) {
      if (!own.length || kindOf[own[0]] !== kind) continue;
      const part = drafts.push({ kind, cells: own }) - 1;
      for (const k of own) assign(part, k, baseTop, lowerTop[k]);
    }

  // open ground: courts and rear yards
  const open = (k: number): boolean => g.inLot[k] === 1 && g.stories[k] === 0;
  const walled = [0, 1, 2, 3].map(() => new Uint8Array(cells));
  const scan = (dir: number, di: number, dj: number): void => {
    const iStart = di > 0 ? 0 : g.nx - 1;
    const jStart = dj > 0 ? 0 : g.ny - 1;
    if (di !== 0)
      for (let j = 0; j < g.ny; j++) {
        let wall = false;
        for (let i = iStart; i >= 0 && i < g.nx; i += di) {
          const k = j * g.nx + i;
          if (!g.inLot[k]) wall = false;
          else if (built(k)) wall = true;
          else walled[dir][k] = wall ? 1 : 0;
        }
      }
    else
      for (let i = 0; i < g.nx; i++) {
        let wall = false;
        for (let j = jStart; j >= 0 && j < g.ny; j += dj) {
          const k = j * g.nx + i;
          if (!g.inLot[k]) wall = false;
          else if (built(k)) wall = true;
          else walled[dir][k] = wall ? 1 : 0;
        }
      }
  };
  scan(0, 1, 0);
  scan(1, -1, 0);
  scan(2, 0, 1);
  scan(3, 0, -1);
  const courtOf = new Uint8Array(cells);
  const yardCells: number[][] = [];
  for (const piece of components(g, open)) {
    const sides = walled.filter((w) => piece.filter((k) => w[k]).length * 2 >= piece.length).length;
    if (builtCount && sides >= PART_RULES.courtSides) {
      for (const k of piece) courtOf[k] = 1;
      drafts.push({ kind: 'court', cells: piece });
      continue;
    }
    if (!piece.some((k) => g.toRear[k] <= g.cellM)) continue;
    const yard = piece.filter((k) => g.toRear[k] <= frontDist[k]);
    if (yard.length) yardCells.push(yard);
  }
  const yardOf = new Uint8Array(cells);
  for (const yard of yardCells) {
    for (const k of yard) yardOf[k] = 1;
    drafts.push({ kind: 'rear-yard', cells: yard });
  }

  return finish(g, drafts, voxelPart, maxStories, frontDist, courtOf, homes);
}

function finish(
  g: HeightGrid,
  drafts: Draft[],
  voxelPart: Int16Array,
  maxStories: number,
  frontDist: Float32Array,
  courtOf: Uint8Array,
  homes: number
): PartCut {
  const cells = g.nx * g.ny;
  const cellArea = g.cellM * g.cellM;
  const voxels = new Array<number>(drafts.length).fill(0);
  const from = new Array<number>(drafts.length).fill(Infinity);
  const to = new Array<number>(drafts.length).fill(0);
  const joins = drafts.map(() => new Set<number>());
  const link = (a: number, b: number): void => {
    if (a < 0 || b < 0 || a === b) return;
    joins[a].add(b);
    joins[b].add(a);
  };
  const partAt = (k: number, s: number): number =>
    s < g.stories[k] && g.inLot[k] ? voxelPart[k * maxStories + s] : -1;
  for (let k = 0; k < cells; k++) {
    const stories = g.inLot[k] ? g.stories[k] : 0;
    const i = k % g.nx;
    for (let s = 0; s < stories; s++) {
      const part = voxelPart[k * maxStories + s];
      voxels[part]++;
      from[part] = Math.min(from[part], s + 1);
      to[part] = Math.max(to[part], s + 1);
      if (s + 1 < stories) link(part, voxelPart[k * maxStories + s + 1]);
      if (i < g.nx - 1) link(part, partAt(k + 1, s));
      if (k + g.nx < cells) link(part, partAt(k + g.nx, s));
    }
  }
  // open ground joins the parts whose first story stands beside it
  const openPart = new Int32Array(cells).fill(-1);
  drafts.forEach((d, p) => {
    if (OPEN_KINDS.includes(d.kind)) for (const k of d.cells) openPart[k] = p;
  });
  for (let k = 0; k < cells; k++)
    if (openPart[k] >= 0) for (const r of neighbours(g, k)) link(openPart[k], partAt(r, 0));

  const totalFloor = voxels.reduce((s, v) => s + v, 0) * cellArea;
  const parts: Part[] = drafts.map((d, p) => {
    const plateM2 = d.cells.length * cellArea;
    const floorAreaM2 = voxels[p] * cellArea;
    const box = extents(g, d.cells);
    let widthM = box.widthM;
    let depthM = box.depthM;
    if (d.kind === 'street-bar') {
      depthM = Math.max(...d.cells.map((k) => frontDist[k])) + g.cellM / 2;
      widthM = plateM2 / depthM;
    } else if (d.kind === 'side-wing') {
      depthM = spanOf(frontDist, d.cells, g.cellM);
      widthM = plateM2 / depthM;
    } else if (d.kind === 'rear-bar') {
      depthM = spanOf(g.toRear, d.cells, g.cellM);
      widthM = plateM2 / depthM;
    } else if (d.kind === 'court') {
      widthM = inscribedWidthM(g, d.cells);
    } else if (d.kind === 'rear-yard') {
      depthM = spanOf(g.toRear, d.cells, g.cellM);
    }
    const frontageM = isBuiltKind(d.kind)
      ? d.cells.filter((k) => frontDist[k] < g.cellM).length * g.cellM
      : 0;
    const lit: Part['litSides'] = [];
    if (d.kind === 'tower' || d.kind === 'stepped-top') lit.push('all');
    else if (isBuiltKind(d.kind)) {
      const beside = (test: (r: number) => boolean): boolean =>
        d.cells.some((k) => neighbours(g, k).some(test));
      if (frontageM > 0) lit.push('street');
      if (beside((r) => g.inLot[r] === 1 && g.stories[r] === 0 && !courtOf[r])) lit.push('yard');
      if (beside((r) => courtOf[r] === 1)) lit.push('court');
      if (d.cells.some((k) => g.toRear[k] <= g.cellM)) lit.push('rear');
    }
    const open = !isBuiltKind(d.kind);
    return {
      kind: d.kind,
      cells: Uint32Array.from(d.cells),
      fromStory: open ? 0 : from[p],
      toStory: open ? 0 : to[p],
      floorAreaM2,
      widthM,
      depthM,
      plateM2,
      frontageM,
      litSides: lit,
      joins: [...joins[p]].sort((a, b) => a - b),
      homesHeld: totalFloor ? (homes * floorAreaM2) / totalFloor : 0,
      change: CHANGE_BY_KIND[d.kind]
    };
  });

  // a run: two or more parts of one kind on the same stories with plates within likeShare
  const groups = new Map<string, Part[]>();
  for (const p of parts)
    groups.set(`${p.kind}:${p.fromStory}:${p.toStory}`, [
      ...(groups.get(`${p.kind}:${p.fromStory}:${p.toStory}`) ?? []),
      p
    ]);
  for (const group of groups.values())
    for (const p of group)
      if (
        group.some(
          (q) =>
            q !== p &&
            Math.abs(q.plateM2 - p.plateM2) <= PART_RULES.likeShare * Math.max(q.plateM2, p.plateM2)
        )
      )
        p.change = 'repeated';

  const otherFloor = parts.filter((p) => p.kind === 'other').reduce((s, p) => s + p.floorAreaM2, 0);
  return { parts, voxelPart, otherShare: totalFloor ? otherFloor / totalFloor : 0 };
}

const isBuiltKind = (kind: PartKind): boolean => BUILT_KINDS.includes(kind);
