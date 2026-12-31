// The two ends: pier W1, the land trusses on their steel tower and the San Francisco anchorage;
// the Yerba Buena anchorage with the hoods the cables end in.
import { roadZ, SIZES, type NodeSpan, type PierRow } from './bay-bridge-west-sizes';
import type { BridgeBuilder, Pair, Point } from './parts';
import { between } from './sized';
import { truss, type TrussNode } from './truss';

const SIDES = [1, -1] as const;
const both = (half: number): Pair => [-half, half];
const about = (x: number, half: number): Pair => [x - half, x + half];
const mirrored = ([near, far]: Pair, side: number): Pair => [side * near, side * far];
const middleOf = ([a, b]: Pair): number => (a + b) / 2;
const at = (outline: readonly Pair[], z: number): Point[] =>
  outline.map(([x, y]): Point => [x, y, z]);

/** On the line through two rows (a, b), past them too: b at a. */
const onLine = ([[a0, b0], [a1, b1]]: readonly [Pair, Pair], a: number): number =>
  between(b0, b1, (a - a0) / (a1 - a0));

const corners = ([x0, x1]: Pair, [y0, y1]: Pair): Pair[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];

/** A block, level below, whose top runs from `topAt` one end along X to `topAt` the other. */
function sloped(
  b: BridgeBuilder,
  x: Pair,
  y: Pair,
  foot: number,
  topAt: (x: number) => number
): void {
  const outline = corners(x, y);
  b.loft(
    at(outline, foot),
    outline.map(([u, v]): Point => [u, v, topAt(u)])
  );
}

/** A block with a slope along X on its top, a piece from each of the rows (X, z) to the next. */
function ridge(b: BridgeBuilder, y: Pair, foot: number, top: readonly Pair[]): void {
  top.slice(1).forEach((to, i) => {
    const from = top[i];
    sloped(b, [from[0], to[0]], y, foot, (x) => onLine([from, to], x));
  });
}

/** Half of W1 at a height: the main block and, where they are, its wings. */
function shaftOutline({ z, main, outer, wings, wingOuter }: PierRow, side: number): Point[] {
  const inner = SIZES.w1Inside.y;
  const outline: Pair[] = [
    [wings[0], inner],
    [wings[1], inner],
    [wings[1], wingOuter[1]],
    [main[1], wingOuter[1]],
    [main[1], outer],
    [main[0], outer],
    [main[0], wingOuter[0]],
    [wings[0], wingOuter[0]]
  ];
  return outline.map(([x, y]): Point => [x, side * y, z]);
}

function pierW1(b: BridgeBuilder): void {
  const { tiers, eastWingTop, head, top } = SIZES.w1;
  const inner = SIZES.w1Inside.y;
  const ground = SIZES.landFeet.w1;
  const wall = SIZES.w1Wall;
  const { y: into, beamTop } = SIZES.w1WallEnds;
  const { side: post, z: postZ, strut } = SIZES.w1Bent;
  const [, wingHead] = tiers[tiers.length - 1];
  b.part('W1', 'solid');
  for (const side of SIDES) {
    tiers.forEach(([low, high], i) =>
      b.loft(shaftOutline(i ? low : { ...low, z: ground }, side), shaftOutline(high, side))
    );
    b.box(
      [middleOf(wingHead.main), wingHead.wings[1]],
      mirrored([inner, wingHead.wingOuter[1]], side),
      [wingHead.z, eastWingTop]
    );
    b.box(head.x, mirrored([inner, head.outerY], side), [wingHead.z, head.top]);
    b.box(top.x, mirrored([SIZES.w1TopInside.y, top.outerY], side), [head.top, top.top]);
    b.box(about(SIZES.cableBend.x, post / 2), about(side * SIZES.cable.y, post / 2), postZ);
    const { y, top: saddle } = SIZES.w1Saddle;
    ridge(b, mirrored(y, side), SIZES.w1SaddleFoot.z, saddle);
  }
  b.box(about(wall.x, wall.low.half), both(into), [ground, wall.low.top]);
  b.box(about(wall.x, wall.half), both(into), [wall.low.top, wall.beam.foot]);
  b.box(about(wall.x, wall.beam.half), both(into), [wall.beam.foot, beamTop]);
  b.box(about(SIZES.cableBend.x, SIZES.w1Strut.half), both(SIZES.cable.y), strut);
}

