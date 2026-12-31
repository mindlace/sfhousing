// The two main cables, the hanging ropes and the stiffening truss under the upper road.
import { roadZ, SIZES, type NodeSpan } from './bay-bridge-west-sizes';
import type { BridgeBuilder, Pair, Point } from './parts';
import { between, heightOn } from './sized';
import { truss, type TrussNode } from './truss';

const SIDES = [1, -1] as const;
/** The north-west cable and the south-east one. */
export type Side = (typeof SIDES)[number];
const sideName = (side: Side): string => (side === 1 ? 'north-west' : 'south-east');

const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** Where the walls of W4 that hold the cables end, on each side of X 0. */
const wallEnd = (): number => SIZES.w4Walls.top[SIZES.w4Walls.top.length - 1][0];

/** The height of the cable's top at x: on land, on the parabola of its span or by a hood. */
function cableTop(x: number): number {
  if (x < SIZES.cableBend.x) {
    const { zero, by, slope, at } = SIZES.landCable.curve;
    return (by * (x - zero) + slope) * (x - zero) + at;
  }
  const { rows } = SIZES.cableIntoHood;
  if (x >= rows[0][0]) return heightOn(rows, x);
  const { W2, W3, W5, W6 } = SIZES.towers.x;
  const span = [W2, W3, 0, W5, W6].filter((end) => x > end).length;
  const { by, at, low } = SIZES.cableCurves.spans[span];
  return by * (x - at) ** 2 + low;
}

/** The height of a cable's centre at x, from end to end; straight where W4 hides it. */
export function cableCentreZ(x: number): number {
  const wall = wallEnd();
  const top =
    Math.abs(x) < wall
      ? between(cableTop(-wall), cableTop(wall), (x + wall) / (2 * wall))
      : cableTop(x);
  return top - SIZES.cableWidth.radius;
}

/** The X of the points of a cable: at W1, the towers, the walls and the hood, in equal steps. */
function cableStations(): number[] {
  const bend = SIZES.cableBend.x;
  const byHood = SIZES.cableIntoHood.rows.map(([x]) => x);
  const { W2, W3, W5, W6 } = SIZES.towers.x;
  const wall = wallEnd();
  const stretches: Pair[] = [
    [SIZES.landCableEnd.x, bend],
    [bend, W2],
    [W2, W3],
    [W3, -wall],
    [wall, W5],
    [W5, W6],
    [W6, byHood[0]]
  ];
  const steps = stretches.flatMap(([from, to]) => {
    const { step } = to > bend ? SIZES.cableStations : SIZES.landCableStations;
    const count = Math.ceil((to - from) / step);
    return range(0, count).map((i) => (i === count ? to : between(from, to, i / count)));
  });
  return [...new Set([...steps, ...byHood])];
}

/** From the San Francisco anchorage to the hood at Yerba Buena, in rising X. */
export function cableLine(side: Side): Point[] {
  const y = side * SIZES.cable.y;
  return cableStations().map((x): Point => [x, y, cableCentreZ(x)]);
}

/** The panel points of a span but its two ends, which have no rope. */
const inner = ({ first, panel, last }: NodeSpan): number[] =>
  range(1, last - 1).map((k) => first + panel * k);

export function ropeLines(): { side: Side; foot: Point; head: Point }[] {
  return SIDES.flatMap((side) => {
    const line = cableLine(side).map(([x, , z]): Pair => [x, z]);
    const y = side * SIZES.cable.y;
    return SIZES.trussNodes.spans.flatMap(inner).map((x) => {
      const foot: Point = [x, y, roadZ(x) - SIZES.trussTop.below];
      // on the line as it is drawn, not on the parabola
      const head: Point = [x, y, heightOn(line, x)];
      return { side, foot, head };
    });
  });
}

/** Where the chords of each span stop: short of the towers and of W4, and at the outer ends. */
function chordEnds(): Pair[] {
  const { fromTower, fromW4, west, east } = SIZES.trussEnds;
  const { W2, W3, W5, W6 } = SIZES.towers.x;
  return [
    [west, W2 - fromTower],
    [W2 + fromTower, W3 - fromTower],
    [W3 + fromTower, -fromW4],
    [fromW4, W5 - fromTower],
    [W5 + fromTower, W6 - fromTower],
    [W6 + fromTower, east]
  ];
}

/**
 * A span's nodes, with the end posts stood in by half their width, so that nothing reaches past
 * the chords' ends.
 */
function trussNodes(span: NodeSpan, [from, to]: Pair): TrussNode[] {
  const { post, meetBelow } = SIZES.trussWeb;
  const { below } = SIZES.trussTop;
  // the low nodes' diagonals meet a little over the bottom chord's middle
  const down = (meetBelow - below) / (SIZES.truss.bottomBelow - below);
  const low = (u: number): TrussNode => ({ u, top: false, down });
  return [
    low(from + post / 2),
    ...inner(span).map((u, i) => (i % 2 === 0 ? { u, top: true } : low(u))),
    low(to - post / 2)
  ];
}

/**
 * Where a span's chords have a point: where they bend (the road's points and the ends) and at
 * every fourth node, as the least width and faintness are worked out at the points. A node needs
 * none where they bend beside it: they are straight between the bends.
 */
function chordJoints(nodes: readonly TrussNode[], [from, to]: Pair): number[] {
  const bends = SIZES.road.rows.map(([x]) => x);
  const { nearBend } = SIZES.trussJoints;
  const joints = [
    ...nodes
      .filter(({ u }, i) => i % 4 === 0 && bends.every((x) => Math.abs(x - u) > nearBend))
      .map((n) => n.u),
    ...bends
  ].filter((x) => x > nodes[0].u && x < nodes[nodes.length - 1].u);
  return [from, ...[...new Set(joints)].sort((a, b) => a - b), to];
}

function stiffeningTruss(b: BridgeBuilder): void {
  const { y, across, bottomBelow, bottomDeep } = SIZES.truss;
  const { below, deep } = SIZES.trussTop;
  const { post, diagonal } = SIZES.trussWeb;
  const section = {
    chordAcrossM: across,
    topDeepM: deep,
    bottomDeepM: bottomDeep,
    webAcrossM: across,
    postM: post,
    diagonalM: diagonal
  };
  const ends = chordEnds();
  for (const side of SIDES)
    SIZES.trussNodes.spans.forEach((span, i) => {
      const nodes = trussNodes(span, ends[i]);
      truss(b, {
        nodes,
        topAt: (x) => [x, side * y, roadZ(x) - below],
        bottomAt: (x) => [x, side * y, roadZ(x) - bottomBelow],
        section,
        chordJoints: chordJoints(nodes, ends[i])
      });
    });
}

export function spans(b: BridgeBuilder): void {
  for (const side of SIDES) {
    b.part(`${sideName(side)} cable`, 'cable');
    b.tube(cableLine(side), SIZES.cableWidth.radius);
  }
  const { across } = SIZES.ropeWidth;
  for (const side of SIDES) {
    b.part(`${sideName(side)} ropes`, 'rope');
    for (const { foot, head } of ropeLines().filter((r) => r.side === side))
      b.bar([foot, head], across, across, [1, 0, 0]);
  }
  b.part('truss', 'truss');
  stiffeningTruss(b);
}
