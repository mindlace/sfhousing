// The two ends: the arch over Fort Point, the pylons and the cable housings.
import { roadZ, SIZES } from './golden-gate-sizes';
import { ALONG_BRIDGE, between, webBars } from './golden-gate-viaducts';
import type { BridgeBuilder, Pair, Point } from './parts';

const SIDES = [1, -1] as const;
const mirrored = ([near, far]: Pair, side: number): Pair => [side * near, side * far];
const both = (v: number): Pair => [-v, v];

/**
 * A block with its top so far under the road: from `from` at the foot, and `headFrom` at the
 * top, to `to`, with a joint wherever the road bends.
 */
function underRoad(
  b: BridgeBuilder,
  { from, headFrom, to }: { from: number; headFrom: number; to: number },
  y: Pair,
  foot: number,
  below: number
): void {
  const bends = SIZES.road.line.map(([u]) => u).filter((u) => u > headFrom && u < to);
  const ends = [...bends, to];
  const corners = ([u0, u1]: Pair, zAt: (u: number) => number): Point[] => [
    [u0, y[0], zAt(u0)],
    [u1, y[0], zAt(u1)],
    [u1, y[1], zAt(u1)],
    [u0, y[1], zAt(u0)]
  ];
  ends.forEach((end, i) => {
    const start = i === 0 ? headFrom : ends[i - 1];
    b.loft(
      corners([i === 0 ? from : start, end], () => foot),
      corners([start, end], (u) => roadZ(u) - below)
    );
  });
}

/** The four ribs of the arch and the struts between them. */
function arch(b: BridgeBuilder): void {
  const { v, across, firstU, panel, lowerTops, upperTops } = SIZES.arch;
  const { chordDeep, postAcross, postAlong, diagonalDeep, postsEndBelow } = SIZES.archMembers;
  const { postsFrom } = SIZES.archFeetUnseen;
  const endPosts = SIZES.archEndPosts;
  const { outer: outerBars, inner: innerBars } = SIZES.archEndBars;
  const panels = SIZES.archBars.arch.length;
  const crown = firstU + (panel * panels) / 2;
  const chord = (tops: readonly number[], y: number): Point[] =>
    [...tops, ...[...tops].reverse()].map((top, i): Point => [
      firstU + panel * i,
      y,
      top - chordDeep / 2
    ]);
  b.part('arch', 'brace');
  for (const side of SIDES)
    for (const rib of ['outer', 'inner'] as const) {
      const y = side * (rib === 'outer' ? v : SIZES.archInner.v);
      const [lower, upper] = [chord(lowerTops, y), chord(upperTops, y)];
      b.bar(lower, across, chordDeep);
      b.bar(upper, across, chordDeep);
      const post = (u: number, foot: number, along: number) => {
        const path: Point[] = [
          [u, y, foot],
          [u, y, roadZ(u) - postsEndBelow]
        ];
        b.bar(path, postAcross, along, ALONG_BRIDGE);
      };
      for (const [u, , z] of lower.slice(1, -1)) post(u, z, postAlong);
      webBars(b, upper, lower, SIZES.archBars.arch, across, diagonalDeep);
      // the ends, the north one the south one mirrored about the crown
      for (const end of [(u: number) => u, (u: number) => 2 * crown - u]) {
        const [from, to] = endPosts[rib].map(end);
        post((from + to) / 2, postsFrom, Math.abs(to - from));
        for (const bar of rib === 'outer' ? outerBars : [...outerBars, ...innerBars]) {
          const path = bar.map(([u, z]): Point => [end(u), y, z]);
          b.bar(path, across, diagonalDeep);
        }
      }
    }
  b.part('arch struts', 'truss');
  const { side } = SIZES.archStruts;
  const [west, east] = [v, -v].map((y) => [...chord(lowerTops, y), ...chord(upperTops, y)]);
  west.forEach((end, i) => b.bar([end, east[i]], side, side));
}

