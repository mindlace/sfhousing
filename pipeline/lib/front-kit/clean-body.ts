// A simple body for a house with a front: its footprint in one to three flat runs from the street
// back, as high as the LiDAR has the roof there. It stands in for today's shape where that is a
// ragged fit of the LiDAR's points and this is about as near to them (contest.ts).
import { solidEdgeUse, pieceSolid, type SolidMesh } from '../../../src/lib/solids/piece.js';
import {
  polygons,
  region,
  ringArea,
  ringOps,
  union,
  type Pt,
  type Ring
} from '../../../src/lib/solids/rings.js';
import { METRE_UNITS, unionMesh } from '../../../src/lib/solids/union-mesh.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { StreetSide } from '../fronts/sides.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { overlap, sideFrame } from './pavement.js';
import { lookOf, type KitSolid } from './solid.js';

const SIZES = FRONT_KIT.cleanBody;
/** Two heights apart by a rounding are one. */
export const ROUNDING_M = 1e-9;

/** What a clean body is made from. */
export interface CleanBodyInput {
  /** The building's rings, EPSG:7131, read even-odd. */
  footprint: Ring[];
  /** Its main side: the runs go back from it. */
  side: StreetSide;
  /** The LiDAR's roof over the base at a place of the side's (u, v); null where it has none. */
  roofM(u: number, v: number): number | null;
}

/** An upright block of the body in the side's (u, v), from the base up. */
export interface CleanRun {
  rings: Ring[];
  topM: number;
  /** All the ground from side to side that it stands across. */
  band: Ring;
}

const minus = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Pt, b: Pt): number => a[0] * b[1] - a[1] * b[0];
const dot = (a: Pt, b: Pt): number => a[0] * b[0] + a[1] * b[1];
const length = (a: Pt): number => Math.hypot(...a);

/**
 * The ring without the corners that hardly leave the line between their neighbours. The solid is on
 * the ring's left: dropping a corner that points in would add ground, so that one must be nearer.
 */
function straightened(ring: Ring): Ring {
  const out = [...ring];
  /** How far corner i is off that line, over what it may be. */
  const offAt = (i: number): number => {
    const [a, b, c] = [out.at(i - 1)!, out[i], out[(i + 1) % out.length]];
    const chord = minus(c, a);
    const chordM = length(chord);
    if (chordM < 1e-6) return 0;
    const along = dot(minus(b, a), chord) / chordM;
    if (along < 0 || along > chordM) return Infinity;
    const outM = cross(minus(b, a), chord) / chordM;
    return outM > 0 ? outM / SIZES.straightM : -outM / SIZES.straightOutM;
  };
  while (out.length > 3) {
    let least = 0;
    for (let i = 1; i < out.length; i++) if (offAt(i) < offAt(least)) least = i;
    if (offAt(least) > 1) break;
    out.splice(least, 1);
  }
  return out;
}

/** Two walls are parallel when they turn by less than about 10 degrees. */
const PARALLEL_COS = 0.985;

/**
 * The ring with one jog taken out, the one that starts at corner i, by moving the outer of the two
 * walls beside it in to the line of the inner one; null where that cannot be done. The solid is on
 * the ring's left. A notch stays: to take it out would shave both walls beside it.
 */
function withoutJog(ring: Ring, i: number): Ring | null {
  const n = ring.length;
  if (n < 6) return null;
  const at = (k: number): Pt => ring[(((i + k) % n) + n) % n];
  const jog = minus(at(1), at(0));
  if (length(jog) >= SIZES.jogM) return null;
  const [before, after] = [minus(at(0), at(-1)), minus(at(2), at(1))];
  if (dot(before, after) < PARALLEL_COS * length(before) * length(after)) return null;
  const isFirstOuter = cross(before, jog) > 0;
  const [inner, outer] = isFirstOuter ? [after, before] : [before, after];
  // the other end of the inner wall: stepped out of there too, it is the bottom of a notch
  const [step, beyond] = isFirstOuter
    ? [minus(at(3), at(2)), minus(at(4), at(3))]
    : [minus(at(-2), at(-1)), minus(at(-3), at(-2))];
  const isSteppedOut = cross(inner, step) < 0 && length(step) < SIZES.jogM;
  if (isSteppedOut && length(inner) < length(outer) + length(beyond)) return null;
  // the outer wall's far corner goes along the wall beside it to the inner wall's line
  const [far, past] = isFirstOuter ? [at(-1), at(-2)] : [at(2), at(3)];
  const cheek = minus(past, far);
  const turn = cross(cheek, inner);
  if (Math.abs(turn) < 0.3 * length(cheek) * length(inner)) return null;
  const share = cross(minus(at(isFirstOuter ? 1 : 0), far), inner) / turn;
  if (share < -1e-6 || share > 1 + 1e-6) return null;
  const moved: Pt = [far[0] + share * cheek[0], far[1] + share * cheek[1]];
  if (length(minus(moved, far)) > 2 * SIZES.jogM) return null;
  const gone = [at(0), at(1)];
  return ring.flatMap((p) => (p === far ? [moved] : gone.includes(p) ? [] : [p]));
}

