/**
 * Lines of [lng, lat] measured in metres. A step's metres are the ellipsoid's at its own latitude:
 * Overture gives a place along a segment as a share of that length, and one scale for the whole
 * grid would miss it by up to 5 m on a long rail line.
 */
import type { LngLat } from './artifact';

const AXIS_M = 6_378_137;
const ECCENTRICITY_SQUARED = 0.00669438;
const RADIANS = Math.PI / 180;
/** A place this near a vertex is the vertex. Overture's flags end within 6 mm of theirs. */
export const VERTEX_M = 0.02;

/** West, south, east, north, in degrees. */
export type Box = readonly [west: number, south: number, east: number, north: number];

/** Metres east and north from one place to another near it. */
export function eastNorthM(from: LngLat, to: LngLat): [east: number, north: number] {
  const lat = ((from[1] + to[1]) / 2) * RADIANS;
  const w = 1 - ECCENTRICITY_SQUARED * Math.sin(lat) ** 2;
  return [
    (to[0] - from[0]) * RADIANS * ((AXIS_M * Math.cos(lat)) / Math.sqrt(w)),
    (to[1] - from[1]) * RADIANS * ((AXIS_M * (1 - ECCENTRICITY_SQUARED)) / w ** 1.5)
  ];
}

export const metresApart = (a: LngLat, b: LngLat): number => Math.hypot(...eastNorthM(a, b));

/** Each vertex's metres along the line: its last is the line's length. */
export function alongOf(line: readonly LngLat[]): number[] {
  const alongM = [0];
  for (let i = 1; i < line.length; i++)
    alongM.push(alongM[i - 1] + metresApart(line[i - 1], line[i]));
  return alongM;
}

/** A place as Overture gives them, to a centimetre. */
export const roundPlace = ([lng, lat]: LngLat): LngLat => [
  Math.round(lng * 1e7) / 1e7,
  Math.round(lat * 1e7) / 1e7
];

const between = (a: LngLat, b: LngLat, share: number): LngLat =>
  roundPlace([a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]);

/** Where a line is `m` metres along: the vertex itself when one is there. */
export function pointAt(line: readonly LngLat[], alongM: readonly number[], m: number): LngLat {
  const next = alongM.findIndex((v) => v >= m);
  if (next < 0) return line.at(-1)!;
  if (next === 0) return line[0];
  const [before, after] = [m - alongM[next - 1], alongM[next] - m];
  if (Math.min(before, after) <= VERTEX_M) return line[before < after ? next - 1 : next];
  return between(line[next - 1], line[next], before / (before + after));
}

/** The part of a line from one place along it to another. */
export function stretchOf(
  line: readonly LngLat[],
  alongM: readonly number[],
  fromM: number,
  toM: number
): LngLat[] {
  return [
    pointAt(line, alongM, fromM),
    ...line.filter((_, i) => alongM[i] > fromM + VERTEX_M && alongM[i] < toM - VERTEX_M),
    pointAt(line, alongM, toM)
  ];
}

/** How far a place is from a line. */
export function distanceToLineM(place: LngLat, line: readonly LngLat[]): number {
  let nearest = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = eastNorthM(place, line[i - 1]);
    const [bx, by] = eastNorthM(place, line[i]);
    const [dx, dy] = [bx - ax, by - ay];
    const squared = dx * dx + dy * dy;
    const share = squared && Math.min(1, Math.max(0, -(ax * dx + ay * dy) / squared));
    nearest = Math.min(nearest, Math.hypot(ax + share * dx, ay + share * dy));
  }
  return nearest;
}

/** Where a line crosses the edges of a box, in metres along it. */
export function edgeCrossingsM(
  line: readonly LngLat[],
  alongM: readonly number[],
  box: Box
): number[] {
  const crossings: number[] = [];
  for (let i = 1; i < line.length; i++) {
    for (const [k, axis] of [0, 1, 0, 1].entries()) {
      const [a, b] = [line[i - 1][axis] - box[k], line[i][axis] - box[k]];
      if (a < 0 === b < 0) continue;
      crossings.push(alongM[i - 1] + (a / (a - b)) * (alongM[i] - alongM[i - 1]));
    }
  }
  return crossings.sort((a, b) => a - b);
}

export const isInside = ([lng, lat]: LngLat, [west, south, east, north]: Box): boolean =>
  lng >= west && lng < east && lat >= south && lat < north;