function landTruss(b: BridgeBuilder): void {
  const { y, top, bottom, webAcross, diagonal } = SIZES.landTruss;
  const { west, over, east } = SIZES.landTrussNodes;
  const [from, to] = SIZES.landTrussEnds.x;
  const nodesOf = ({ first, panel, last }: NodeSpan): TrussNode[] =>
    Array.from({ length: last + 1 }, (_, k) => ({ u: first + panel * k, top: k % 2 === 1 }));
  const nodes = [...nodesOf(west), ...over.map((u) => ({ u, top: true })), ...nodesOf(east)];
  // as the main truss's: where the road bends and at every fourth node
  const joints = [
    ...nodes.filter((_, i) => i % 4 === 0).map((n) => n.u),
    ...SIZES.road.rows.map(([x]) => x)
  ].filter((x) => x > nodes[0].u && x < nodes[nodes.length - 1].u);
  b.part('land truss', 'truss');
  for (const side of SIDES) {
    const line =
      (v: Pair) =>
      (x: number): Point => [x, side * middleOf(y), roadZ(x) + middleOf(v)];
    truss(b, {
      nodes,
      topAt: line(top),
      bottomAt: line(bottom),
      section: {
        chordAcrossM: y[1] - y[0],
        topDeepM: top[1] - top[0],
        bottomDeepM: bottom[1] - bottom[0],
        webAcrossM: webAcross,
        postM: SIZES.landTrussPosts.along,
        diagonalM: diagonal
      },
      chordJoints: [from, ...[...new Set(joints)].sort((p, q) => p - q), to]
    });
    // the X between the two high nodes
    for (const [high, low] of [over, [over[1], over[0]] as const])
      b.bar([line(top)(high), line(bottom)(low)], webAcross, diagonal);
  }
}

function steelTower(b: BridgeBuilder): void {
  const { legs, y, shoe, footing, strutAlong, bar } = SIZES.steelTower;
  const { deep: strutDeep, upperTop, upperAlong } = SIZES.steelTowerStruts;
  const unseen = SIZES.steelTowerUnseen;
  const end = SIZES.steelTowerBarEnds.y;
  const names = ['A', 'B'] as const;
  b.part('steel tower', 'solid');
  for (const name of names) {
    const { x, shoeTop, footingTop } = legs[name];
    const middle = middleOf(x);
    const chord = (at: number): number =>
      roadZ(at) + SIZES.landTruss.bottom[0] + SIZES.steelTowerHeads.into;
    for (const side of SIDES) {
      b.box(about(middle, footing.half), mirrored(footing.y, side), [
        SIZES.landFeet.steelTower,
        footingTop
      ]);
      b.box(about(middle, shoe.half), mirrored(shoe.y, side), [footingTop, shoeTop]);
      sloped(b, x, mirrored(y, side), shoeTop, chord);
    }
  }
  b.part('steel tower bracing', 'brace');
  for (const name of names) {
    const { x, strutTop, bars } = legs[name];
    const middle = middleOf(x);
    const strut = (top: number, along: number) =>
      b.bar(
        both(end).map((v): Point => [middle, v, top - strutDeep / 2]),
        along,
        strutDeep
      );
    strut(strutTop, strutAlong);
    strut(upperTop[name], upperAlong);
    const rise = (unseen.top[name] - bars.middle) / unseen.y;
    /** From a bar's top down to its middle line. */
    const under = (slope: number): number => (bar.deep / 2) * Math.hypot(1, slope);
    for (const side of SIDES)
      b.bar(
        [
          [middle, side * end, bars.middle - bars.slope * end - under(bars.slope)],
          [middle, 0, bars.middle - under(bars.slope)],
          [middle, -side * end, bars.middle + rise * end - under(rise)]
        ],
        bar.along,
        bar.deep
      );
  }
  const { x: ends, bars, y: across, deep } = SIZES.steelTowerSides;
  const plate = SIZES.steelTowerPlate;
  for (const side of SIDES) {
    for (const heights of bars)
      b.bar(
        ends.map((x, i): Point => [x, side * middleOf(across), heights[i]]),
        across[1] - across[0],
        deep
      );
    b.box(plate.x, mirrored(plate.y, side), plate.z);
  }
}

