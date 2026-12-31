/**
 * From runs of bridge and their heights to the lines of the artifact: gaps that are bridges merged
 * with the runs they lie between, paths cut where they step on or off a road's deck, stations
 * thinned.
 */
import { DECK_RULES, type DeckRule } from '../../../src/lib/data/decks-codec';
import { DECKS } from '../../decks-config';
import type { DeckLine, LngLat } from './artifact';
import { closersOf, isClosed } from './ends';
import { inOrder, isJoinedGap } from './pieces';
import { alongOf, chainsOf, metresApart, pointAt, VERTEX_M, type End, type Step } from './polyline';
import { cutRun, isFromLesserEnd, numberDecks, turnDegrees, type BridgeRun } from './runs';

/** What `python -m sfh_decks.heights --request r.json` writes, a line a run. */
export interface RunHeights {
  id: string;
  /** False: a gap that is not one. */
  isBridge: boolean;
  /** Every DECKS.stationM or so, both ends among them. `on`: the run whose deck a path lies on. */
  stations: {
    alongM: number;
    topM: number;
    leftM: number;
    rightM: number;
    rule: DeckRule;
    on: string | null;
  }[];
  /** Never DECKS.onGroundM over the measured ground. */
  onGround: boolean;
  /** The road's surface past each end, every DECKS.stationM; [] where another deck goes on. */
  approachTopM: [number[], number[]];
}

/**
 * A path has no slab where two stations or more lie on a road's deck: two slabs in one place would
 * flicker. Off a deck for less than OFF_DECK_M it has none either, so that it is not cut to bits.
 */
const ON_DECK_M = 1;
const OFF_DECK_M = 20;
/** What thinning may move an edge by: widths are read to about half a metre. */
const SIMPLIFY_WIDTH_M = 0.5;

const lengthOf = (line: readonly LngLat[]): number => alongOf(line).at(-1)!;

/**
 * For each run, the run and end that each of its ends runs on into: a gap into the straightest of
 * its paint and structure that ends there. An end runs on into one only.
 */
function neighboursOf(runs: readonly BridgeRun[]): [Step<number> | null, Step<number> | null][] {
  const ends = new Map<string, Step<number>[]>();
  const idAt = (k: number, end: End) => runs[k].connectors.at(end === 0 ? 0 : -1)!.id;
  for (const k of runs.keys())
    for (const end of [0, 1] as const)
      ends.set(idAt(k, end), [...(ends.get(idAt(k, end)) ?? []), [k, end]]);
  const measured = runs.map(({ line }) => ({ line, lengthM: lengthOf(line) }));
  const joins: { one: Step<number>; other: Step<number>; turn: number }[] = [];
  for (const [k, gap] of runs.entries()) {
    if (gap.flagged) continue;
    for (const end of [0, 1] as const)
      for (const other of ends.get(idAt(k, end))!) {
        const run = runs[other[0]];
        const isSame =
          run.paint === gap.paint && run.kind === gap.kind && run.structure === gap.structure;
        if (other[0] === k || !isSame) continue;
        const turn = turnDegrees([measured[k], end], [measured[other[0]], other[1]]);
        joins.push({ one: [k, end], other, turn });
      }
  }
  const next = runs.map((): [Step<number> | null, Step<number> | null] => [null, null]);
  for (const { one, other } of joins.sort((a, b) => a.turn - b.turn)) {
    if (next[one[0]][one[1]] || next[other[0]][other[1]]) continue;
    next[one[0]][one[1]] = other;
    next[other[0]][other[1]] = one;
  }
  return next;
}

const measuredLine = (line: readonly LngLat[]): [number, number, number][] => {
  const alongM = alongOf(line);
  return line.map(([lng, lat], i) => [lng, lat, alongM[i]]);
};