/** The road's truss over the arch, on the arch's nodes. */
function archTruss(b: BridgeBuilder): void {
  const { v, across, firstU, panel } = SIZES.arch;
  const { topBelow, bottomBelow } = SIZES.archTruss;
  const { deep } = SIZES.archTrussChord;
  const { postAlong, diagonalDeep } = SIZES.trussWeb;
  const bars = SIZES.archBars.truss;
  const chord = (y: number, below: number): Point[] =>
    Array.from({ length: bars.length + 1 }, (_, i): Point => {
      const u = firstU + panel * i;
      return [u, y, roadZ(u) - below - deep / 2];
    });
  b.part('arch truss', 'truss');
  for (const side of SIDES) {
    const [tops, bottoms] = [chord(side * v, topBelow), chord(side * v, bottomBelow)];
    b.bar(tops, across, deep);
    b.bar(bottoms, across, deep);
    tops.forEach((top, i) => b.bar([bottoms[i], top], across, postAlong, ALONG_BRIDGE));
    webBars(b, tops, bottoms, bars, across, diagonalDeep);
  }
  // the inner ribs' posts end in these
  const { side } = SIZES.archStruts;
  const east = chord(-v, bottomBelow);
  chord(v, bottomBelow).forEach((end, i) => b.bar([end, east[i]], side, side));
}

type SouthPylon = typeof SIZES.pylonS1 | typeof SIZES.pylonS2;

/** The three stepped tops of a south pylon's shafts, on what ends at z0. */
function southTops(b: BridgeBuilder, { u, low, middle, high }: SouthPylon, z0: number): void {
  const { outerV, inset } = SIZES.pylonSouthMiddleBlock;
  for (const side of SIDES) {
    b.box(u, mirrored(low.v, side), [z0, low.top]);
    b.box([u[0] + inset, u[1] - inset], mirrored([middle.innerV, outerV], side), [z0, middle.top]);
    b.box(high.u, mirrored(high.v, side), [z0, high.top]);
  }
}

function southPylons(b: BridgeBuilder): void {
  const { under, ground } = SIZES.landFeet;
  const { s1, s2 } = SIZES.pylonSouthMiddle;
  const { along, outerV: ledgeV, top: ledgeTop } = SIZES.archFeet;
  const { innerV: ledgeInnerV, innerRib } = SIZES.archFeetUnseen;
  /** What the arch's four ribs stand on, against a pylon. */
  const ledges = (u: Pair, foot: number, top: number) => {
    for (const side of SIDES)
      for (const y of [[ledgeInnerV, ledgeV] as Pair, innerRib])
        b.box(u, mirrored(y, side), [foot, top]);
  };
  // a shaft's outer face leans in one straight line from its foot to its top
  const outerAt = ({ outer }: SouthPylon, z: number): number =>
    between(outer.v[0], outer.v[1], (z - outer.z[0]) / (outer.z[1] - outer.z[0]));

  const first = SIZES.pylonS1;
  const firstFoot = ground.s1 - under;
  b.part('pylon S1', 'solid');
  b.taper(
    { x: first.u, y: both(outerAt(first, firstFoot)) },
    firstFoot,
    { x: first.u, y: both(outerAt(first, s1.closedTo)) },
    s1.closedTo
  );
  southTops(b, first, s1.closedTo);
  ledges([first.u[1], first.u[1] + along], firstFoot, SIZES.archFeetTop.s1);

  const second = SIZES.pylonS2;
  const secondFoot = ground.s2 - under;
  b.part('pylon S2', 'solid');
  for (const side of SIDES) {
    const shaft = (z: number) => ({
      x: second.u,
      y: mirrored([second.openV, outerAt(second, z)], side)
    });
    b.taper(shaft(secondFoot), secondFoot, shaft(s2.closedTo), s2.closedTo);
  }
  b.box(second.u, both(second.openV), [s2.openTo, s2.closedTo]);
  southTops(b, second, s2.closedTo);
  ledges([second.u[0] - along, second.u[0]], secondFoot, ledgeTop);

  // the stiffening truss ends short of the middle block, which its top chord runs on to
  const { v, topBelow, chordAcross, topDeep } = SIZES.truss;
  b.part('truss ends at S2', 'truss');
  for (const side of SIDES) {
    const path = [-SIZES.trussEnds.southPylon, SIZES.trussIntoS2.toU].map((u): Point => [
      u,
      side * v,
      roadZ(u) - topBelow
    ]);
    b.bar(path, chordAcross, topDeep);
  }
}