/** A half of the rear block, from its rear to where the main part begins, notched at both ends. */
function rearSide(y: number, side: number): Pair[] {
  const { x, notch } = SIZES.sfBody;
  const back = side * (y - notch.deep);
  return [
    [x.rear, back],
    [notch.x[0], back],
    [notch.x[0], side * y],
    [notch.x[1], side * y],
    [notch.x[1], back],
    [x.step, back]
  ];
}

/** Up to the lower road: the stepped body and the two buttresses. */
function sanFranciscoFront(b: BridgeBuilder): void {
  const { x, tiers } = SIZES.sfBody;
  const { x: inside, head } = SIZES.sfFit;
  const upright = SIZES.sfButtressHead;
  tiers.forEach(({ z, front, main, rear }, tier) => {
    const block = (i: 0 | 1, side: number): Pair[] =>
      tier
        ? rearSide(rear[i], side)
        : [
            [x.rear, side * rear[i]],
            [x.step, side * rear[i]]
          ];
    const outline = (i: 0 | 1): Pair[] => [
      ...block(i, -1),
      [x.step, -main[i]],
      [front[i], -main[i]],
      [front[i], main[i]],
      [x.step, main[i]],
      ...block(i, 1).reverse()
    ];
    b.loft(at(outline(0), z[0]), at(outline(1), z[1]));
  });
  for (const side of SIDES) {
    for (const [low, high] of SIZES.sfButtress.tiers)
      b.taper(
        { x: [inside.front, low.front], y: mirrored(low.y, side) },
        low.z,
        { x: [inside.front, high.front], y: mirrored(high.y, side) },
        high.z
      );
    b.box([head.back, upright.front], mirrored(upright.y, side), [head.foot, upright.top]);
  }
}

/** From the lower road up: the hall it ends in, the openings beside it and what stands on top. */
function sanFranciscoHall(b: BridgeBuilder): void {
  const { x, tiers } = SIZES.sfBody;
  const { x: inside, z: inSlab, lintel } = SIZES.sfFit;
  const { raised } = SIZES.sfHall;
  const { foot, outerY, rear, overRoad, parapet } = SIZES.sfWalls;
  const { z: openZ, x: openings, sill } = SIZES.sfOpenings;
  const mouth = SIZES.sfMouth.y;
  const {
    z: [, floor],
    rear: [, rearFoot]
  } = tiers[tiers.length - 1];
  const over = (by: number) => (at: number) => roadZ(at) + by;
  b.box([inside.rear, raised.x], both(raised.y), [raised.foot, raised.top]);
  const rearOutline = (y: number): Pair[] => [...rearSide(y, -1), ...rearSide(y, 1).reverse()];
  b.loft(at(rearOutline(rearFoot), floor), at(rearOutline(rear), openZ[0]));
  b.prism(rearOutline(rear), openZ[0], inSlab);
  const wallX: Pair = [inside.rear, x.front];
  // the piers between the openings
  const edges = [wallX[0], ...openings.flat(), wallX[1]];
  const piers = openings.concat([wallX]).map((_, i): Pair => [edges[2 * i], edges[2 * i + 1]]);
  const blocks = SIZES.sfRearBlocks;
  const { innerY, wide, narrow } = SIZES.sfFrontBlocks;
  for (const side of SIDES) {
    b.taper(
      { x: wallX, y: mirrored([mouth, foot], side) },
      floor,
      { x: wallX, y: mirrored([mouth, outerY], side) },
      sill.outside
    );
    const across = mirrored([mouth, outerY], side);
    b.taper(
      { x: wallX, y: across },
      sill.outside,
      { x: wallX, y: mirrored([mouth, sill.level], side) },
      openZ[0]
    );
    for (const pier of piers) b.box(pier, across, [sill.outside, openZ[1]]);
    b.box(wallX, across, [openZ[1], lintel]);
    sloped(b, wallX, mirrored([SIZES.sfFit.innerY, outerY], side), lintel, over(overRoad));
    sloped(b, wallX, mirrored([parapet.innerY, outerY], side), lintel, over(parapet.overRoad));
    const block = (outer: number): Pair[] => [
      [x.step, side * blocks.y[0]],
      [x.rear, side * blocks.y[0]],
      ...rearSide(outer, side)
    ];
    b.loft(
      at(block(rear), inSlab),
      block(blocks.y[1]).map(([u, v]): Point => [u, v, onLine(blocks.top, u)])
    );
    for (const { x: along, outerY: outer, top } of [wide, narrow])
      b.box(along, mirrored([innerY, outer], side), [SIZES.sfCoverFoot.z, top]);
  }
}