/** The ring with straight walls: no jogs under `jogM`. It hardly leaves the ring it was. */
function smoothed(ring: Ring): Ring {
  let out = straightened(ring);
  for (;;) {
    const jogs = out
      .map((p, i) => ({ i, m: length(minus(out[(i + 1) % out.length], p)) }))
      .filter(({ m }) => m < SIZES.jogM)
      .sort((a, b) => a.m - b.m || a.i - b.i);
    let next: Ring | null = null;
    for (const { i } of jogs) if ((next = withoutJog(out, i))) break;
    if (!next) return out;
    // each jog taken out takes two corners away, so this ends
    out = straightened(next);
  }
}

const medianOf = (values: readonly number[]): number => {
  const sorted = [...values].sort((p, q) => p - q);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

/** Heights are told apart to this while the runs are chosen. */
const HEIGHT_STEP_M = 0.1;

/** The rows from `from` up to `to`, one run, and what its cells are off its median, summed. */
interface Stretch {
  from: number;
  to: number;
  offM: number;
}

/**
 * For each start and end the sum of what the cells of the rows between are off their median.
 */
function offsOf(rows: readonly (readonly number[])[]): number[][] {
  const all = rows.flat();
  const low = all.reduce((least, z) => Math.min(least, z), Infinity);
  const steps = rows.map((row) => row.map((z) => Math.round((z - low) / HEIGHT_STEP_M)));
  const most = steps.flat().reduce((high, s) => Math.max(high, s), 0);
  return rows.map((_, from) => {
    const held = new Uint32Array(most + 1);
    let count = 0;
    const off = new Array<number>(rows.length + 1).fill(0);
    for (let to = from + 1; to <= rows.length; to++) {
      for (const s of steps[to - 1]) held[s]++;
      count += steps[to - 1].length;
      // from both ends in: each step up to the median is as many cells' heights off by one
      let [below, sum] = [0, 0];
      for (let s = 0; s < most; s++) {
        below += held[s];
        sum += Math.min(below, count - below);
      }
      off[to] = sum * HEIGHT_STEP_M;
    }
    return off;
  });
}

/**
 * The rows parted into at most `mostRuns` runs, so that the heights are the least off the runs'
 * medians, each run more having to be worth it.
 */
function runsOf(rows: readonly (readonly number[])[], rowM: number): Stretch[] {
  const count = rows.length;
  const cells = rows.reduce((sum, row) => sum + row.length, 0);
  const least = Math.min(count, Math.ceil(SIZES.leastRunM / rowM - 1e-9));
  const off = offsOf(rows);
  const heightOf = ({ from, to }: Stretch): number => medianOf(rows.slice(from, to).flat());
  let best: Stretch[] = [{ from: 0, to: count, offM: off[0][count] }];
  let bestOffM = best[0].offM;
  // parted[to]: the best way to part the rows up to `to` into so many runs
  let parted: (Stretch[] | null)[] = off[0].map((offM, to) =>
    to >= least ? [{ from: 0, to, offM }] : null
  );
  const sumOf = (of: readonly Stretch[]): number => of.reduce((sum, s) => sum + s.offM, 0);
  for (let runs = 2; runs <= SIZES.mostRuns; runs++) {
    const next: (Stretch[] | null)[] = parted.map(() => null);
    for (let to = runs * least; to <= count; to++) {
      let leastOffM = Infinity;
      for (let from = (runs - 1) * least; from <= to - least; from++) {
        const before = parted[from];
        if (!before) continue;
        const offM = sumOf(before) + off[from][to];
        if (offM < leastOffM - 1e-9) {
          leastOffM = offM;
          next[to] = [...before, { from, to, offM: off[from][to] }];
        }
      }
    }
    parted = next;
    const whole = parted[count];
    if (!whole || sumOf(whole) + SIZES.worthM * cells * (runs - best.length) > bestOffM) continue;
    const heights = whole.map(heightOf);
    if (heights.some((z, k) => k > 0 && Math.abs(z - heights[k - 1]) < SIZES.leastStepM)) continue;
    [best, bestOffM] = [whole, sumOf(whole)];
  }
  return best;
}

/**
 * The runs of the clean body, front to back, each its ground and its height; a lower one goes on a
 * little under the higher one beside it. Null where the LiDAR has no roof, or there is no ground.
 */
export function cleanRuns({ footprint, side, roofM }: CleanBodyInput): CleanRun[] | null {
  const { fromCity } = sideFrame(side);
  const plan = region(footprint.map((ring) => ring.map(fromCity)));
  if (!plan.length) return null;
  const outline = region(plan.map(smoothed));
  const corners = outline.flat();
  const reach = (k: 0 | 1): [number, number] =>
    corners.reduce(
      ([low, high], p) => [Math.min(low, p[k]), Math.max(high, p[k])],
      [Infinity, -Infinity]
    );
  const [[u0, u1], [v0, v1]] = [reach(0), reach(1)];
  if (!(u1 > u0 && v1 > v0)) return null;
  const count = Math.max(1, Math.min(SIZES.mostRows, Math.round((v1 - v0) / SIZES.rowM)));
  const rowM = (v1 - v0) / count;
  const across = Math.max(1, Math.round((u1 - u0) / SIZES.rowM));
  const rows = Array.from({ length: count }, (_, k) =>
    Array.from({ length: across }, (__, i) =>
      roofM(u0 + ((i + 0.5) * (u1 - u0)) / across, v1 - (k + 0.5) * rowM)
    ).filter((z) => z !== null)
  );
  if (!rows.some((row) => row.length)) return null;
  const runs = runsOf(rows, rowM).map(({ from, to }) => ({
    back: to === count ? v0 - 1 : v1 - to * rowM,
    front: from === 0 ? v1 + 1 : v1 - from * rowM,
    topM: medianOf(rows.slice(from, to).flat())
  }));
  if (runs.some(({ topM }) => !(topM > 0))) return null;
  return runs.map(({ back, front, topM }, k) => {
    const under = (beside: { topM: number } | undefined): number =>
      beside && beside.topM > topM ? SIZES.underM : 0;
    const [low, high] = [back - under(runs[k + 1]), front + under(runs[k - 1])];
    const band: Ring = [
      [u0 - 1, low],
      [u1 + 1, low],
      [u1 + 1, high],
      [u0 - 1, high]
    ];
    return { rings: overlap(outline, [band]), topM, band };
  });
}

/** What the street wall of a clean body is held to. */
export interface StreetWall extends MeasuredFront {
  /** The roof edge at the street of today's shape and of the clean one. */
  todayM: number | null;
  cleanM: number | null;
  /** How deep the main front takes the body off. */
  cutM: number;
}

/** Ground along the main front, up to a grid step from its ends. */
const alongFront = ({ lengthM }: StreetSide, low: number, high: number): Ring => {
  const { gridStepM } = FRONT_KIT.join;
  return [
    [gridStepM, low],
    [lengthM - gridStepM, low],
    [lengthM - gridStepM, high],
    [gridStepM, high]
  ];
};

/** Where the street wall of ground in the side's (u, v) stands, never before the front's line. */
const wallOf = (ground: readonly Ring[]): number =>
  Math.min(
    0,
    ground.flat().reduce((most, [, v]) => Math.max(most, v), -Infinity)
  );

type MeasuredFront = Pick<CleanBodyInput, 'side' | 'roofM'>;

/** The roof at places in the first `lookM` behind the wall at `wallV`, null where not measured. */
function samplesBehind({ side, roofM }: MeasuredFront, wallV: number): (number | null)[] {
  const across = Math.max(1, Math.round(side.lengthM / SIZES.rowM));
  const deep = Math.floor(SIZES.falseFront.lookM / SIZES.rowM);
  return Array.from({ length: across * deep }, (_, k) =>
    roofM(
      ((k % across) + 0.5) * (side.lengthM / across),
      wallV - (Math.floor(k / across) + 0.5) * SIZES.rowM
    )
  );
}

/** How much of a clean body the LiDAR has just behind its wall along the main front, 0 to 1. */
export function frontSeenShare(runs: readonly CleanRun[], i: MeasuredFront): number {
  if (i.side.lengthM <= 2 * FRONT_KIT.join.gridStepM) return 0;
  const ground = union(...runs.map(({ rings }) => rings));
  const vs = ground.flat().map(([, v]) => v);
  const own = overlap(ground, [alongFront(i.side, Math.min(...vs) - 1, Math.max(...vs) + 1)]);
  if (!own.length) return 0;
  const samples = samplesBehind(i, wallOf(own));
  return samples.filter((z) => z !== null).length / samples.length;
}

/** Whether the LiDAR has the roof about `edgeM` high just behind the wall at `wallV`. */
function hasWall(wall: StreetWall, wallV: number, edgeM: number): boolean {
  const { nearM, highShare } = SIZES.falseFront;
  const heights = samplesBehind(wall, wallV)
    .filter((z) => z !== null)
    .sort((p, q) => p - q);
  if (!heights.length) return false;
  const high = heights[Math.ceil(highShare * heights.length) - 1];
  return edgeM >= medianOf(heights) - nearM - ROUNDING_M && edgeM <= high + nearM + ROUNDING_M;
}

/**
 * The runs with the street wall as high as it is today, where that is a false front: a parapet over
 * the roof behind it, which the LiDAR has too. The kit's front takes its height from it and stands
 * in its place, so it goes no further than that front takes the body off.
 */
export function withFalseFront(runs: readonly CleanRun[], wall: StreetWall): CleanRun[] {
  const { todayM, cleanM, side, cutM } = wall;
  const { leastM, mostM, deepM } = SIZES.falseFront;
  const { gridStepM, beforeM } = FRONT_KIT.join;
  if (todayM === null || cleanM === null) return [...runs];
  const overM = todayM - cleanM;
  if (overM < leastM - ROUNDING_M || overM > mostM + ROUNDING_M) return [...runs];
  // a step short of the cut on every side, as the body is rounded to the grid
  const [lowM, highM] = [gridStepM - cutM, beforeM - gridStepM];
  if (side.lengthM <= 2 * gridStepM) return [...runs];
  const ground = union(...runs.map(({ rings }) => rings));
  const within = overlap(ground, [alongFront(side, lowM, highM)]);
  const wallV = wallOf(within);
  if (!within.length || !hasWall(wall, wallV, todayM)) return [...runs];
  const band = alongFront(side, Math.max(lowM, wallV - deepM), highM);
  const rings = overlap(within, [band]);
  return rings.length ? [...runs, { rings, topM: todayM, band }] : [...runs];
}

/**
 * The footprint in at most three level-topped runs from front to back; null when it cannot be
 * closed.
 */
export function cleanBody(i: CleanBodyInput, runs = cleanRuns(i)): KitSolid | null {
  if (!runs) return null;
  const mesh = unionMesh(
    runs.flatMap(({ rings, topM }) =>
      polygons(rings).map((polygon) => ({ rings: polygon, bottomM: 0, topM }))
    ),
    METRE_UNITS
  );
  if (mesh.open || !mesh.indices.length) return null;
  const places = new Map<string, number>();
  const positions: number[] = [];
  const welded = Array.from({ length: mesh.positions.length / 3 }, (_, v) => {
    const place = mesh.positions.subarray(3 * v, 3 * v + 3);
    const key = place.join();
    const known = places.get(key);
    if (known !== undefined) return known;
    places.set(key, places.size);
    positions.push(...place);
    return places.size - 1;
  });
  return {
    positions: Float64Array.from(positions),
    indices: mesh.indices.map((v) => welded[v]),
    faces: [{ ...lookOf(), lengthCm: 0 }],
    faceOf: new Uint16Array(mesh.indices.length / 3)
  };
}

/** Clipper at a thousandth of a grid step. */
const gridOps = ringOps(3);
/** Grid steps across under which a share of a lot is not drawn. */
const LEAST_STEPS = 1;
/** Square grid steps under which a part of a lot holds nothing that is drawn. */
const LEAST_STEPS2 = 0.5;

/**
 * The clean body on the z15 grid as pieces for today's: the part of it on each one's lot, and on no
 * lot for the piece there. What is on a lot with no piece goes to the piece on no lot, or else to
 * the largest. A lot of which the straight walls leave nothing takes its part of the footprint as
 * it is, since each lot of a house must be drawn. Null when a piece would be lost, or does not
 * close.
 */
export function cleanPieces(
  runs: readonly CleanRun[],
  i: Pick<CleanBodyInput, 'footprint' | 'side'>,
  pieces: readonly ArtifactPiece[],
  lots: ReadonlyMap<string, Ring[]>
): ArtifactPiece[] | null {
  const frame = sideFrame(i.side);
  const [x0, y0] = frame.toGrid(0, 0).map(Math.round);
  const inSteps = (rings: readonly Ring[]): Ring[] =>
    gridOps.region(
      rings.map((ring) =>
        ring.map(([u, v]): Pt => {
          const [x, y] = frame.toGrid(u, v);
          return [x - x0, y - y0];
        })
      )
    );
  const asItIs = inSteps(region(i.footprint.map((ring) => ring.map(frame.fromCity))));
  // clipper leaves slivers along a line that two shares have in common, and on whole steps they
  // would stand as walls
  const tidy = (rings: Ring[]): Ring[] =>
    gridOps.inflate(gridOps.inflate(rings, -LEAST_STEPS / 2), LEAST_STEPS / 2);
  const both = (a: Ring[], b: Ring[]): Ring[] => gridOps.difference(a, gridOps.difference(a, b));
  const drawn = pieces.filter((p) => p.mesh.indices.length > 0);
  const onLots = drawn.filter((p) => p.parcelId !== null);
  if (!drawn.length || onLots.some((p) => onLots.length > 1 && !lots.has(p.parcelId!))) return null;
  const grounds = new Map(
    onLots.map(({ parcelId }): [string, Ring[]] => [
      parcelId!,
      gridOps.region(
        (lots.get(parcelId!) ?? []).map((ring) => ring.map(([x, y]): Pt => [x - x0, y - y0]))
      )
    ])
  );
  const shares = new Map(drawn.map((p): [ArtifactPiece, Ring[][]] => [p, []]));
  const ofRuns = runs.map(({ rings }) => inSteps(rings));
  if (drawn.length === 1) shares.set(drawn[0], ofRuns);
  else {
    for (const p of onLots)
      shares.set(
        p,
        ofRuns.map((rings) => tidy(both(rings, grounds.get(p.parcelId!)!)))
      );
    const held = gridOps.union(...grounds.values());
    const rest = ofRuns.map((rings) => tidy(gridOps.difference(rings, held)));
    const groundOf = (of: readonly Ring[][]): number =>
      of.reduce((sum, rings) => sum + gridOps.area(rings), 0);
    const home =
      drawn.find((p) => p.parcelId === null) ??
      onLots.reduce((a, b) => (groundOf(shares.get(b)!) > groundOf(shares.get(a)!) ? b : a));
    shares.set(
      home,
      home.parcelId === null
        ? rest
        : shares.get(home)!.map((rings, k) => gridOps.union(rings, rest[k]))
    );
  }

  const meshOf = (of: readonly Ring[][]): SolidMesh =>
    pieceSolid(
      of.flatMap((rings, k) =>
        gridOps
          .polygons(rings)
          .map((polygon) =>
            polygon
              .map((ring) => ring.map(([x, y]): Pt => [Math.round(x) + x0, Math.round(y) + y0]))
              .filter((ring) => Math.abs(ringArea(ring)) >= LEAST_STEPS2)
          )
          .filter((polygon) => polygon.length)
          .map((polygon) => ({ rings: polygon, baseM: 0, heightM: runs[k].topM }))
      )
    );
  const out: ArtifactPiece[] = [];
  for (const p of pieces) {
    const share = shares.get(p);
    let mesh = share ? meshOf(share) : p.mesh;
    if (share && p.parcelId !== null && !mesh.indices.length) {
      const own = both(asItIs, grounds.get(p.parcelId)!);
      mesh = meshOf(runs.map(({ band }) => both(own, inSteps([band]))));
      if (!mesh.indices.length) return null;
    }
    if (solidEdgeUse(mesh).open) return null;
    out.push({ ...p, mesh, fallback: share ? null : p.fallback });
  }
  return out;
}
