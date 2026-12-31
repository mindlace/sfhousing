/**
 * The runs of bridge that each become a deck, from Overture's road segments and, for what those
 * lack, the basemap. The same rows in any order give the same runs, ids and order.
 */
import { DECKS } from '../../decks-config';
import type { RoadSegment } from '../../sources/overture-roads';
import { STRUCTURES, type Structure } from '../../structures';
import type { DeckLine, LngLat } from './artifact';
import type { BasemapBridge } from './basemap-bridges';
import { inOrder, isJoinedGap, passes, roadPieces, type Junction, type Piece } from './pieces';
import {
  alongOf,
  byPlace,
  chainsOf,
  distanceToLineM,
  eastNorthM,
  EdgeIndex,
  lineOfChain,
  otherEnd,
  pointAt,
  stretchesWhere,
  stretchOf,
  VERTEX_M,
  type End,
  type Step
} from './polyline';

export type BridgeKind = 'road' | 'path' | 'rail'; // a busway is a road, painted as a path

export interface BridgeRun extends Pick<DeckLine, 'id' | 'structure' | 'paint'> {
  kind: BridgeKind;
  line: LngLat[];
  /** Flagged as a bridge, or a gap between two that may be one. */
  flagged: boolean;
  /** The first at 0; each holds to the next. They order stacks, and never split a run. */
  levels: [fromM: number, level: number][];
  /** Every one it passes, and its two ends whatever they are: runs that meet share an id. */
  connectors: { id: string; alongM: number }[];
  /** What is not a bridge, beneath. */
  crosses: { alongM: number; kind: BridgeKind }[];
  /**
   * The road past each end, from the end outwards, up to DECKS.approachM; [] with none. It runs on
   * through a gap that is offered, but never into a tunnel or a flagged run.
   */
  approaches: [LngLat[], LngLat[]];
  /** The run itself is cut by the edge of the ground grid. */
  atEdge: [boolean, boolean];
  /** The approach is: the road goes on past it, and does not stop there. */
  approachAtEdge: [boolean, boolean];
  /**
   * On a road of a structure whose roads are measured, else null: how far each side is from the
   * axis, and how far it lies under the road over it.
   */
  placed: { axis: LngLat[]; sideM: number; downM: number | null } | null;
  /** It ends here inside an anchorage: closed, with no road past it. */
  endsInside: [boolean, boolean];
}

/** The most a road may turn and still carry on, in degrees. */
export const TURN_LIMIT: Record<BridgeKind, number> = { road: 60, rail: 60, path: 90 };
/** A line's direction at its end is taken over this far. */
const DIRECTION_M = 8;
/** A road that crosses this near a place where it joins the run only meets it. */
const MEETS_M = 1;
/** The least length of a structure's part of a run. */
const STRUCTURE_M = 100;

type Route = Step<Piece>[];
type Measured = Pick<Piece, 'line' | 'lengthM'>;

/** The way into a line from one of its ends: metres east and north. */
function direction([{ line, lengthM }, end]: Step<Measured>): [number, number] {
  const alongM = alongOf(line);
  const inM = Math.min(DIRECTION_M, lengthM);
  return end === 0
    ? eastNorthM(line[0], pointAt(line, alongM, inM))
    : eastNorthM(line.at(-1)!, pointAt(line, alongM, lengthM - inM));
}

/** How far a road turns that leaves one line by its end and enters the other by its own. */
export function turnDegrees(out: Step<Measured>, into: Step<Measured>): number {
  const [ax, ay] = direction(out);
  const [bx, by] = direction(into);
  return Math.abs(Math.atan2(ax * by - ay * bx, -ax * bx - ay * by)) * (180 / Math.PI);
}

/** What lies straightest on past a piece's end, of its kind, or null. */
function onward(out: Step<Piece>): Step<Piece> | null {
  const [piece, end] = out;
  let best: Step<Piece> | null = null;
  let least = TURN_LIMIT[piece.kind];
  for (const into of piece.junctions[end].steps) {
    if (into[0] === piece || into[0].kind !== piece.kind) continue;
    const turn = turnDegrees(out, into);
    if (turn > least || (best && turn === least)) continue;
    [best, least] = [into, turn];
  }
  return best;
}

