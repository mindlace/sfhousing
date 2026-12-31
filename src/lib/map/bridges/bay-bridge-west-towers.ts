// The four towers with their piers, and the central anchorage W4.
import {
  SIZES,
  type LegPlate,
  type LegRow,
  type PierBase,
  type PierSize,
  type Tier,
  type TowerKind,
  type TowerName
} from './bay-bridge-west-sizes';
import type { BridgeBuilder, Pair, Point } from './parts';
import { heightOn } from './sized';

const SIDES = [1, -1] as const;
const NAMES = Object.keys(SIZES.towers.x) as TowerName[];
const both = (half: number): Pair => [-half, half];
const about = (x: number, half: number): Pair => [x - half, x + half];
const mirrored = ([near, far]: Pair, side: number): Pair => [side * near, side * far];
const at = (outline: readonly Pair[], z: number): Point[] =>
  outline.map(([x, y]): Point => [x, y, z]);

/** How deep a leg's core is across Y at each of its rows, from the foot up. */
const coreDepths = (kind: TowerKind): number[] => {
  const over = SIZES.legDepth.core[kind];
  return [SIZES.legDepthAtFoot.core[kind], SIZES.legDepthAtBend.core[kind], over, over];
};

/** A leg's cross at a height, with the inner |Y| of its core and its wing. */
interface LegCross extends LegRow {
  coreInner: number;
  wingInner: number;
}

function legAt(kind: TowerKind, z: number): LegCross {
  const rows = SIZES.legs.rows[kind];
  const depths = coreDepths(kind);
  const at = (of: (row: LegRow, i: number) => number): number =>
    heightOn(
      rows.map((row, i): Pair => [row.z, of(row, i)]),
      z
    );
  const wing = at((row) => row.wing);
  return {
    z,
    core: at((row) => row.core),
    wing,
    wingHalf: at((row) => row.wingHalf),
    coreInner: at((row, i) => row.core - depths[i]),
    wingInner: wing - SIZES.legDepth.wing[kind]
  };
}

/** The 12 corners of a leg's cross, or of what stands `out` of it all round. */
function legOutline(leg: LegCross, x: number, side: number, out = 0): Point[] {
  const coreHalf = SIZES.legs.coreHalf + out;
  const wingHalf = leg.wingHalf + out;
  const half: Pair[] = [
    [coreHalf, leg.core + out],
    [coreHalf, leg.wing + out],
    [wingHalf, leg.wing + out],
    [wingHalf, leg.wingInner - out],
    [coreHalf, leg.wingInner - out],
    [coreHalf, leg.coreInner - out]
  ];
  const across = [...half, ...[...half].reverse().map(([dx, y]): Pair => [-dx, y])];
  return across.map(([dx, y]): Point => [x + dx, side * y, leg.z]);
}

/** The legs, each in its shoe. */
function legs(b: BridgeBuilder, x: number, kind: TowerKind): void {
  const crosses = SIZES.legs.rows[kind].map(({ z }) => legAt(kind, z));
  const { top: shoeTop, out } = SIZES.legShoes;
  for (const side of SIDES) {
    const rows = crosses.map((leg) => legOutline(leg, x, side));
    rows.slice(1).forEach((row, i) => b.loft(rows[i], row));
    b.loft(
      legOutline(crosses[0], x, side, out.foot),
      legOutline(legAt(kind, shoeTop), x, side, out.top)
    );
  }
}

/** The |Y| inside a leg's wing where what is joined to it ends. */
const insideWing = (kind: TowerKind, z: number): number => {
  const { wing, wingInner } = legAt(kind, z);
  return wingInner + (wing - wingInner) * SIZES.bracingEnds.ofWing;
};

type Brace = readonly [from: Point, to: Point];

/** The middle lines of a tower's crossed bars, two an X from the highest down. */
export function braceLines(name: TowerName): { over: Brace[]; under: Brace[] } {
  const x = SIZES.towers.x[name];
  const kind = SIZES.towers.kind[name];
  /** The end of a bar that leaves the axis at `z` and climbs by `slope`, inside the leg. */
  const endOf = (z: number, slope: number): Pair => {
    let y = 0;
    // the leg leans, so its wing is looked for where the bar was last found to meet it
    for (let i = 0; i < 6; i++) y = insideWing(kind, z + slope * y);
    return [y, z + slope * y];
  };
  const cross = (z: number, slope: number): Brace[] => {
    const [[lowY, lowZ], [highY, highZ]] = [endOf(z, -slope), endOf(z, slope)];
    return SIDES.map((side) => [
      [x, -side * lowY, lowZ],
      [x, side * highY, highZ]
    ]);
  };
  const { over, under } = crossings(kind);
  return {
    over: over.flatMap(({ z }) => cross(z, SIZES.bracingSlopes.over[kind])),
    under: under.flatMap(({ z }) => cross(z, SIZES.bracingSlopes.under[kind]))
  };
}

