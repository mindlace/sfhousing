// The two towers, their piers and the south pier's fender.
import { SIZES, type LegRow, type Strut } from './golden-gate-sizes';
import type { BridgeBuilder, Pair, Point } from './parts';

const SIDES = [1, -1] as const;
type StepName = 'core' | 'middle' | 'outer';
const STEPS: readonly StepName[] = ['core', 'middle', 'outer'];

/** The leg table with the base's inner edges put in. */
function legRows(): LegRow[] {
  const { base, rows } = SIZES.legs;
  const { middle, outer } = SIZES.legBaseInner;
  return [
    { ...base, middle: { ...base.middle, v0: middle }, outer: { ...base.outer, v0: outer } },
    ...rows
  ];
}

/** One leg, on the side `side` of the axis, of the tower at u = `at`. */
function leg(b: BridgeBuilder, at: number, side: number): void {
  const { innerStepStops } = SIZES.legs;
  const rows = legRows();
  const rect = (du: number, v0: number, v1: number) => ({
    x: [at - du, at + du] as Pair,
    y: [side * v0, side * v1] as Pair
  });
  rows.forEach((row, i) => {
    const next = rows[i + 1];
    for (const name of STEPS) {
      const step = row[name];
      if (!step) continue;
      // the base's shafts reach down to the pier's top
      const from = i === 0 ? SIZES.piers.topZ : row.z[0];
      const to = step.slope?.[0] ?? row.z[1];
      let { v0 } = step;
      let foot = from;
      if (from < innerStepStops.z && to > innerStepStops.z && name === 'middle') {
        const below = rect(step.du, v0, step.v1);
        b.taper(below, from, below, innerStepStops.z);
        [v0, foot] = [innerStepStops.v0, innerStepStops.z];
      }
      const shaft = rect(step.du, v0, step.v1);
      b.taper(shaft, foot, shaft, to);
      if (!next) continue;
      // a setback: onto the same step above; with none, this step dies out on the face of the
      // one inside it, so it keeps its own du
      const inner = next.middle ?? next.core;
      const onto = next[name] ?? { du: step.du, v0: inner.v0, v1: inner.v1 };
      b.taper(shaft, to, rect(onto.du, onto.v0, onto.v1), step.slope?.[1] ?? next.z[0]);
    }
  });
  const { proud, z } = SIZES.collars;
  for (const [z0, z1] of z) {
    const row = rows.find((r) => r.z[0] <= z0 && z1 <= r.z[1])!;
    for (const name of STEPS) {
      const step = row[name];
      if (!step) continue;
      const { x, y } = rect(step.du + proud, step.v0 - proud, step.v1 + proud);
      b.box(x, y, [z0, z1]);
    }
  }
}

/** The leg's cap, the cable housing on it and the light on top. */
function cap(b: BridgeBuilder, at: number, side: number): void {
  const { block, housing, lightTop } = SIZES.caps;
  const { foot, head } = SIZES.capHousing;
  const light = SIZES.lightPlan;
  const span = (du: number): Pair => [at - du, at + du];
  const across = ([v0, v1]: Pair): Pair => [side * v0, side * v1];
  b.box(span(block.du), across(block.v), block.z);
  b.taper(
    { x: span(foot.du), y: across(foot.v) },
    housing.z[0],
    { x: span(head.du), y: across(head.v) },
    housing.z[1]
  );
  b.box(span(light.du), across(light.v), [SIZES.lightFoot.z, lightTop]);
}

/** A strut's web, stepped up towards the legs, and its two flanges. */
function strut(b: BridgeBuilder, at: number, s: Strut): void {
  const { deep, endsAt } = SIZES.strutFlanges;
  const rise = (s.topAtLegs - s.topMiddle) / s.stepsAt.length;
  // the west half of the top, from the middle outwards
  const top = s.stepsAt.flatMap((v, k): Pair[] => [
    [v, s.topMiddle + k * rise],
    [v, s.topMiddle + (k + 1) * rise]
  ]);
  top.push([endsAt, s.topAtLegs]);
  const half: Pair[] = [...top, [endsAt, s.bottom]];
  const profile = [...half, ...[...half].reverse().map(([v, z]): Pair => [-v, z])];
  b.extrude(profile, at - s.webDu, at + s.webDu);
  const flange: Pair = [at - s.flangeDu, at + s.flangeDu];
  b.box(flange, [-endsAt, endsAt], [s.bottom, s.bottom + deep]);
  b.box(flange, [-s.stepsAt[0], s.stepsAt[0]], [s.topMiddle - deep, s.topMiddle]);
}

