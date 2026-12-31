// The two ends: the arch over Fort Point, the pylons and the cable housings.
import { roadZ, SIZES } from './golden-gate-sizes';
import { ALONG_BRIDGE, webBars } from './golden-gate-viaducts';
import type { BridgeBuilder, Pair, Point } from './parts';
import { between } from './sized';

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

/** A shaft's outer face leans in one straight line from its foot to its top. */
const outerAt = ({ outer }: SouthPylon, z: number): number =>
  between(outer.v[0], outer.v[1], (z - outer.z[0]) / (outer.z[1] - outer.z[0]));

const aside = ([near, far]: Pair, side: number): Pair => {
  const { v } = SIZES.pylonSouthAxis;
  return [side * near + v, side * far + v];
};

/**
 * A south pylon from the feet of its slots up: what lies behind the notches, `closedTo` where the
 * shafts part, the outer faces with the notches cut in, and the three stepped tops.
 */
function southTops(b: BridgeBuilder, pylon: SouthPylon, closedTo: number): void {
  const { u, low, middle, high, notchFoot, slotFoot } = pylon;
  const { inset } = SIZES.pylonSouthMiddleBlock;
  const { notch, slot } = SIZES.pylonSouthNotches;
  const mid = (u[0] + u[1]) / 2;
  const [, back] = high.v;
  b.box(u, aside([-back, back], 1), [slotFoot[0], closedTo]);
  for (const side of SIDES) {
    const face = (z: number): Pair => aside([low.innerV, outerAt(pylon, z)], side);
    /** The outer face over `x`, up to `to`. */
    const strip = (x: Pair, to: number) =>
      b.taper({ x, y: face(slotFoot[0]) }, slotFoot[0], { x, y: face(to) }, to);
    /** What slopes in from the outer face to the back of a notch. */
    const sill = (x: Pair, [from, to]: Pair) =>
      b.taper({ x, y: face(from) }, from, { x, y: aside([low.innerV, back], side) }, to);
    for (const end of [-1, 1]) {
      const beside: Pair = [mid + end * slot, mid + end * notch];
      strip([mid + end * notch, end < 0 ? u[0] : u[1]], low.top);
      strip(beside, notchFoot[0]);
      sill(beside, notchFoot);
    }
    sill([mid - slot, mid + slot], slotFoot);
    b.box([u[0] + inset, u[1] - inset], aside([middle.innerV, back - 1], side), [
      closedTo,
      middle.top
    ]);
    b.box(high.u, aside(high.v, side), [closedTo, high.top]);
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

  const first = SIZES.pylonS1;
  const firstFoot = ground.s1 - under;
  b.part('pylon S1', 'solid');
  const across = (z: number): { x: Pair; y: Pair } => {
    const outer = outerAt(first, z);
    return { x: first.u, y: aside([-outer, outer], 1) };
  };
  const [firstSlots] = first.slotFoot;
  b.taper(across(firstFoot), firstFoot, across(firstSlots), firstSlots);
  southTops(b, first, s1.closedTo);
  ledges([first.u[1], first.u[1] + along], firstFoot, SIZES.archFeetTop.s1);

  const second = SIZES.pylonS2;
  const secondFoot = ground.s2 - under;
  const [secondSlots] = second.slotFoot;
  b.part('pylon S2', 'solid');
  for (const side of SIDES) {
    const shaft = (z: number) => ({
      x: second.u,
      y: aside([second.openV, outerAt(second, z)], side)
    });
    b.taper(shaft(secondFoot), secondFoot, shaft(secondSlots), secondSlots);
  }
  b.box(second.u, aside([-second.openV, second.openV], 1), [s2.openTo, secondSlots]);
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

type NorthPylon = typeof SIZES.pylonN1 | typeof SIZES.pylonN2;

/** The top of a north pylon's shaft: a block, four corners round it and the feet between them. */
function northTop(b: BridgeBuilder, pylon: NorthPylon, side: number, z0: number): void {
  const { u, v, corners, block, feet, middleHalf } = pylon;
  const [near, far] = v;
  const inner: Pair = [near, near + corners.inner];
  const outer: Pair = [far - corners.outer, far];
  const south: Pair = [u[0], u[0] + corners.along];
  const north: Pair = [u[1] - corners.along, u[1]];
  for (const x of [south, north])
    for (const y of [inner, outer]) b.box(x, mirrored(y, side), [z0, corners.top]);
  b.box(block.u, mirrored(block.v, side), [z0, block.top]);
  /** Up to z[0] and sloping in from there to z[1], over a rectangle that ends as another. */
  const sill = (foot: { x: Pair; y: Pair }, head: { x: Pair; y: Pair }, z: Pair) => {
    const [low, high] = [foot, head].map(({ x, y }) => ({ x, y: mirrored(y, side) }));
    b.box(low.x, low.y, [z0, z[0]]);
    b.taper(low, z[0], high, z[1]);
  };
  const mid = (u[0] + u[1]) / 2;
  const middle: Pair = [mid - middleHalf, mid + middleHalf];
  const whole: Pair = [south[1], north[0]];
  const faces = (x: Pair, y: Pair, z: Pair) => sill({ x, y }, { x, y: block.v }, z);
  faces([whole[0], middle[0]], [block.v[0], far], feet.outer);
  faces([middle[1], whole[1]], [block.v[0], far], feet.outer);
  faces(middle, [block.v[0], far], feet.middle);
  faces(whole, [near, block.v[1]], feet.inner);
  sill({ x: u, y: [inner[1], outer[0]] }, { x: block.u, y: [inner[1], outer[0]] }, feet.ends);
}

function northPylons(b: BridgeBuilder): void {
  const { under, ground } = SIZES.landFeet;
  const n1 = SIZES.pylonN1;
  const [ledgeFoot, ledgeTop] = n1.ledge;
  b.part('pylon N1', 'solid');
  b.box(n1.u, both(n1.lowerV), [ground.n1 - under, ledgeFoot]);
  b.taper({ x: n1.u, y: both(n1.lowerV) }, ledgeFoot, { x: n1.u, y: both(n1.v[1]) }, ledgeTop);
  b.box(n1.u, both(SIZES.pylonN1Middle.v), [ledgeTop, SIZES.pylonN1Middle.top]);
  for (const side of SIDES) northTop(b, n1, side, ledgeTop);
  const n2 = SIZES.pylonN2;
  const [seat, wall] = [SIZES.pylonN2Seat, SIZES.pylonN2Wall];
  const foot = ground.n2 - under;
  const {
    z: [leanFrom, leanTo],
    outerV
  } = n2.foot;
  b.part('pylon N2', 'solid');
  for (const side of SIDES) {
    const shaft = (outer: number) => ({ x: n2.u, y: mirrored([n2.v[0], outer], side) });
    b.box(n2.u, mirrored([n2.v[0], outerV], side), [foot, leanFrom]);
    b.taper(shaft(outerV), leanFrom, shaft(n2.v[1]), leanTo);
    northTop(b, n2, side, leanTo);
  }
  b.box([n2.u[0], wall.toU], both(n2.v[0]), [foot, wall.top]);
  b.box([n2.u[0], seat.toU], both(seat.v), [foot, seat.top]);
}

function housings(b: BridgeBuilder): void {
  const { under, ground } = SIZES.landFeet;
  const { west, east, stepped } = SIZES.southHousing;
  const southFoot = ground.southHousing - under;
  const { top: roof } = SIZES.southHousingRoof;
  b.part('south housing', 'solid');
  // a joint of either side is one of both
  const beside = (line: readonly Pair[], u: number): Pair => {
    const next = Math.max(
      1,
      line.findIndex(([at]) => at >= u)
    );
    const [[u0, v0], [u1, v1]] = [line[next - 1], line[next]];
    return [u, between(v0, v1, (u - u0) / (u1 - u0))];
  };
  const joints = (from: number, to: number): number[] =>
    [...new Set([from, ...[...west, ...east].map(([u]) => u), to])]
      .filter((u) => u >= from && u <= to)
      .sort((p, q) => p - q);
  const eastSide = (us: readonly number[]): Pair[] => us.map((u) => beside(east, u)).reverse();
  const [from, to] = [west[0][0], west[west.length - 1][0]];
  const along = joints(from, to);
  b.prism([...along.map((u) => beside(west, u)), ...eastSide(along)], southFoot, roof);
  // the block that steps out: its ends and its west side lean, from the foot to the roof
  const steppedAt = (z: number): Point[] => {
    const at = ([low, high]: Pair) =>
      between(low, high, (z - stepped.z[0]) / (stepped.z[1] - stepped.z[0]));
    const [south, north, v] = [at(stepped.south), at(stepped.north), at(stepped.westV)];
    const us = joints(east[0][0], from);
    return [[south, v], [north, v], ...eastSide(us)].map(([u, y]): Point => [u, y, z]);
  };
  b.loft(steppedAt(southFoot), steppedAt(roof));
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
  const { fromU, fromZ, v: ledgeV, top: ledgeTop } = north.ledge;
  const ledge = (z: number): { x: Pair; y: Pair } => {
    const start = between(fromU[0], fromU[1], (z - fromZ[0]) / (fromZ[1] - fromZ[0]));
    return { x: [start, north.toU], y: both(ledgeV) };
  };
  b.taper(ledge(northFoot), northFoot, ledge(ledgeTop), ledgeTop);

  const { v: face } = SIZES.northWalls;
  const { thick, into, slitInto } = SIZES.northWallsUnseen;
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
    b.box([from, n1.u[1] - slitInto], mirrored([face, n1.v[0] + slitInto], side), [
      n1.ledge[1] - into,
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
