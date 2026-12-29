// The two ends: the arch over Fort Point, the pylons, the cable housings and the viaducts.
import { roadZ, SIZES } from './golden-gate-sizes';
import type { BridgeBuilder, Pair, Point } from './parts';

const SIDES = [1, -1] as const;
const mirrored = ([near, far]: Pair, side: number): Pair => [side * near, side * far];
const both = (v: number): Pair => [-v, v];
const between = (a: number, b: number, share: number): number => a + (b - a) * share;
const mix = (a: Point, b: Point, share: number): Point => [
  between(a[0], b[0], share),
  between(a[1], b[1], share),
  between(a[2], b[2], share)
];
const midway = (a: Pair, b: Pair): Pair => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const at = ([u, v]: Pair, z: number): Point => [u, v, z];
const distance = (a: Pair, b: Pair): number => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** The viaducts' centre line at u, a smooth curve through its rows, and its slope there. */
function lineAt(u: number): { v: number; slope: number } {
  const rows = SIZES.viaductLine.points;
  const last = rows.length - 1;
  const slopeAt = (i: number): number => {
    const [from, to] = [rows[Math.max(i - 1, 0)], rows[Math.min(i + 1, last)]];
    return (to[1] - from[1]) / (to[0] - from[0]);
  };
  if (u <= rows[0][0]) return { v: rows[0][1] + slopeAt(0) * (u - rows[0][0]), slope: slopeAt(0) };
  if (u >= rows[last][0])
    return { v: rows[last][1] + slopeAt(last) * (u - rows[last][0]), slope: slopeAt(last) };
  const next = rows.findIndex(([row]) => row > u);
  const [[u0, v0], [u1, v1]] = [rows[next - 1], rows[next]];
  const [s0, s1] = [slopeAt(next - 1), slopeAt(next)];
  const step = u1 - u0;
  const t = (u - u0) / step;
  const straight = (v1 - v0) / step;
  // a cubic with the rows' slopes at both ends
  const [c2, c3] = [3 * straight - 2 * s0 - s1, s0 + s1 - 2 * straight];
  return {
    v: v0 + step * t * (s0 + t * (c2 + t * c3)),
    slope: s0 + t * (2 * c2 + 3 * t * c3)
  };
}

/** The point `acrossM` west of the viaduct's line at u, square to it. */
export function onLine(u: number, acrossM: number, z: number): Point {
  const { v, slope } = lineAt(u);
  const length = Math.hypot(1, slope);
  return [u - (acrossM * slope) / length, v + acrossM / length, z];
}

/** Where a place is by the viaduct's line: the line's u square to it, and how far west of it. */
export function besideLine(u: number, v: number): { along: number; across: number } {
  let along = u;
  for (let i = 0; i < 20; i++) {
    const line = lineAt(along);
    along += (u - along + (v - line.v) * line.slope) / (1 + line.slope ** 2);
  }
  const line = lineAt(along);
  const across = (v - line.v - (u - along) * line.slope) / Math.hypot(1, line.slope);
  return { along, across };
}

const roadBeside = ([u, v]: Pair): number => roadZ(besideLine(u, v).along);

/** The bars of a run of panels: R rises along `bottoms` to `tops`, F falls, X is both. */
function webBars(
  b: BridgeBuilder,
  tops: readonly Point[],
  bottoms: readonly Point[],
  bars: string,
  acrossM: number,
  deepM: number
): void {
  [...bars].forEach((bar, i) => {
    if (bar !== 'F') b.bar([bottoms[i], tops[i + 1]], acrossM, deepM);
    if (bar !== 'R') b.bar([tops[i], bottoms[i + 1]], acrossM, deepM);
  });
}

const ALONG_BRIDGE: Point = [1, 0, 0];