/** The middles of a tower's crossings, and how far up the plate on each reaches, if it has one. */
function crossings(kind: TowerKind): Record<'over' | 'under', { z: number; plate?: number }[]> {
  const { rise } = SIZES.bracingPlates;
  const { deep } = SIZES.bracingBars;
  /** From a bar's middle line up to its top. */
  const halfHigh = (place: 'over' | 'under'): number =>
    (deep[place] / 2) * Math.hypot(1, SIZES.bracingSlopes[place][kind]);
  const plated = (place: 'over' | 'under') => (top: number) => {
    const plate = rise[place] + halfHigh(place);
    return { z: top - plate, plate };
  };
  return {
    over: SIZES.bracing.over[kind].map(plated('over')),
    under: [
      { z: SIZES.bracingUnseen.under[kind] - halfHigh('under') },
      plated('under')(SIZES.bracing.under[kind])
    ]
  };
}

/** The plate over a crossing: eight sides, level at the top and the bottom. */
function plate(b: BridgeBuilder, x: number, z: number, high: number): void {
  const { flatHalf, sideHalf, sideHigh } = SIZES.bracingPlates;
  const upper: Pair[] = [
    [sideHalf, sideHigh],
    [flatHalf, high],
    [-flatHalf, high],
    [-sideHalf, sideHigh]
  ];
  const outline = [...upper, ...upper.map(([y, up]): Pair => [-y, -up])];
  b.extrude(
    outline.map(([y, up]): Pair => [y, z + up]),
    ...about(x, SIZES.bracingBars.along / 2)
  );
}

/** The plate that joins the bars to each leg, as wide as they are. */
function legPlate(b: BridgeBuilder, x: number, kind: TowerKind, { top, side }: LegPlate): void {
  const face = legAt(kind, top).coreInner;
  const free = side.map(([inward, down]): Pair => [face - inward, top - down]);
  const foot = free[free.length - 1][1];
  const outline = [...free, [insideWing(kind, foot), foot], [insideWing(kind, top), top]];
  for (const way of SIDES)
    b.extrude(
      outline.map(([y, z]): Pair => [way * y, z]),
      ...about(x, SIZES.bracingBars.along / 2)
    );
}

function bracing(b: BridgeBuilder, name: TowerName, place: 'over' | 'under'): void {
  const x = SIZES.towers.x[name];
  const kind = SIZES.towers.kind[name];
  const { along, deep } = SIZES.bracingBars;
  for (const line of braceLines(name)[place]) b.bar(line, along, deep[place]);
  for (const { z, plate: high } of crossings(kind)[place]) if (high) plate(b, x, z, high);
  for (const joint of SIZES.legPlates.sizes[kind][place]) legPlate(b, x, kind, joint);
}

/** The two struts below the roads. */
function struts(b: BridgeBuilder, x: number, kind: TowerKind): void {
  const { half, z } = SIZES.pierStrut;
  const { middle, deep } = SIZES.lowerRoadStrut;
  const lowerRoadHalf = SIZES.lowerRoadStrutHalf.half;
  const y = both(SIZES.strutEnds.y);
  b.box(about(x, half), y, z[kind]);
  b.box(about(x, lowerRoadHalf), y, about(middle[kind], deep / 2));
}