/** The flagged pieces of one paint in chains: at each junction the straightest two carry on. */
function flaggedRoutes(pieces: readonly Piece[]): Route[] {
  const next = new Map<Piece, [Step<Piece> | null, Step<Piece> | null]>();
  const bridges = pieces.filter((p) => p.use === 'bridge');
  for (const piece of bridges) next.set(piece, [null, null]);
  for (const junction of new Set(bridges.flatMap((p) => p.junctions))) {
    for (const paint of new Set(junction.steps.map(([p]) => p.paint))) {
      const here = junction.steps.filter(([p]) => p.use === 'bridge' && p.paint === paint);
      let best: [Step<Piece>, Step<Piece>] | null = null;
      let least = Infinity;
      for (const [i, a] of here.entries()) {
        for (const b of here.slice(i + 1)) {
          const turn = turnDegrees(a, b);
          if (a[0].kind !== b[0].kind || turn > TURN_LIMIT[a[0].kind] || turn >= least) continue;
          [best, least] = [[a, b], turn];
        }
      }
      if (!best) continue;
      const [a, b] = best;
      next.get(a[0])![a[1]] = b;
      next.get(b[0])![b[1]] = a;
    }
  }
  return chainsOf(bridges, (piece, end) => next.get(piece)![end]);
}

const lineOf = (route: Route): LngLat[] => lineOfChain(route, (piece) => piece.line);

interface Gap {
  route: Route;
  line: LngLat[];
  /** What it runs into: a flagged piece or, past a joined gap, a road of another paint. */
  meets: Piece;
}

/** The road of one paint from a run's end to another run, or null. */
function gapPast(end: Step<Piece>, own: Route): Gap | null {
  const route: Route = [];
  for (let at = onward(end); at; at = onward([at[0], otherEnd(at[1])])) {
    const [piece] = at;
    const isOwn = [...own, ...route].some(([p]) => p === piece);
    if (isOwn || piece.use === 'tunnel') return null;
    if (piece.use === 'ground' && piece.paint === end[0].paint) {
      route.push(at);
      continue;
    }
    const line = lineOf(route);
    const isGap = route.length > 0 && (piece.paint === end[0].paint || isJoinedGap(line));
    return isGap ? { route, line, meets: piece } : null;
  }
  return null;
}

/** The gaps in the flags that may be bridges, each piece in one of them. */
function gapRoutes(flagged: readonly Route[]): Route[] {
  const found = flagged
    .flatMap((route) => {
      const [last, entered] = route.at(-1)!;
      return [gapPast(route[0], route), gapPast([last, otherEnd(entered)], route)];
    })
    .filter((gap) => gap !== null);
  /**
   * A gap found from both its ends is the straight one: it comes before a branch of it. Two
   * bridges that end at one fork may find the same road too, but the same way.
   */
  const isMutual = (gap: Gap) => {
    const [last, entered] = gap.route.at(-1)!;
    return found.some(
      ({ route }) =>
        route[0][0] === last && route[0][1] !== entered && route.at(-1)![0] === gap.route[0][0]
    );
  };
  // One that may end at another gap comes after them all.
  const rank = (gap: Gap) => (gap.meets.use !== 'bridge' ? 2 : isMutual(gap) ? 0 : 1);
  const gaps = found
    .map((gap) => ({ ...gap, rank: rank(gap), lengthM: alongOf(gap.line).at(-1)! }))
    .filter((g) => g.lengthM <= DECKS.gapM || isJoinedGap(g.line))
    .sort((a, b) => a.rank - b.rank || a.lengthM - b.lengthM || byPlace(a.line, b.line));
  const taken = new Set<Piece>();
  const routes: Route[] = [];
  for (const { route, meets } of gaps) {
    if (meets.use !== 'bridge' && !taken.has(meets)) continue;
    const met = route.findIndex(([piece]) => taken.has(piece));
    const free = met < 0 ? route : route.slice(0, met);
    if (free.length === 0) continue;
    for (const [piece] of free) taken.add(piece);
    routes.push(free);
  }
  return routes;
}