function yerbaBuena(b: BridgeBuilder): void {
  const pylon = SIZES.ybPylons;
  const body = SIZES.ybBody;
  const wide = SIZES.ybWide;
  const walk = SIZES.ybWalk;
  const { x: inside, z: inSlab, hoodFoot } = SIZES.ybFit;
  const { floor } = SIZES.ybHall;
  const foot = SIZES.landFeet.yerbaBuena;
  const hoods = SIZES.ybHoods;
  /** A block from a leaning front back to the wider part. */
  const leaning = (y: Pair, top: number, back: number, frontAt: (z: number) => number) =>
    b.taper({ x: [frontAt(foot), back], y }, foot, { x: [frontAt(top), back], y }, top);
  b.part('Yerba Buena anchorage', 'solid');
  leaning(both(body.innerY), body.lowTop, inside.back, (z) => onLine(SIZES.ybWall.front, z));
  const { lean, x: upperX, midY, highY } = body.upper;
  b.taper(
    { x: [lean[0], inside.back], y: both(midY) },
    body.lowTop,
    { x: [lean[1], inside.back], y: both(midY) },
    floor
  );
  b.box(wide.x, both(wide.lowY), [foot, wide.lowTop]);
  b.box(wide.x, both(wide.highY), [wide.lowTop, inSlab]);
  for (const side of SIDES) {
    leaning(
      mirrored(pylon.y, side),
      pylon.top,
      inside.front,
      (z) => pylon.face.by * z + pylon.face.at
    );
    leaning(mirrored([body.innerY, body.lowY], side), body.lowTop, inside.back, (z) =>
      onLine(body.front, z)
    );
    const { innerY, top, northWest, southEast, parapet } = SIZES.ybWalls;
    const wall = (x: Pair, inner: number) =>
      sloped(b, x, mirrored([inner, highY], side), floor, (at) => onLine(top, at));
    const walkway = (from: number, outer: number, overRoad: number) =>
      sloped(
        b,
        [from, inside.walkEnd],
        mirrored([walk.innerY, outer], side),
        floor,
        (at) => roadZ(at) + overRoad
      );
    if (side > 0) {
      wall([upperX, northWest.to], innerY);
      walkway(walk.front, innerY, walk.overRoad);
      walkway(walk.wide.front, parapet.innerY, walk.wide.overRoad);
      b.box([northWest.to, wide.x[0]], [parapet.innerY, highY], [floor, parapet.top]);
      sloped(
        b,
        wide.x,
        [parapet.innerY, parapet.wideInnerY],
        inSlab,
        (at) => roadZ(at) + walk.wide.overRoad
      );
      b.box(wide.x, [parapet.wideInnerY, wide.highY], [inSlab, parapet.wideTop]);
    } else {
      wall([upperX, southEast.from], innerY);
      wall([southEast.from, wide.x[0]], southEast.innerY);
      walkway(walk.front, southEast.innerY, walk.overRoad);
      b.box(wide.x, mirrored([southEast.innerY, wide.highY], side), [inSlab, wide.top]);
    }
    ridge(b, mirrored(hoods.y, side), hoodFoot, hoods.top);
  }
}

export function ends(b: BridgeBuilder): void {
  pierW1(b);
  landTruss(b);
  steelTower(b);
  b.part('San Francisco anchorage', 'solid');
  sanFranciscoFront(b);
  sanFranciscoHall(b);
  yerbaBuena(b);
}