/** What stands on the legs: the girders between them, the beacon's pillar and the housings. */
function top(b: BridgeBuilder, x: number, platform: number): void {
  const { strut, girder, post, pillar, innerShoulder, housing, outerShoulder, cableCover } =
    SIZES.top;
  const { floor, lipFrom } = SIZES.topTroughs;
  const over = ([foot, head]: Pair): Pair => [platform + foot, platform + head];
  const trough = ([foot, head]: Pair, floorAt: number, half: number, y: Pair): void => {
    b.box(about(x, half), y, over([foot, floorAt]));
    for (const way of SIDES) b.box([x + way * lipFrom, x + way * half], y, over([floorAt, head]));
  };
  trough(strut.h, floor.strut, strut.half, both(SIZES.topStrutEnds.y));
  trough(girder.h, floor.girder, girder.half, both(girder.y));
  b.box(about(x, pillar.half), both(pillar.y), over(pillar.h));
  /** A block whose top slopes along X or across Y: its height at each corner. */
  const sloped = (xs: Pair, ys: Pair, foot: number, topAt: (i: 0 | 1, j: 0 | 1) => number) => {
    const corners = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1]
    ] as const;
    b.loft(
      corners.map(([i, j]): Point => [xs[i], ys[j], platform + foot]),
      corners.map(([i, j]): Point => [xs[i], ys[j], platform + topAt(i, j)])
    );
  };
  for (const side of SIDES) {
    b.box(about(x, post.half), mirrored(post.y, side), over(post.h));
    b.box(
      about(x, innerShoulder.half),
      mirrored(innerShoulder.y, side),
      over([0, innerShoulder.h])
    );
    const y = mirrored(housing.y, side);
    b.box(about(x, housing.half), y, over([0, housing.h]));
    b.taper(
      { x: about(x, housing.half), y },
      platform + housing.h,
      { x: about(x, housing.crown.half), y },
      platform + housing.crown.h
    );
    sloped(
      about(x, outerShoulder.half),
      mirrored(outerShoulder.y, side),
      0,
      (_, j) => outerShoulder.h[j]
    );
    for (const way of SIDES) {
      const [near, far] = mirrored(cableCover.x, way);
      sloped(
        [x + near, x + far],
        mirrored(cableCover.y, side),
        SIZES.cableCoverFoot.h,
        (i) => cableCover.h[i]
      );
    }
  }
}

/** The rim of a pointed base about the tower at x, drawn in to half sizes `to`, if given. */
function baseOutline({ sides, rows, tip }: PierBase, x: number, to?: Pair): Pair[] {
  const middle = (sides[0] + sides[1]) / 2;
  const half = (sides[1] - sides[0]) / 2;
  const [byX, byY] = to ? [to[0] / half, to[1] / tip] : [1, 1];
  const quarter: Pair[] = [[SIZES.pierBases.sidesTo, half], ...rows];
  const end = (side: number): Pair[] => [
    ...quarter.map(([y, dx]): Pair => [side * dx, side * y]),
    [0, side * tip],
    ...[...quarter].reverse().map(([y, dx]): Pair => [-side * dx, side * y])
  ];
  return [...end(1), ...end(-1)].map(([dx, y]): Pair => [x + middle + dx * byX, y * byY]);
}

function pier(b: BridgeBuilder, x: number, size: PierSize, base?: PierBase): void {
  const { lowerTop, upperTop, upperFrom, betweenTo, ledge } = SIZES.piers;
  const { rim, top: head } = SIZES.pierBases;
  const { sideY, endX } = size.cut;
  /** One end of the pier, from side to side, its corners cut. */
  const endOf = ([halfX, halfY]: Pair, side: number): Pair[] => [
    [x + side * halfX, side * sideY],
    [x + side * endX, side * halfY],
    [x - side * endX, side * halfY],
    [x - side * halfX, side * sideY]
  ];
  if (base) {
    b.prism(baseOutline(base, x), SIZES.pierFoot.z, rim);
    b.loft(
      at(baseOutline(base, x, base.slopeFoot), rim),
      at(baseOutline(base, x, base.slopeHead), head)
    );
  }
  /** The lower step, its sides `half` from the middle between the legs. */
  const waisted = (half: number): Pair[] =>
    SIDES.flatMap((side): Pair[] => [
      [x + side * half, side * betweenTo],
      [x + side * size.lower[0], side * betweenTo],
      ...endOf(size.lower, side),
      [x - side * size.lower[0], side * betweenTo],
      [x - side * half, side * betweenTo]
    ]);
  const { over, under } = size.between;
  const foot = base ? rim : SIZES.pierFoot.z;
  if (under) b.prism(waisted(under), foot, ledge);
  b.prism(waisted(over), under ? ledge : foot, lowerTop);
  for (const side of SIDES) {
    const step = (half: Pair): Pair[] => [
      [x - side * endX, side * upperFrom],
      [x + side * endX, side * upperFrom],
      [x + side * half[0], side * betweenTo],
      ...endOf(half, side),
      [x - side * half[0], side * betweenTo]
    ];
    b.loft(at(step(size.lower), lowerTop), at(step(size.upper), upperTop));
  }
}

export function towers(b: BridgeBuilder): void {
  for (const name of NAMES) {
    const x = SIZES.towers.x[name];
    const kind = SIZES.towers.kind[name];
    const rows = SIZES.legs.rows[kind];
    b.part(`${name} legs`, 'solid');
    legs(b, x, kind);
    b.part(`${name} top`, 'solid');
    top(b, x, rows[rows.length - 1].z);
    b.part(`${name} bracing`, 'brace');
    bracing(b, name, 'over');
    b.part(`${name} lower bracing`, 'brace');
    bracing(b, name, 'under');
    struts(b, x, kind);
    b.part(`${name} pier`, 'solid');
    pier(b, x, SIZES.piers.sizes[name], SIZES.pierBases.sizes[name]);
  }
}