/** The places of DECKS.joinedGaps that no gap among the runs passes, a line to print for each. */
export function missingGapWarnings(runs: readonly BridgeRun[]): string[] {
  const gaps = runs.filter((run) => !run.flagged);
  return DECKS.joinedGaps
    .filter(([lng, lat]) => !gaps.some((run) => passes(run.line, [lng, lat])))
    .map(([lng, lat]) => `no gap at ${lng}, ${lat} any more: look at DECKS.joinedGaps again`);
}

/** The road past a run's end, and whether the edge of the grid cuts it. */
function approachPast(end: Step<Piece>): { line: LngLat[]; atEdge: boolean } {
  const road: Route = [];
  let lengthM = 0;
  for (let at = onward(end); at; at = onward([at[0], otherEnd(at[1])])) {
    const [piece] = at;
    if (piece.use !== 'ground' || road.some(([p]) => p === piece)) break;
    road.push(at);
    lengthM += piece.lengthM;
    if (lengthM >= DECKS.approachM) break;
  }
  if (road.length === 0) return { line: [], atEdge: false };
  const [last, entered] = road.at(-1)!;
  const line = lineOf(road);
  return {
    line: stretchOf(line, alongOf(line), 0, Math.min(DECKS.approachM, lengthM)),
    atEdge: last.junctions[otherEnd(entered)].atEdge && lengthM <= DECKS.approachM
  };
}

/** The ways of a route in order, each once where it runs on. */
const waysOf = (route: Route): string[] =>
  route
    .flatMap(([piece, end]) => (end === 0 ? piece.ways : piece.ways.toReversed()))
    .filter((way, i, all) => way !== all[i - 1]);

/** Whether a line reads from its lesser end: by its ways' numbers, else by place, west first. */
export function isFromLesserEnd(ways: readonly string[], line: readonly LngLat[]): boolean {
  const numbers = ways.map((way) => Number(way.slice(1)));
  const turned = numbers.toReversed();
  const differ = numbers.findIndex((way, i) => way !== turned[i]);
  return differ < 0 ? byPlace(line, line.toReversed()) <= 0 : numbers[differ] < turned[differ];
}

function fromLesserEnd(route: Route): Route {
  if (isFromLesserEnd(waysOf(route), lineOf(route))) return route;
  return route.map(([piece, end]): Step<Piece> => [piece, otherEnd(end)]).reverse();
}