/** The stretches of a line, in metres along it, where a test of the place holds. */
export function stretchesWhere(
  line: readonly LngLat[],
  alongM: readonly number[],
  holds: (place: LngLat) => boolean
): [fromM: number, toM: number][] {
  const STEP_M = 1;
  const total = alongM.at(-1)!;
  const at = (m: number) => holds(pointAt(line, alongM, m));
  /** The change between two places a step apart, to a centimetre. */
  const change = (low: number, high: number, before: boolean) => {
    while (high - low > 0.01) {
      const middle = (low + high) / 2;
      if (at(middle) === before) low = middle;
      else high = middle;
    }
    return high;
  };
  const stretches: [number, number][] = [];
  const steps = Math.max(1, Math.ceil(total / STEP_M));
  let start = at(0) ? 0 : null;
  for (let i = 1; i <= steps; i++) {
    const [low, high] = [((i - 1) / steps) * total, (i / steps) * total];
    if (at(high) === (start !== null)) continue;
    const m = change(low, high, start !== null);
    if (start === null) start = m;
    else {
      stretches.push([start, m]);
      start = null;
    }
  }
  if (start !== null) stretches.push([start, total]);
  return stretches;
}

/** 0: a line's first vertex; 1: its last. */
export type End = 0 | 1;
/** A line of a chain, and the end it is entered at. */
export type Step<T> = [of: T, end: End];
export const otherEnd = (end: End): End => (end === 0 ? 1 : 0);

/** Every line, once, in the chains that `joined` makes: what a line's end leads on to, or null. */
export function chainsOf<T>(
  all: readonly T[],
  joined: (of: T, end: End) => Step<T> | null
): Step<T>[][] {
  const seen = new Set<T>();
  const chains: Step<T>[][] = [];
  for (const first of all) {
    if (seen.has(first)) continue;
    // Back to where the chain starts; one that closes on itself starts here.
    let start: Step<T> = [first, 0];
    for (;;) {
      const before = joined(...start);
      if (!before || before[0] === first) break;
      start = [before[0], otherEnd(before[1])];
    }
    const chain: Step<T>[] = [];
    for (let at: Step<T> | null = start; at && !seen.has(at[0]);) {
      seen.add(at[0]);
      chain.push(at);
      at = joined(at[0], otherEnd(at[1]));
    }
    chains.push(chain);
  }
  return chains;
}

/** The one line of a chain's lines, `lineOf` each. */
export function lineOfChain<T>(chain: readonly Step<T>[], lineOf: (of: T) => LngLat[]): LngLat[] {
  return chain.flatMap(([of, end], i) => {
    const line = end === 0 ? lineOf(of) : lineOf(of).toReversed();
    return i === 0 ? line : line.slice(1);
  });
}

/** Lines in a fixed order, whatever order they came in. */
export function byPlace(a: readonly LngLat[], b: readonly LngLat[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const difference = a[i][0] - b[i][0] || a[i][1] - b[i][1];
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

interface Edge<T> {
  from: LngLat;
  to: LngLat;
  of: T;
}

/** The edges of many lines, by place. */
export class EdgeIndex<T> {
  /** About 45 m by 55 m. */
  private static readonly CELL = 0.0005;
  private readonly cells = new Map<string, Edge<T>[]>();

  add(line: readonly LngLat[], of: T): void {
    for (let i = 1; i < line.length; i++) {
      const edge = { from: line[i - 1], to: line[i], of };
      for (const key of this.keys(edge.from, edge.to, 0)) {
        const cell = this.cells.get(key);
        if (cell) cell.push(edge);
        else this.cells.set(key, [edge]);
      }
    }
  }

  /** Every edge whose box comes within `degrees` of the box of two places; some farther ones too. */
  near(a: LngLat, b: LngLat, degrees = 0): Set<Edge<T>> {
    const found = new Set<Edge<T>>();
    for (const key of this.keys(a, b, degrees))
      for (const edge of this.cells.get(key) ?? []) found.add(edge);
    return found;
  }

  private *keys(a: LngLat, b: LngLat, degrees: number): Generator<string> {
    const cell = (v: number) => Math.floor(v / EdgeIndex.CELL);
    for (
      let i = cell(Math.min(a[0], b[0]) - degrees);
      i <= cell(Math.max(a[0], b[0]) + degrees);
      i++
    )
      for (
        let j = cell(Math.min(a[1], b[1]) - degrees);
        j <= cell(Math.max(a[1], b[1]) + degrees);
        j++
      )
        yield `${i},${j}`;
  }
}