/** Points on each round corner of W4's base. */
const CORNER_POINTS = 5;

function roundedRectangle([x0, x1]: Pair, [y0, y1]: Pair, radius: number): Pair[] {
  const middles: Pair[] = [
    [x1 - radius, y1 - radius],
    [x0 + radius, y1 - radius],
    [x0 + radius, y0 + radius],
    [x1 - radius, y0 + radius]
  ];
  return middles.flatMap(([x, y], corner) =>
    Array.from({ length: CORNER_POINTS }, (_, i): Pair => {
      const turn = (Math.PI / 2) * (corner + i / (CORNER_POINTS - 1));
      return [x + radius * Math.cos(turn), y + radius * Math.sin(turn)];
    })
  );
}

/** A quarter of an outline, (|x|, |y|) from the end to the side, carried round all four. */
function round(quarter: readonly Pair[]): Pair[] {
  const back = [...quarter].reverse();
  const turned = (points: readonly Pair[], byX: number, byY: number): Pair[] =>
    points.map(([x, y]): Pair => [byX * x, byY * y]);
  return [
    ...turned(quarter, 1, 1),
    ...turned(back, -1, 1),
    ...turned(quarter, -1, -1),
    ...turned(back, 1, -1)
  ];
}

/** W4's body: the leaning tiers with a pylon at each corner, and the seat of the lower road. */
function body(b: BridgeBuilder): void {
  const { tiers, betweenPylons } = SIZES.w4Body;
  const middles = [...betweenPylons, ...SIZES.w4EndsUnseen.betweenPylons];
  const { z, y } = SIZES.w4Pylons;
  const pylonFrom = (height: number): number =>
    heightOn(
      [
        [z[0], y[0]],
        [z[1], y[1]]
      ],
      height
    );
  const outline = (tier: Tier, middle: Pair, i: 0 | 1): Point[] => {
    const from = pylonFrom(tier.z[i]);
    const quarter: Pair[] = [
      [middle[i], from],
      [tier.pylon[i], from],
      [tier.pylon[i], tier.corner[i]],
      [tier.changesAt, tier.corner[i]],
      [tier.changesAt, tier.side[i]]
    ];
    return at(round(quarter), tier.z[i]);
  };
  tiers.forEach((tier, i) => b.loft(outline(tier, middles[i], 0), outline(tier, middles[i], 1)));
  const { z: seatZ, side, corner, changesAt, end } = SIZES.w4Seat;
  b.prism(
    round([
      [end, corner],
      [changesAt, corner],
      [changesAt, side]
    ]),
    ...seatZ
  );
}

/** The walls beside the upper road, each on its foot beside the lower one, with their ribs. */
function walls(b: BridgeBuilder): void {
  const { y, foot, top: rows } = SIZES.w4Walls;
  const { x: ribs, half, rise } = SIZES.w4Ribs;
  const topAt = (x: number): number => heightOn(rows, Math.abs(x));
  const stations = [...rows.map(([x]) => -x).reverse(), ...rows.map(([x]) => x)];
  for (const side of SIDES) {
    const across = mirrored(y, side);
    b.box(both(foot.x), mirrored([y[0], foot.outerY], side), foot.z);
    stations.slice(1).forEach((to, i) => {
      const from = stations[i];
      const corners: Pair[] = [
        [from, across[0]],
        [to, across[0]],
        [to, across[1]],
        [from, across[1]]
      ];
      b.loft(
        at(corners, foot.z[1]),
        corners.map(([x, v]): Point => [x, v, topAt(x)])
      );
    });
    for (const rib of ribs)
      for (const way of SIDES) {
        const x = way * rib;
        // from the lowest of the wall's top under it, so that no slit is left
        b.taper(
          { x: about(x, half.foot), y: across },
          topAt(rib + half.foot),
          { x: about(x, half.top), y: across },
          topAt(rib) + rise
        );
      }
  }
}

export function centralAnchorage(b: BridgeBuilder): void {
  const { x, y, corner, rim, slopeFoot, slopeHead, top: head } = SIZES.w4Base;
  b.part('W4 base', 'solid');
  b.prism(roundedRectangle(x, y, corner), SIZES.pierFoot.z, rim);
  const [low, high] = [slopeFoot, slopeHead].map((s) =>
    roundedRectangle(both(s.x), both(s.y), s.corner)
  );
  b.loft(at(low, rim), at(high, head));
  b.part('W4 body', 'solid');
  body(b);
  b.part('W4 walls', 'solid');
  walls(b);
}