/** Where a run crosses what is not a bridge, unless that joins it there or lies above it. */
function crossingsOf(
  run: Pick<BridgeRun, 'line' | 'levels'>,
  junctionsM: ReadonlyMap<Junction, number>,
  own: ReadonlySet<Piece>,
  ground: EdgeIndex<Piece>
): BridgeRun['crosses'] {
  const alongM = alongOf(run.line);
  const crosses = new Map<string, BridgeRun['crosses'][number]>();
  for (let i = 1; i < run.line.length; i++) {
    const [a, b] = [run.line[i - 1], run.line[i]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    for (const { from, to, of } of ground.near(a, b)) {
      if (own.has(of)) continue;
      const [ex, ey] = [to[0] - from[0], to[1] - from[1]];
      const [fx, fy] = [from[0] - a[0], from[1] - a[1]];
      const across = dx * ey - dy * ex;
      if (across === 0) continue;
      const share = (fx * ey - fy * ex) / across;
      const shareOf = (fx * dy - fy * dx) / across;
      if (share < 0 || share > 1 || shareOf < 0 || shareOf > 1) continue;
      const m = alongM[i - 1] + share * (alongM[i] - alongM[i - 1]);
      const meets = of.junctions.some((j) => Math.abs((junctionsM.get(j) ?? NaN) - m) <= MEETS_M);
      if (meets || of.level > run.levels.findLast(([fromM]) => fromM <= m)![1]) continue;
      crosses.set(`${m.toFixed(1)} ${of.kind}`, { alongM: m, kind: of.kind });
    }
  }
  return [...crosses.values()].sort((x, y) => x.alongM - y.alongM || inOrder(x.kind, y.kind));
}

function runOf(chain: Route, flagged: boolean, ground: EdgeIndex<Piece>): BridgeRun {
  const route = fromLesserEnd(chain);
  const line = lineOf(route);
  const first = route[0];
  const last: Step<Piece> = [route.at(-1)![0], otherEnd(route.at(-1)![1])];
  const levels: BridgeRun['levels'] = [];
  const junctions: [Junction, number][] = [[first[0].junctions[first[1]], 0]];
  let m = 0;
  for (const [piece, end] of route) {
    if (piece.level !== levels.at(-1)?.[1]) levels.push([m, piece.level]);
    m += piece.lengthM;
    junctions.push([piece.junctions[otherEnd(end)], m]);
  }
  const ways = waysOf(route);
  const approaches = [approachPast(first), approachPast(last)];
  const [lng, lat] = pointAt(line, alongOf(line), m / 2);
  return {
    id: ways.length > 0 ? ways.join('+') : `b${lng.toFixed(5)},${lat.toFixed(5)}`,
    structure: null,
    paint: first[0].paint,
    kind: first[0].kind,
    line,
    flagged,
    levels,
    connectors: junctions
      .filter(([j], i) => j.isConnector || i === 0 || i === junctions.length - 1)
      .map(([{ id }, alongM]) => ({ id, alongM })),
    crosses: crossingsOf(
      { line, levels },
      new Map(junctions),
      new Set(route.map(([piece]) => piece)),
      ground
    ),
    approaches: [approaches[0].line, approaches[1].line],
    atEdge: [junctions[0][0].atEdge, junctions.at(-1)![0].atEdge],
    approachAtEdge: [approaches[0].atEdge, approaches[1].atEdge],
    placed: null,
    endsInside: [false, false]
  };
}

/** A part of a run, and which of its ends are cuts at the edge of a structure. */
interface Part {
  run: BridgeRun;
  isCut: [boolean, boolean];
}
type Stretch = [fromM: number, toM: number];

/** A part cut at the ends of stretches of it, each piece with the stretch it is, or null. */
function cutOut<S extends { stretch: Stretch }>(
  { run, isCut }: Part,
  stretches: readonly S[]
): { part: Part; of: S | null }[] {
  let startM = 0;
  return cutRun(
    run,
    stretches.flatMap((s) => s.stretch)
  ).map((cut, i, all) => {
    const middle = startM + alongOf(cut.line).at(-1)! / 2;
    startM = 2 * middle - startM;
    return {
      part: { run: cut, isCut: [i > 0 || isCut[0], i + 1 < all.length || isCut[1]] },
      of: stretches.find(({ stretch: [from, to] }) => from <= middle && to >= middle) ?? null
    };
  });
}

/** Where a line is within a structure. */
function stretchesWithin(line: readonly LngLat[], { along, withinM }: Structure): Stretch[] {
  return stretchesWhere(line, alongOf(line), (at) => distanceToLineM(at, along) <= withinM);
}

/** A run cut where it enters or leaves a structure. */
function cutAtStructures(run: BridgeRun): Part[] {
  const stretches = STRUCTURES.flatMap((structure) =>
    stretchesWithin(run.line, structure)
      .filter(([from, to]) => to - from >= STRUCTURE_M)
      .map((stretch) => ({ id: structure.id, stretch }))
  );
  return cutOut({ run, isCut: [false, false] }, stretches).map(({ part, of }) => ({
    ...part,
    run: { ...part.run, structure: of?.id ?? null }
  }));
}

const connectorAt = ({ connectors }: BridgeRun, end: End): string =>
  connectors.at(end === 0 ? 0 : -1)!.id;

/**
 * The gap that runs on from a part's end, with the end it has there: the straightest of its paint,
 * as `deckLines` would merge them. Null with none.
 */
function gapFrom([{ run }, end]: Step<Part>, parts: readonly Part[]): Step<Part> | null {
  const measured = ({ line }: BridgeRun) => ({ line, lengthM: alongOf(line).at(-1)! });
  const turnInto = ([gap, at]: Step<Part>) =>
    turnDegrees([measured(run), end], [measured(gap.run), at]);
  const gaps = parts
    .filter((p) => !p.run.flagged && p.run.paint === run.paint && p.run.kind === run.kind)
    .flatMap((p) => ([0, 1] as const).map((at): Step<Part> => [p, at]))
    .filter(([p, at]) => connectorAt(p.run, at) === connectorAt(run, end));
  return gaps.sort((a, b) => turnInto(a) - turnInto(b))[0] ?? null;
}

/** The flagged roads of a structure, in parts of their own there. */
const isRoadOf = (run: BridgeRun, { id }: Structure): boolean =>
  run.structure === id && run.kind === 'road' && run.flagged;
const highestLevel = ({ levels }: BridgeRun): number =>
  Math.max(...levels.map(([, level]) => level));
const levelsOf = (roads: readonly BridgeRun[]): number[] =>
  [...new Set(roads.map(highestLevel))].sort((a, b) => a - b);

/**
 * A line for each structure of two roads where the data has some, but not of two levels: nothing
 * tells then which is the upper one, and `bridgeRuns` gives them no place. None of them at all is
 * no fault: the map area does not reach there.
 */
export function twoRoadProblems(runs: readonly BridgeRun[]): string[] {
  return STRUCTURES.filter((s) => s.twoRoads).flatMap((structure) => {
    const roads = runs.filter((run) => isRoadOf(run, structure));
    const levels = levelsOf(roads);
    if (roads.length === 0 || levels.length === 2) return [];
    return [
      `${structure.id} has two roads in pipeline/structures.ts, one over the other: the data has ` +
        `${roads.length} ${roads.length === 1 ? 'road' : 'roads'} there, ` +
        `of ${levels.length === 1 ? 'level' : 'levels'} ${levels.join(', ')}`
    ];
  });
}

/**
 * The two roads of a structure at their measured place. The lower one's flag may stop short of the
 * structure's edge: a gap that runs on from it is part of it up to there, however short that is.
 */
function placeRoads(parts: readonly Part[], structure: Structure): readonly Part[] {
  const { id, along: axis, twoRoads } = structure;
  if (!twoRoads) return parts;
  const { upperSideM, lowerSideM, lowerDownM } = twoRoads;
  const roads = parts.filter(({ run }) => isRoadOf(run, structure));
  const levels = levelsOf(roads.map(({ run }) => run));
  // twoRoadProblems tells of these
  if (levels.length !== 2) return parts;
  const lower = roads.filter(({ run }) => highestLevel(run) === levels[0]);

  const gapEnds = new Map<Part, End[]>();
  for (const part of lower)
    for (const end of [0, 1] as const) {
      const gap = part.isCut[end] ? null : gapFrom([part, end], parts);
      if (gap) gapEnds.set(gap[0], [...(gapEnds.get(gap[0]) ?? []), gap[1]]);
    }

  const placedAt = (part: Part, sideM: number, downM: number | null): Part => ({
    ...part,
    run: { ...part.run, structure: id, placed: { axis, sideM, downM } }
  });
  const lowerParts = new Set<Part>();
  const asLower = (part: Part): Part => {
    const own = placedAt(part, lowerSideM, lowerDownM);
    lowerParts.add(own);
    return own;
  };
  const placed = parts.flatMap((part): Part[] => {
    if (lower.includes(part)) return [asLower(part)];
    if (roads.includes(part)) return [placedAt(part, upperSideM, null)];
    const ends = gapEnds.get(part);
    if (!ends) return [part];
    const lengthM = alongOf(part.run.line).at(-1)!;
    const stretches = stretchesWithin(part.run.line, structure)
      .filter(([from, to]) => ends.some((end) => (end === 0 ? from === 0 : to === lengthM)))
      .map((stretch) => ({ stretch }));
    return cutOut(part, stretches).map((cut) => (cut.of ? asLower(cut.part) : cut.part));
  });
  return placed.map((part) => (lowerParts.has(part) ? endedInside(part, lowerParts) : part));
}

/** A part of a lower road, each end closed that is no cut and that no other part goes on from. */
function endedInside(part: Part, others: ReadonlySet<Part>): Part {
  const { run, isCut } = part;
  const isInside = (end: End) =>
    !isCut[end] &&
    ![...others].some(
      (other) =>
        other !== part &&
        ([0, 1] as const).some((at) => connectorAt(other.run, at) === connectorAt(run, end))
    );
  const endsInside: [boolean, boolean] = [isInside(0), isInside(1)];
  const [first, last] = run.approaches;
  return {
    ...part,
    run: {
      ...run,
      approaches: [endsInside[0] ? [] : first, endsInside[1] ? [] : last],
      approachAtEdge: [
        !endsInside[0] && run.approachAtEdge[0],
        !endsInside[1] && run.approachAtEdge[1]
      ],
      endsInside
    }
  };
}

/**
 * A run in parts, cut at places along it, both sides of a cut keeping a connector there. The parts
 * are numbered along the run: number a list of decks again once all its cuts are made.
 */
export function cutRun(run: BridgeRun, alongM: readonly number[]): BridgeRun[] {
  const along = alongOf(run.line);
  const total = along.at(-1)!;
  const cuts = [0];
  for (const m of alongM.toSorted((a, b) => a - b))
    if (m - cuts.at(-1)! > VERTEX_M && total - m > VERTEX_M) cuts.push(m);
  if (cuts.length === 1) return [run];
  cuts.push(total);
  const known = (m: number) => run.connectors.find((c) => Math.abs(c.alongM - m) <= VERTEX_M);
  const connectors = [
    ...run.connectors,
    ...cuts.filter((m) => !known(m)).map((m) => ({ id: `${run.id}@${m.toFixed(2)}`, alongM: m }))
  ].sort((a, b) => a.alongM - b.alongM);
  const parts = cuts.slice(1).map((to, i): BridgeRun => {
    const from = cuts[i];
    const [isFirst, isLast] = [i === 0, to === total];
    const past = <T extends { alongM: number }>(x: T): T => ({ ...x, alongM: x.alongM - from });
    const startLevel = run.levels.findLast(([m]) => m <= from + VERTEX_M)![1];
    return {
      ...run,
      line: stretchOf(run.line, along, from, to),
      levels: [
        [0, startLevel],
        ...run.levels
          .filter(([m]) => m > from + VERTEX_M && m < to - VERTEX_M)
          .map(([m, level]): [number, number] => [m - from, level])
      ],
      connectors: connectors
        .filter((c) => c.alongM >= from - VERTEX_M && c.alongM <= to + VERTEX_M)
        .map(past),
      crosses: run.crosses.filter((c) => c.alongM >= from && (c.alongM < to || isLast)).map(past),
      approaches: [isFirst ? run.approaches[0] : [], isLast ? run.approaches[1] : []],
      atEdge: [isFirst && run.atEdge[0], isLast && run.atEdge[1]],
      approachAtEdge: [isFirst && run.approachAtEdge[0], isLast && run.approachAtEdge[1]],
      endsInside: [isFirst && run.endsInside[0], isLast && run.endsInside[1]]
    };
  });
  return numberDecks(parts);
}

/**
 * Decks that share their ways, numbered '#1', '#2' in the order of the list; the others bare. A
 * number is no lasting name, as it moves when a part before it comes or goes: nothing outside the
 * file may refer to it.
 */
export function numberDecks<T extends { id: string }>(decks: readonly T[]): T[] {
  const waysOnly = (id: string) => id.replace(/#.*$/, '');
  const count = new Map<string, number>();
  for (const { id } of decks) count.set(waysOnly(id), (count.get(waysOnly(id)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return decks.map((deck) => {
    const id = waysOnly(deck.id);
    if (count.get(id) === 1) return { ...deck, id };
    seen.set(id, (seen.get(id) ?? 0) + 1);
    return { ...deck, id: `${id}#${seen.get(id)}` };
  });
}

/** Every run inside the ground grid, flagged or a gap that may be a bridge, ordered by id. */
export function bridgeRuns(
  segments: readonly RoadSegment[],
  basemap: readonly BasemapBridge[]
): BridgeRun[] {
  const pieces = roadPieces(segments, basemap);
  const ground = new EdgeIndex<Piece>();
  for (const piece of pieces) if (piece.use === 'ground') ground.add(piece.line, piece);
  const flagged = flaggedRoutes(pieces);
  const runs = [
    ...flagged.map((route) => runOf(route, true, ground)),
    ...gapRoutes(flagged).map((route) => runOf(route, false, ground))
  ].sort((a, b) => inOrder(a.id, b.id) || byPlace(a.line, b.line));
  const parts = STRUCTURES.reduce<readonly Part[]>(placeRoads, runs.flatMap(cutAtStructures));
  return numberDecks(parts.map((part) => part.run));
}