function haunch(b: BridgeBuilder, at: number, side: number, s: Strut): void {
  const { endsAt } = SIZES.strutFlanges;
  const { du } = SIZES.haunchWidth;
  let points = s.haunch;
  if (!points) {
    const { v, z } = s.haunchWithin!;
    const [inner, outer] = SIZES.haunchPairing.highAtInner ? [z[1], z[0]] : z;
    points = [
      [v[0], inner],
      [v[1], outer]
    ];
  }
  const profile: Pair[] = [
    [points[0][0], s.bottom],
    ...points,
    [endsAt, points[points.length - 1][1]],
    [endsAt, s.bottom]
  ];
  b.extrude(
    profile.map(([v, z]): Pair => [side * v, z]),
    at - du,
    at + du
  );
}

/** The struts and X bars below the road. */
function bracing(b: BridgeBuilder, at: number): void {
  const { strutsAt } = SIZES.bracing;
  const strutEndsAt = SIZES.bracingStrutEnds.v;
  const crossEndsAt = SIZES.bracingCrossEnds.v;
  const { strut: level, cross } = SIZES.bracingMembers;
  const node = (y: number, z: number): Point => [at, y, z];
  for (const z of strutsAt)
    b.bar([node(-strutEndsAt, z), node(strutEndsAt, z)], level.along, level.deep);
  // the struts run from the highest down
  for (let k = 1; k < strutsAt.length; k++)
    for (const side of SIDES)
      b.bar(
        [node(-side * crossEndsAt, strutsAt[k]), node(side * crossEndsAt, strutsAt[k - 1])],
        cross.along,
        cross.deep
      );
}

function platform(b: BridgeBuilder, at: number): void {
  const { du, underside } = SIZES.platform;
  const { v } = SIZES.platformWidth;
  b.box([at - du, at + du], [-v, v], [underside, SIZES.platformTop.top]);
}

function pier(b: BridgeBuilder, at: number): void {
  const { topHalf, footHalf, topZ } = SIZES.piers;
  const { waterZ } = SIZES.pierFoot;
  const { points } = SIZES.pierOutline;
  const reach = [0, 1].map((c) => Math.max(...points.map((p) => Math.abs(p[c]))));
  const loop = (du: number, v: number, z: number): Point[] =>
    points.map(([x, y]): Point => [at + (x * du) / reach[0], (y * v) / reach[1], z]);
  const water = loop(footHalf.du, footHalf.v, waterZ);
  b.loft(loop(footHalf.du, footHalf.v, SIZES.pierFoot.z), water);
  b.loft(water, loop(topHalf.du, topHalf.v, topZ));
}

/** The ring round the south pier, the hut on it and the footbridge to the pier. */
function fender(b: BridgeBuilder, at: number): void {
  const { outer, inner, top, hut } = SIZES.fender;
  // a quarter, from the side to the tip, carried round all four
  const round = (quarter: readonly Pair[]): Pair[] => {
    const back = [...quarter].reverse().slice(1);
    return [
      ...quarter,
      ...back.map(([du, v]): Pair => [-du, v]),
      ...quarter.slice(1).map(([du, v]): Pair => [-du, -v]),
      ...back.slice(0, -1).map(([du, v]): Pair => [du, -v])
    ].map(([du, v]): Pair => [at + du, v]);
  };
  b.ring(round(outer), round([...inner, ...SIZES.fenderInnerTip.points]), SIZES.fenderFoot.z, top);
  b.box([at + hut.du[0], at + hut.du[1]], hut.v, [top, hut.top]);
  const { du, v, z } = SIZES.footbridge;
  b.box([at + du[0], at + du[1]], [-v, v], z);
}

export function towers(b: BridgeBuilder): void {
  const { u } = SIZES.towers;
  for (const [name, at] of [
    ['south', -u],
    ['north', u]
  ] as const) {
    b.part(`${name} tower legs`, 'solid');
    for (const side of SIDES) leg(b, at, side);
    b.part(`${name} tower top`, 'solid');
    for (const side of SIDES) cap(b, at, side);
    b.part(`${name} tower struts`, 'solid');
    for (const s of SIZES.struts.rows) {
      strut(b, at, s);
      for (const side of SIDES) haunch(b, at, side, s);
    }
    b.part(`${name} pier`, 'solid');
    pier(b, at);
    b.part(`${name} tower bracing`, 'brace');
    bracing(b, at);
    b.part(`${name} platform`, 'solid');
    platform(b, at);
  }
  b.part('fender', 'solid');
  fender(b, -u);
}