/** Both ribs of the arch and the struts between them. */
function arch(b: BridgeBuilder): void {
  const { v, across, firstU, panel, lowerTops, upperTops } = SIZES.arch;
  const { chordDeep, postAlong, diagonalDeep, postsEndBelow } = SIZES.archMembers;
  const { postsFrom } = SIZES.archFeet;
  const chord = (tops: readonly number[], y: number): Point[] =>
    [...tops, ...[...tops].reverse()].map((top, i): Point => [
      firstU + panel * i,
      y,
      top - chordDeep / 2
    ]);
  b.part('arch', 'brace');
  for (const side of SIDES) {
    const [lower, upper] = [chord(lowerTops, side * v), chord(upperTops, side * v)];
    b.bar(lower, across, chordDeep);
    b.bar(upper, across, chordDeep);
    lower.forEach(([u, y, z], i) => {
      // the first and the last stand in the footings
      const foot = i === 0 || i === lower.length - 1 ? postsFrom : z;
      const post: Point[] = [
        [u, y, foot],
        [u, y, roadZ(u) - postsEndBelow]
      ];
      b.bar(post, across, postAlong, ALONG_BRIDGE);
    });
    webBars(b, upper, lower, SIZES.archBars.arch, across, diagonalDeep);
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
  b.part('arch truss', 'truss');
  for (const side of SIDES) {
    const chord = (below: number): Point[] =>
      Array.from({ length: bars.length + 1 }, (_, i): Point => {
        const u = firstU + panel * i;
        return [u, side * v, roadZ(u) - below - deep / 2];
      });
    const [tops, bottoms] = [chord(topBelow), chord(bottomBelow)];
    b.bar(tops, across, deep);
    b.bar(bottoms, across, deep);
    tops.forEach((top, i) => b.bar([bottoms[i], top], across, postAlong, ALONG_BRIDGE));
    webBars(b, tops, bottoms, bars, across, diagonalDeep);
  }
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
  const { along, v: footV, top: footTop } = SIZES.archFeet;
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
  for (const side of SIDES)
    b.box([first.u[1], first.u[1] + along], mirrored(footV, side), [firstFoot, footTop]);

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
  for (const side of SIDES)
    b.box([second.u[0] - along, second.u[0]], mirrored(footV, side), [secondFoot, footTop]);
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
  const { fromU } = SIZES.southHousingStep;
  b.part('south housing', 'solid');
  b.box([south.stepU, south.u[1]], [south.eastV, south.westV], [southFoot, south.top]);
  const stepped = (v: number) => ({
    x: [south.u[0], south.stepU] as Pair,
    y: [south.eastV, v] as Pair
  });
  b.taper(stepped(south.stepped.foot), southFoot, stepped(south.stepped.top), south.top);
  b.box([fromU, south.u[1]], [south.eastV, south.westV], [south.top, south.againstS1]);

  const north = SIZES.northHousing;
  const northFoot = ground.northHousing - under;
  const { top } = SIZES.northHousingTop;
  const [[u0, z0], [u1, z1]] = north.face;
  const leaning = (z: number) => ({
    x: [between(u0, u1, (z - z0) / (z1 - z0)), north.toU] as Pair,
    y: both(north.v)
  });
  b.part('north housing', 'solid');
  b.taper(leaning(northFoot), northFoot, leaning(top), top);
  b.box([north.ledge.fromU, north.toU], both(north.ledge.v), [northFoot, north.ledge.top]);
}

/** A viaduct's truss as the lines through its chords' middles: both have a point a span end. */
interface ViaductTruss {
  tops: readonly Point[];
  bottoms: readonly Point[];
}

interface ViaductSection {
  topAcross: number;
  topDeep: number;
  bottomAcross: number;
  bottomDeep: number;
  post: number;
  diagonal: number;
}

/** The chords' middles at the span ends, so far under the road at each. */
const chordsUnder = (
  ends: readonly Pair[],
  topBelow: readonly number[],
  bottomBelow: readonly number[]
): ViaductTruss => ({
  tops: ends.map((end, i) => at(end, roadBeside(end) - topBelow[i])),
  bottoms: ends.map((end, i) => at(end, roadBeside(end) - bottomBelow[i]))
});

/**
 * Posts and bars between the span ends, straight from one to the next: `shares` are a span's
 * joints, 0 to 1 along it, and `bars` its panels' letters.
 */
function viaductWeb(
  b: BridgeBuilder,
  { tops, bottoms }: ViaductTruss,
  spans: readonly { shares: readonly number[]; bars: string }[],
  { post, diagonal }: ViaductSection
): void {
  spans.forEach(({ shares, bars }, s) => {
    const upper = shares.map((share) => mix(tops[s], tops[s + 1], share));
    const lower = shares.map((share) => mix(bottoms[s], bottoms[s + 1], share));
    const along: Point = [tops[s + 1][0] - tops[s][0], tops[s + 1][1] - tops[s][1], 0];
    // the joint two spans share gets its post from the first of them
    upper.forEach((top, i) => {
      if (s === 0 || i > 0) b.bar([lower[i], top], post, post, along);
    });
    webBars(b, upper, lower, bars, diagonal, diagonal);
  });
}

const evenly = (bars: string): { shares: number[]; bars: string } => ({
  shares: Array.from({ length: bars.length + 1 }, (_, i) => i / bars.length),
  bars
});

const SOUTH_SECTION: ViaductSection = {
  topAcross: SIZES.southWeb.topAcross,
  topDeep: SIZES.southTrussTopFoot.below - SIZES.southTrussHeights.topTop,
  bottomAcross: SIZES.southChord.across,
  bottomDeep: SIZES.southChord.deep,
  post: SIZES.southWeb.post,
  diagonal: SIZES.southWeb.diagonal
};

/** The south's two trusses, from the third south leg to S1. */
function southTrusses(): { west: ViaductTruss; east: ViaductTruss } {
  const { third, b: overB, aNorth } = SIZES.southTrussWest;
  const end = SIZES.southTrussEnd;
  const { topTop, bottomTop, bottomFoot } = SIZES.southTrussHeights;
  const top = (topTop + SIZES.southTrussTopFoot.below) / 2;
  const topBelow = bottomTop.map(() => top);
  const bottomBelow = bottomTop.map((below, i) => (below + bottomFoot[i]) / 2);
  const west = [...third, ...overB, SIZES.southTrussAtA.west, aNorth, end.west];
  const east = [...SIZES.southLegs.bents.flatMap((bent) => [...bent.east]), end.east];
  return {
    west: chordsUnder(west, topBelow, bottomBelow),
    east: chordsUnder(east, topBelow, bottomBelow)
  };
}

function southViaduct(b: BridgeBuilder): void {
  const { topAcross, topDeep, bottomAcross, bottomDeep, diagonal } = SOUTH_SECTION;
  const trusses = southTrusses();
  b.part('south viaduct truss', 'truss');
  for (const { tops, bottoms } of [trusses.west, trusses.east]) {
    b.bar(tops, topAcross, topDeep);
    b.bar(bottoms.slice(1), bottomAcross, bottomDeep);
    // over the third leg there is one bar and no bottom chord; the legs are its posts
    webBars(
      b,
      tops.slice(0, 2),
      bottoms.slice(0, 2),
      SIZES.southTrussLastBar.bar,
      diagonal,
      diagonal
    );
    viaductWeb(
      b,
      { tops: tops.slice(1), bottoms: bottoms.slice(1) },
      SIZES.southTrussBars.spans.map(evenly),
      SOUTH_SECTION
    );
  }

  const { leg, cross, bar } = SIZES.southLegMembers;
  const { under, ground } = SIZES.landFeet;
  const { bents } = SIZES.southLegs;
  b.part('south legs', 'brace');
  bents.forEach((bent, k) => {
    for (const row of ['west', 'east'] as const) {
      const pair = bent[row];
      const along: Point = [pair[1][0] - pair[0][0], pair[1][1] - pair[0][1], 0];
      pair.forEach((place, end) => {
        // the third's south legs run on up to the top chord, as the truss's end
        const chord = k === 0 && end === 0 ? trusses[row].tops : trusses[row].bottoms;
        const path = [at(place, ground.southLegs[k] - under), at(place, chord[2 * k + end][2])];
        b.bar(path, leg, leg, along);
      });
    }
  });

  b.part('south leg members', 'truss');
  const { a } = SIZES.southBracingUnseen;
  SIZES.southBracing.bents.forEach((bracing, k) => {
    const isA = k === bents.length - 1;
    const tops = isA ? [...bracing.tops, a.top] : bracing.tops;
    const crossings = isA ? [...bracing.crossings, a.crossing] : bracing.crossings;
    const { west, east } = bents[k];
    const corners = [west[0], west[1], east[1], east[0]];
    corners.forEach((from, i) => {
      const to = corners[(i + 1) % corners.length];
      for (const top of tops)
        b.bar([at(from, top - cross / 2), at(to, top - cross / 2)], cross, cross);
      crossings.forEach((crossing, panel) => {
        const half = (tops[panel + 1] - tops[panel]) / 2;
        b.bar([at(from, crossing - half), at(to, crossing + half)], bar, bar);
        b.bar([at(from, crossing + half), at(to, crossing - half)], bar, bar);
      });
    });
  });
}

const NORTH_SECTION: ViaductSection = {
  topAcross: SIZES.northMembers.chordAcross,
  topDeep: SIZES.northMembers.chordDeep,
  bottomAcross: SIZES.northMembers.chordAcross,
  bottomDeep: SIZES.northMembers.chordDeep,
  post: SIZES.northMembers.post,
  diagonal: SIZES.northMembers.diagonal
};

const ROWS = ['west', 'middle', 'east'] as const;

/** The north's three trusses: the west one from the first bent, the others from N2. */
function northTrusses(): Record<(typeof ROWS)[number], ViaductTruss> {
  const { top, bottom } = SIZES.northTrussHeights;
  const { joints } = SIZES.northTrussWest;
  const westEnds = [joints[0][0], ...joints.map((span) => span[span.length - 1])];
  const from = (row: 'middle' | 'east'): ViaductTruss =>
    chordsUnder(
      [SIZES.northTrussEnd[row], ...SIZES.northLegs.bents.flatMap((bent) => [...bent[row]])],
      [top[0], ...top],
      [bottom[0], ...bottom]
    );
  return {
    west: chordsUnder(westEnds, top, bottom),
    middle: from('middle'),
    east: from('east')
  };
}

function northViaduct(b: BridgeBuilder): void {
  const { topAcross, topDeep, bottomAcross, bottomDeep, post } = NORTH_SECTION;
  const trusses = northTrusses();
  const westSpans = SIZES.northTrussWest.joints.map((joints, s) => ({
    shares: joints.map(
      (joint) => distance(joints[0], joint) / distance(joints[0], joints[joints.length - 1])
    ),
    bars: SIZES.northTrussWestBars.spans[s]
  }));
  const evenSpans = SIZES.northTrussBars.spans.map(evenly);
  b.part('north viaduct truss', 'truss');
  for (const row of ROWS) {
    b.bar(trusses[row].tops, topAcross, topDeep);
    b.bar(trusses[row].bottoms, bottomAcross, bottomDeep);
    viaductWeb(b, trusses[row], row === 'west' ? westSpans : evenSpans, NORTH_SECTION);
  }
  // the ends at N2 stand on its seat
  for (const row of ['middle', 'east'] as const) {
    const end = trusses[row].bottoms[0];
    const seat: Point = [end[0], end[1], SIZES.pylonN2Seat.top - post / 2];
    b.bar([seat, end], post, post, ALONG_BRIDGE);
  }

  const { leg, cross, bar } = SIZES.northLegMembers;
  const { under, ground } = SIZES.landFeet;
  const foot = ground.northLegs - under;
  const { westV } = SIZES.northLegs;
  const thirdWest = SIZES.northThirdWestLegs.legs;
  const bents = SIZES.northLegs.bents.map((bent, k) => {
    const west = k === 2 ? thirdWest : bent.east.map(([u]): Pair => [u, westV]);
    const legs = { west, middle: bent.middle, east: bent.east };
    return {
      legs,
      // the thinner posts: midway in each row, and midway between the middle and east legs
      rowPosts: ROWS.map((row) => midway(legs[row][0], legs[row][1])),
      linePosts: [0, 1].map((end) => midway(bent.middle[end], bent.east[end])),
      levels: bent.crossTops.map((top) => top - cross / 2)
    };
  });
  b.part('north legs', 'brace');
  bents.forEach(({ legs, rowPosts, linePosts, levels }, k) => {
    const [south, north] = legs.east;
    const along: Point = [north[0] - south[0], north[1] - south[1], 0];
    const upright = (place: Pair, top: number, side: number) =>
      b.bar([at(place, foot), at(place, top)], side, side, along);
    ROWS.forEach((row, r) => {
      const { bottoms } = trusses[row];
      const [first, last] = [0, 1].map((end) => bottoms[2 * k + end + (row === 'west' ? 0 : 1)][2]);
      upright(legs[row][0], first, leg);
      upright(legs[row][1], last, leg);
      upright(rowPosts[r], (first + last) / 2, post);
    });
    for (const place of linePosts) upright(place, levels[levels.length - 1], post);
  });

  b.part('north leg members', 'truss');
  bents.forEach(({ legs, rowPosts, linePosts, levels }, k) => {
    const feet = SIZES.northBracing.feet[k];
    for (const z of levels) {
      for (const row of ROWS) b.bar([at(legs[row][0], z), at(legs[row][1], z)], cross, cross);
      for (const end of [0, 1]) b.bar([at(legs.west[end], z), at(legs.east[end], z)], cross, cross);
    }
    // the bars run up in one zigzag a bay, from the foot of `from` to `to` at the odd levels; its
    // way turns back at each, so what is level is taken square to the bay
    const zigzag = (from: Pair, footZ: number, to: Pair) => {
      const path = [at(from, footZ), ...levels.map((z, i) => at(i % 2 === 0 ? to : from, z))];
      b.bar(path, bar, bar, [from[1] - to[1], to[0] - from[0], 0]);
    };
    for (const end of [0, 1]) {
      ROWS.forEach((row, r) => zigzag(legs[row][end], feet[row][end], rowPosts[r]));
      zigzag(legs.middle[end], feet.middle[end], legs.west[end]);
      zigzag(legs.middle[end], feet.middle[end], linePosts[end]);
      zigzag(legs.east[end], feet.east[end], linePosts[end]);
    }
  });
}

export function ends(b: BridgeBuilder): void {
  arch(b);
  archTruss(b);
  southPylons(b);
  northPylons(b);
  housings(b);
  southViaduct(b);
  northViaduct(b);
}
