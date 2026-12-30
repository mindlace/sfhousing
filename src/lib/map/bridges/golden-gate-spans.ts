// The two main cables, the groups of hanging ropes and the stiffening truss under the road.
import { roadZ, SIZES } from './golden-gate-sizes';
import type { BridgeBuilder, Point } from './parts';
import { truss, type TrussNode, type TrussSection } from './truss';

const SIDES = [1, -1] as const;
type Side = (typeof SIDES)[number];
const sideName = (side: Side): string => (side === 1 ? 'west' : 'east');
const range = (from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** The height of a cable's centre at u, between the two pylons: |u| <= 981. */
export function cableCentreZ(u: number): number {
  const { main, south, north } = SIZES.cableCurve;
  const at = SIZES.towers.u;
  const poly = (terms: readonly number[], x: number): number =>
    terms.reduce((sum, term, power) => sum + term * x ** power, 0);
  const top = Math.abs(u) <= at ? poly(main, u / at) : poly(u < 0 ? south : north, u);
  return top - SIZES.cableWidth.radius;
}

/** The cable's centre line, south to north, side +1 west or -1 east. */
export function cableLine(side: Side): Point[] {
  const at = SIZES.towers.u;
  const { spacing, mainLast } = SIZES.ropes;
  const { sideSteps } = SIZES.cableStations;
  const { pylonU, south, north } = SIZES.cableEnds;
  const sideSpan = range(1, sideSteps).map((i) => at + ((pylonU - at) * i) / sideSteps);
  const stations = [
    ...sideSpan.map((u) => -u).reverse(),
    -at,
    ...range(-mainLast, mainLast).map((i) => spacing * i),
    at,
    ...sideSpan
  ];
  // under the deck it runs straight, and on in that line into its housing
  const into = ([[u0, z0], [u1, z1]]: typeof south, u: number): [number, number] => [
    u,
    z0 + ((z1 - z0) * (u - u0)) / (u1 - u0)
  ];
  const nodes: (readonly [number, number])[] = [
    into(south, SIZES.cableHousingEnds.south),
    south[0],
    ...stations.map((u): [number, number] => [u, cableCentreZ(u)]),
    north[0],
    into(north, SIZES.cableHousingEnds.north)
  ];
  return nodes.map(([u, z]): Point => [u, side * SIZES.cable.v, z]);
}

/** Where the groups of hanging ropes are, south to north. */
function ropeUs(): number[] {
  const { spacing, offset, mainLast, sideFirst, sideSpacing, sideCount } = SIZES.ropes;
  const sideSpan = range(0, sideCount - 1).map((i) => sideFirst + sideSpacing * i);
  return [
    ...sideSpan.map((u) => -u).reverse(),
    ...range(-mainLast, mainLast).map((i) => spacing * i + offset),
    ...sideSpan
  ];
}

export function ropeLines(): { side: Side; foot: Point; head: Point }[] {
  return SIDES.flatMap((side) =>
    ropeUs().map((u) => {
      const y = side * SIZES.cable.v;
      const foot: Point = [u, y, roadZ(u) - SIZES.ropeFoot.below];
      const head: Point = [u, y, cableCentreZ(u)];
      return { side, foot, head };
    })
  );
}

/**
 * The panel points of the main span and of the south and north side spans. The panel at an end is
 * a short one: its diagonal keeps the slope of the others and meets the end post on the way down.
 */
function trussNodes(): { main: TrussNode[]; south: TrussNode[]; north: TrussNode[] } {
  const { mainSpacing, offset, mainLast, sideFirst, sideSpacing, sideLast } = SIZES.trussNodes;
  const { main: mainEnd, sideTower, southPylon, northPylon } = SIZES.trussEnds;
  const end = (u: number, last: number, spacing: number): TrussNode => ({
    u,
    top: false,
    down: Math.abs(u - last) / spacing
  });
  const node = (u: number, k: number): TrussNode => ({ u, top: k % 2 === 0 });
  const main = [
    end(-mainEnd, -mainSpacing * mainLast + offset, mainSpacing),
    ...range(-mainLast, mainLast).map((k) => node(mainSpacing * k + offset, k)),
    end(mainEnd, mainSpacing * mainLast + offset, mainSpacing)
  ];
  const sideSpan = (pylon: number): TrussNode[] => [
    end(sideTower, sideFirst, sideSpacing),
    ...range(0, sideLast).map((k) => node(sideFirst + sideSpacing * k, k)),
    end(pylon, sideFirst + sideSpacing * sideLast, sideSpacing)
  ];
  const south = sideSpan(southPylon)
    .reverse()
    .map((n) => ({ ...n, u: -n.u }));
  return { main, south, north: sideSpan(northPylon) };
}

/**
 * Where a span's chords have a point: where they bend (the road's points, the ends, `also`) and
 * at every fourth node, as the least width and faintness are worked out at the points.
 */
function chordJoints(nodes: readonly TrussNode[], also: readonly number[]): number[] {
  const [first, last] = [nodes[0].u, nodes[nodes.length - 1].u];
  const joints = [
    ...nodes.filter((_, i) => i % 4 === 0).map((n) => n.u),
    ...SIZES.road.line.map(([u]) => u).filter((u) => u > first && u < last),
    ...also,
    last
  ];
  return [...new Set(joints)].sort((a, b) => a - b);
}

/** The u of the two nodes between which the west top chord reaches out. */
function westStep(): number[] {
  const { fromNode, toNode } = SIZES.trussWestOut;
  const { mainSpacing, offset } = SIZES.trussNodes;
  return [fromNode, toNode].map((k) => mainSpacing * k + offset);
}

/** The west top chord of the main span: three bars, the middle one reaching out under the walk. */
function westTopChord(
  b: BridgeBuilder,
  tops: readonly Point[],
  { chordAcrossM, topDeepM }: TrussSection
): void {
  const [from, to] = westStep().map((u) => tops.findIndex(([x]) => x === u));
  const { outer } = SIZES.trussWestOut;
  const inner = SIZES.truss.v - chordAcrossM / 2;
  const wide = tops.slice(from, to + 1).map(([x, , z]): Point => [x, (inner + outer) / 2, z]);
  b.bar(tops.slice(0, from + 1), chordAcrossM, topDeepM);
  b.bar(wide, outer - inner, topDeepM);
  b.bar(tops.slice(to), chordAcrossM, topDeepM);
}

function stiffeningTruss(b: BridgeBuilder): void {
  const { v, topBelow, bottomBelow, chordAcross, topDeep, bottomDeep } = SIZES.truss;
  const { postAlong, diagonalDeep, across } = SIZES.trussWeb;
  const section: TrussSection = {
    chordAcrossM: chordAcross,
    topDeepM: topDeep,
    bottomDeepM: bottomDeep,
    webAcrossM: across,
    postM: postAlong,
    diagonalM: diagonalDeep
  };
  const { main, south, north } = trussNodes();
  for (const side of SIDES)
    for (const nodes of [south, main, north])
      truss(b, {
        nodes,
        topAt: (u) => [u, side * v, roadZ(u) - topBelow],
        bottomAt: (u) => [u, side * v, roadZ(u) - bottomBelow],
        section,
        chordJoints: chordJoints(nodes, nodes === main ? westStep() : []),
        topChord:
          side === 1 && nodes === main ? (tops) => westTopChord(b, tops, section) : undefined
      });
}

export function spans(b: BridgeBuilder): void {
  for (const side of SIDES) {
    b.part(`${sideName(side)} cable`, 'cable');
    b.tube(cableLine(side), SIZES.cableWidth.radius);
  }
  for (const side of SIDES) {
    b.part(`${sideName(side)} ropes`, 'rope');
    const { across } = SIZES.ropeWidth;
    for (const { foot, head } of ropeLines().filter((r) => r.side === side))
      b.bar([foot, head], across, across, [1, 0, 0]);
  }
  b.part('truss', 'truss');
  stiffeningTruss(b);
}