/** The runs as heights.py takes them; its docstring names the fields. */
export function requestRuns(runs: readonly BridgeRun[]): object[] {
  const next = neighboursOf(runs);
  const closedBy = closersOf(runs);
  return runs.map(
    ({ id, paint, kind, flagged, levels, connectors, crosses, atEdge, placed, ...run }, k) => ({
      ...{ id, paint, kind, flagged, levels, connectors, crosses, atEdge, placed },
      joined: !flagged && isJoinedGap(run.line),
      line: measuredLine(run.line),
      approaches: run.approaches.map(measuredLine),
      continues: flagged ? null : next[k],
      closedBy: closedBy[k]
    })
  );
}

/** A run with its heights. */
interface Part {
  run: BridgeRun;
  heights: RunHeights;
  /** Whether another deck goes on from each end. */
  isMet: [boolean, boolean];
}

/** A part the other way round. */
function turned({ run, heights, isMet }: Part): Part {
  const lengthM = lengthOf(run.line);
  const back = <T extends { alongM: number }>(list: readonly T[]): T[] =>
    list.map((x) => ({ ...x, alongM: lengthM - x.alongM })).reverse();
  const levels = run.levels.map(([, level], i): [number, number] => [
    i + 1 < run.levels.length ? lengthM - run.levels[i + 1][0] : 0,
    level
  ]);
  const swap = <T>([a, b]: [T, T]): [T, T] => [b, a];
  return {
    run: {
      ...run,
      id: run.id.replace(/#.*$/, '').split('+').reverse().join('+'),
      line: run.line.toReversed(),
      levels: levels.reverse(),
      connectors: back(run.connectors),
      crosses: back(run.crosses),
      approaches: swap(run.approaches),
      atEdge: swap(run.atEdge),
      approachAtEdge: swap(run.approachAtEdge),
      endsInside: swap(run.endsInside)
    },
    heights: {
      ...heights,
      stations: back(heights.stations).map((s) => ({ ...s, leftM: s.rightM, rightM: s.leftM })),
      approachTopM: swap(heights.approachTopM)
    },
    isMet: swap(isMet)
  };
}

/** The ways of a run, by its id; [] for one that is the basemap's alone. */
const waysOf = ({ id }: BridgeRun): string[] =>
  id[0] === 'w' ? id.replace(/#.*$/, '').split('+') : [];

/** Two parts as one, the second running on from the first. */
function joined(a: Part, b: Part): Part {
  const from = lengthOf(a.run.line);
  const past = <T extends { alongM: number }>(list: readonly T[]): T[] =>
    list.map((x) => ({ ...x, alongM: x.alongM + from }));
  const ways = [...waysOf(a.run), ...waysOf(b.run)].filter((way, i, all) => way !== all[i - 1]);
  const line = [...a.run.line, ...b.run.line.slice(1)];
  const [lng, lat] = pointAt(line, alongOf(line), lengthOf(line) / 2);
  return {
    run: {
      ...a.run,
      id: ways.length > 0 ? ways.join('+') : `b${lng.toFixed(5)},${lat.toFixed(5)}`,
      flagged: true,
      line,
      levels: [
        ...a.run.levels,
        ...b.run.levels.map(([m, level]): [number, number] => [m + from, level])
      ].filter(([, level], i, all) => level !== all[i - 1]?.[1]),
      connectors: [...a.run.connectors, ...past(b.run.connectors).slice(1)],
      crosses: [...a.run.crosses, ...past(b.run.crosses)],
      approaches: [a.run.approaches[0], b.run.approaches[1]],
      atEdge: [a.run.atEdge[0], b.run.atEdge[1]],
      approachAtEdge: [a.run.approachAtEdge[0], b.run.approachAtEdge[1]],
      endsInside: [a.run.endsInside[0], b.run.endsInside[1]]
    },
    heights: {
      ...a.heights,
      stations: [...a.heights.stations, ...past(b.heights.stations).slice(1)],
      onGround: a.heights.onGround && b.heights.onGround,
      approachTopM: [a.heights.approachTopM[0], b.heights.approachTopM[1]]
    },
    isMet: [a.isMet[0], b.isMet[1]]
  };
}

/** The parts with every gap merged into what lies either side of it. */
function mergeGaps(parts: readonly Part[]): Part[] {
  const next = neighboursOf(parts.map((p) => p.run));
  const chains = chainsOf([...parts.keys()], (k, end) => next[k][end]);
  return chains.map((chain) => {
    const parted = chain.map(([k, end]) => (end === 0 ? parts[k] : turned(parts[k])));
    if (parted.length === 1) return parted[0];
    const whole = parted.reduce(joined);
    return isFromLesserEnd(waysOf(whole.run), whole.run.line) ? whole : turned(whole);
  });
}

/** The stations at which a part steps on or off another's deck for long enough. */
function stepsOf({ stations }: RunHeights): { cutsM: number[]; isCarried: boolean[] } {
  const total = stations.at(-1)!.alongM;
  let stretches: { from: number; isOn: boolean }[] = [];
  for (const { alongM, on } of stations) {
    const isOn = on !== null;
    if (isOn === stretches.at(-1)?.isOn) continue;
    // A stretch on a deck starts and ends at a station of its own.
    const before = stations.findLast((s) => s.alongM < alongM);
    stretches.push({ from: isOn || !before ? alongM : before.alongM, isOn });
  }
  const lengthAt = (i: number) => (stretches[i + 1]?.from ?? total) - stretches[i].from;
  while (stretches.length > 1) {
    const lengths = stretches.map(({ isOn }, i) =>
      lengthAt(i) >= (isOn ? ON_DECK_M : OFF_DECK_M) ? Infinity : lengthAt(i)
    );
    const shortest = lengths.indexOf(Math.min(...lengths));
    if (lengths[shortest] === Infinity) break;
    stretches = stretches
      .map((s, i) => (i === shortest ? { ...s, isOn: !s.isOn } : s))
      .filter((s, i, all) => s.isOn !== all[i - 1]?.isOn);
    stretches[0].from = 0;
  }
  return {
    cutsM: stretches.slice(1).map((s) => s.from),
    isCarried: stretches.map((s) => s.isOn)
  };
}

type Station = DeckLine['stations'][number];

/** The stations and the line's own vertices, as few as keep the line, its heights and widths. */
function thinned(line: readonly LngLat[], stations: RunHeights['stations']): Station[] {
  const alongM = alongOf(line);
  const known = stations.map((s) => s.alongM);
  const at = [
    ...known,
    ...alongM.filter((m) => !known.some((k) => Math.abs(k - m) <= VERTEX_M))
  ].sort((a, b) => a - b);
  let next = 1;
  const all = at.map((m): Station => {
    while (next < known.length - 1 && known[next] < m) next++;
    const [a, b] = [stations[next - 1], stations[next]];
    const share = Math.min(1, Math.max(0, (m - a.alongM) / (b.alongM - a.alongM)));
    const between = (key: 'topM' | 'leftM' | 'rightM') => a[key] + share * (b[key] - a[key]);
    return [...pointAt(line, alongM, m), between('topM'), between('leftM'), between('rightM')];
  });
  const keep = new Set([0, all.length - 1]);
  const spans = [[0, all.length - 1]];
  for (let span = spans.pop(); span; span = spans.pop()) {
    const [first, last] = span;
    let worst = 1;
    let middle = -1;
    for (let i = first + 1; i < last; i++) {
      const share = (at[i] - at[first]) / (at[last] - at[first]);
      const [lng, lat, topM, leftM, rightM] = all[first].map(
        (v, k) => v + share * (all[last][k] - v)
      );
      const moved = Math.hypot(metresApart([lng, lat], [all[i][0], all[i][1]]), topM - all[i][2]);
      const wider = Math.max(Math.abs(leftM - all[i][3]), Math.abs(rightM - all[i][4]));
      const off = Math.max(moved / DECKS.simplifyM, wider / SIMPLIFY_WIDTH_M);
      if (off > worst) [worst, middle] = [off, i];
    }
    if (middle < 0) continue;
    keep.add(middle);
    spans.push([first, middle], [middle, last]);
  }
  const rounded = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
  return all
    .filter((_, i) => keep.has(i))
    .map(([lng, lat, topM, leftM, rightM]) => [
      ...([lng, lat, rounded(topM, 2)] as const),
      ...([rounded(leftM, 1), rounded(rightM, 1)] as const)
    ]);
}

/** The rule most of the stations follow. */
function ruleOf(stations: RunHeights['stations']): DeckRule {
  const count = (rule: DeckRule) => stations.filter((s) => s.rule === rule).length;
  return DECK_RULES.toSorted((a, b) => count(b) - count(a))[0];
}

/** The road past an end, at its stations. */
function approachOf(road: readonly LngLat[], topM: readonly number[]): DeckLine['approaches'][0] {
  const alongM = alongOf(road);
  return topM.map((top, i) => [
    ...pointAt(road, alongM, DECKS.stationM * (i + 1)),
    Math.round(top * 100) / 100
  ]);
}

/** The decks of the runs, in the order of their ids. */
export function deckLines(runs: readonly BridgeRun[], heights: readonly RunHeights[]): DeckLine[] {
  if (runs.length !== heights.length || runs.some((run, i) => run.id !== heights[i].id))
    throw new Error('decks: the heights are not those of the runs');
  const closers = closersOf(runs);
  const stands = (k: number) => heights[k].isBridge;
  const parts = mergeGaps(
    runs
      .map((run, i): Part => {
        const [start, end] = closers[i];
        return {
          run,
          heights: heights[i],
          isMet: [isClosed(start, stands), isClosed(end, stands)]
        };
      })
      .filter((p) => p.heights.isBridge)
  );

  const lines = parts.flatMap((part): DeckLine[] => {
    const { run } = part;
    const { cutsM, isCarried } = stepsOf(part.heights);
    const last = part.heights.stations.at(-1)!;
    const ends = [run.connectors[0].id, run.connectors.at(-1)!.id];
    const isSquare = (end: End): boolean =>
      ends[0] === ends[1] ||
      part.heights.stations.at(end === 0 ? 0 : -1)!.on !== null ||
      run.atEdge[end] ||
      run.endsInside[end] ||
      part.isMet[end];
    let fromM = 0;
    return cutRun(run, cutsM).map((cut, i, all): DeckLine => {
      const toM = i + 1 < all.length ? cutsM[i] : last.alongM;
      const stations = part.heights.stations
        .filter((s) => s.alongM >= fromM && s.alongM <= toM)
        .map((s) => ({ ...s, alongM: s.alongM - fromM }));
      fromM = toM;
      const square: [boolean, boolean] = [i > 0 || isSquare(0), i + 1 < all.length || isSquare(1)];
      const approach = (end: End) =>
        square[end] ? [] : approachOf(run.approaches[end], part.heights.approachTopM[end]);
      return {
        id: cut.id,
        structure: run.structure,
        paint: run.paint,
        slab: !isCarried[i] && !part.heights.onGround,
        rule: isCarried[i] ? 'carried' : ruleOf(stations.filter((s) => s.rule !== 'carried')),
        stations: thinned(cut.line, stations),
        approaches: [approach(0), approach(1)],
        square,
        approachAtEdge: cut.approachAtEdge
      };
    });
  });
  const inIds = lines
    .map((line, i) => ({ line, i }))
    .sort(
      (a, b) => inOrder(a.line.id.replace(/#.*$/, ''), b.line.id.replace(/#.*$/, '')) || a.i - b.i
    );
  return numberDecks(inIds.map(({ line }) => line));
}