function northPylons(b: BridgeBuilder): void {
  const { under, ground } = SIZES.landFeet;
  const inner = SIZES.pylonNorthInner;
  const n1 = SIZES.pylonN1;
  b.part('pylon N1', 'solid');
  b.box(n1.u, both(n1.lowerV), [ground.n1 - under, n1.lowerTop]);
  b.box(n1.u, both(SIZES.pylonN1Middle.v), [n1.lowerTop, SIZES.pylonN1Middle.top]);
  for (const side of SIDES) {
    b.box(n1.u, mirrored(n1.v, side), [n1.lowerTop, n1.tops[0]]);
    b.box(inner.n1.u, mirrored(inner.n1.v, side), n1.tops);
  }
  const n2 = SIZES.pylonN2;
  const seat = SIZES.pylonN2Seat;
  const foot = ground.n2 - under;
  b.part('pylon N2', 'solid');
  for (const side of SIDES) {
    b.box(n2.u, mirrored(n2.v, side), [foot, n2.tops[0]]);
    b.box(inner.n2.u, mirrored(inner.n2.v, side), n2.tops);
  }
  b.box(n2.u, both(n2.v[0]), [foot, seat.wallTop]);
  b.box([n2.u[0], seat.toU], both(seat.v), [foot, seat.top]);
}

function housings(b: BridgeBuilder): void {
  const { under, ground } = SIZES.landFeet;
  const south = SIZES.southHousing;
  const southFoot = ground.southHousing - under;
  const { top: roof } = SIZES.southHousingRoof;
  b.part('south housing', 'solid');
  b.box([south.stepU, south.u[1]], [south.eastV, south.westV], [southFoot, roof]);
  const stepped = (v: number) => ({
    x: [south.u[0], south.stepU] as Pair,
    y: [south.eastV, v] as Pair
  });
  b.taper(stepped(south.stepped.foot), southFoot, stepped(south.stepped.top), roof);
  // the blocks against S1: level, then rising to it
  const { v, tops } = SIZES.southHousingBlocks;
  for (const side of SIDES)
    tops.slice(1).forEach(([to, toTop], i) => {
      const [from, fromTop] = tops[i];
      const [near, far] = mirrored(v, side);
      const corners = (z0: number, z1: number): Point[] => [
        [from, near, z0],
        [to, near, z1],
        [to, far, z1],
        [from, far, z0]
      ];
      b.loft(corners(roof, roof), corners(fromTop, toTop));
    });

  const north = SIZES.northHousing;
  const northFoot = ground.northHousing - under;
  const { below } = SIZES.northHousingTop;
  const [[u0, z0], [u1, z1]] = north.face;
  const faceAt = (z: number): number => between(u0, u1, (z - z0) / (z1 - z0));
  // where the leaning face meets the top, which falls a little as the face goes back
  let headFrom = u1;
  for (let i = 0; i < 5; i++) headFrom = faceAt(roadZ(headFrom) - below);
  b.part('north housing', 'solid');
  underRoad(
    b,
    { from: faceAt(northFoot), headFrom, to: north.toU },
    both(north.v),
    northFoot,
    below
  );
  b.box([north.ledge.fromU, north.toU], both(north.ledge.v), [northFoot, north.ledge.top]);

  const { v: face } = SIZES.northWalls;
  const { thick, into } = SIZES.northWallsUnseen;
  const { below: wallBelow } = SIZES.northWallsTop;
  const n1 = SIZES.pylonN1;
  b.part('north walls', 'solid');
  for (const side of SIDES) {
    const foot = (side > 0 ? ground.northWalls.west : ground.northWalls.east) - under;
    const from = n1.u[1] - into;
    underRoad(
      b,
      { from, headFrom: from, to: headFrom + into },
      mirrored([face - thick, face], side),
      foot,
      wallBelow
    );
    // N1's shafts stand a little farther out: this fills the slit beside them
    b.box([from, n1.u[1] - into / 10], mirrored([face, n1.v[0] + into / 10], side), [
      n1.lowerTop - into,
      roadZ(n1.u[1]) - wallBelow
    ]);
  }
}

export function ends(b: BridgeBuilder): void {
  arch(b);
  archTruss(b);
  southPylons(b);
  northPylons(b);
  housings(b);
}
