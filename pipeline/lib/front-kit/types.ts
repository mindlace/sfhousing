// The front types: how each arranges the parts of `parts.ts` on a site. A front is laid out with its
// door on the left and turned round, span by span, for one with its door on the right.
import { FRONT_FLAG, FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';
import {
  balcony,
  bay,
  cornice,
  garageRecess,
  mainWall,
  projection,
  recess,
  stairWedge,
  tunnel,
  wallLook,
  windowRow,
  type Band,
  type BayForm,
  type CorniceStep,
  type Floors,
  type Front,
  type KitSolid,
  type Opening,
  type Panel,
  type WindowRow
} from './parts.js';

const FOOT = -FRONT_KIT.footM;
const EPS = 1e-6;

type KitType = keyof typeof FRONT_KIT.setbackM;
type Span = readonly [from: number, to: number];

const clamp = (v: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, v));
const middleOf = ([from, to]: Span): number => (from + to) / 2;
/** The part of the front that no neighbour's building stands before; back to front for none. */
const usableOf = (s: FrontSite): Span => [
  Math.max(0, -s.roomLeftM),
  s.widthM + Math.min(0, s.roomRightM)
];
const lengthOf = ([from, to]: Span): number => to - from;

/** The heights of a front, above the base. */
interface Levels {
  /** The pavement the floors count from. */
  pavementM: number;
  /** Whether rooms are on the lowest floor, on a plinth, and not a garage or a shop. */
  isRooms: boolean;
  /** The first floor of rooms, how many there are, and the height of each. */
  firstM: number;
  floors: number;
  floorM: number;
  roofM: number;
}

const hasRoomsBelow = (r: FrontRecord): boolean => r.garage === 'none' && !r.shop;

function levelsOf(r: FrontRecord, roofM: number, pavementM: number, plinthMaxM: number): Levels {
  const { roomsM, baseM, roomsOnPlinthM, plinthM } = FRONT_KIT.levels;
  const [leastFloorM, mostFloorM] = FRONT_KIT.floorM;
  const heightM = roofM - pavementM;
  const storeys = clamp(
    r.floors,
    Math.ceil(heightM / mostFloorM - EPS),
    Math.max(1, Math.floor(heightM / leastFloorM + EPS))
  );
  const isRooms = hasRoomsBelow(r);
  const floors = isRooms ? storeys : storeys - 1;
  let lowM = isRooms
    ? clamp(heightM - floors * roomsOnPlinthM, plinthM[0], plinthMaxM)
    : clamp(heightM - floors * roomsM, baseM[0], baseM[1]);
  // the lowest level takes what would make a floor too high; alone, it is the whole height
  lowM = floors === 0 ? heightM : Math.max(lowM, heightM - floors * mostFloorM);
  return {
    pavementM,
    isRooms,
    firstM: pavementM + lowM,
    floors,
    floorM: floors ? (heightM - lowM) / floors : 0,
    roofM
  };
}

/** Bays side by side in a span, evenly spread, with room for the door in one of the gaps. */
interface BayRow {
  bays: Span[];
  /** The gap left for the door. */
  doorGap: Span | null;
}

function bayRow(
  [lo, hi]: Span,
  o: { count: number; leastM: number; mostM: number; doorGap: 'first' | 'middle' | null }
): BayRow | null {
  const { endM, betweenM } = FRONT_KIT.bay;
  for (let count = o.count; count > 0; count--) {
    // the gaps run from the left end to the right one
    const door =
      o.doorGap === null ? -1 : o.doorGap === 'middle' ? Math.ceil(count / 2) % count : 0;
    const gaps = Array.from({ length: count + 1 }, (_, k) =>
      k === door ? FRONT_KIT.entry.stretchM : k === 0 || k === count ? endM : betweenM
    );
    const free = hi - lo - gaps.reduce((sum, g) => sum + g, 0);
    const widthM = Math.min(o.mostM, free / count);
    if (widthM < o.leastM - EPS) continue;
    const spare = (free - count * widthM) / (count + 1);
    const bays: Span[] = [];
    let at = lo;
    let doorGap: Span | null = null;
    gaps.forEach((gap, k) => {
      const to = at + gap + spare;
      if (k === door) doorGap = [at, to];
      if (k < count) bays.push([to, to + widthM]);
      at = to + widthM;
    });
    return { bays, doorGap };
  }
  return null;
}

/** A stretch of the main wall over the ground floor. */
interface Stretch {
  span: Span;
  /** The width of its windows; 0 for a wall that stands behind something. */
  windowM: number;
  /** A balcony under each window of one of its floors. */
  hasBalconies?: boolean;
  /** Has its full window or none. */
  isEven?: boolean;
}

/** What stands forward of the main wall. */
type Forward =
  | {
      part: 'bay';
      span: Span;
      form: BayForm;
      outM: number;
      windowM: number;
      isLow?: boolean;
      isSingle?: boolean;
    }
  | { part: 'projection'; span: Span; outM: number; windowM: number; hasBalconies?: boolean };

/** Where a type puts things, the door on the left, and what else is its own. */
interface Layout {
  doorU: number;
  /** The door is to stand up a stair, and nothing stands before the wall there. */
  isRaised: boolean;
  /** The highest plinth under rooms on the lowest floor. */
  plinthMaxM: number;
  stretches: Stretch[];
  forward: Forward[];
}

/** Fewer things on a front that would have too many triangles. */
interface Limits {
  bays: number;
  garages: number;
  balconies: number;
  /** The cornice stands out; else it is only drawn. */
  isCorniceSolid: boolean;
  /** A stair may run on into the house, through the wall. */
  stairInside: boolean;
}

const wantsRaisedDoor = (r: FrontRecord): boolean =>
  hasRoomsBelow(r) ||
  ((r.doorLevel === 'upper' || r.stair === 'straight' || r.stair === 'side') &&
    r.entry !== 'tunnel' &&
    r.stair !== 'inside');

/** Where a door stands that no bay moves: clear of the neighbours, where there is room for it. */
function doorPlace(r: FrontRecord, s: FrontSite): { u: number; hasRoom: boolean } {
  const { stretchM, fromEndM } = FRONT_KIT.entry;
  const usable = usableOf(s);
  const half = stretchM / 2;
  const hasRoom = lengthOf(usable) >= stretchM;
  const middle = s.widthM / 2;
  if (!hasRoom)
    return {
      u: clamp(middleOf(usable), Math.min(half, middle), Math.max(middle, s.widthM - half)),
      hasRoom
    };
  const wished = r.doorSide === 'centre' ? middle : usable[0] + fromEndM;
  return { u: clamp(wished, usable[0] + half, usable[1] - half), hasRoom };
}

const bayFormOf = (r: FrontRecord): BayForm => (r.bay === 'none' ? 'angled' : r.bay);

/** A wall with a door in it: what the door has to itself, and what is left on either side. */
function besideDoor(doorU: number, [left, right]: Span): Span[] {
  const half = FRONT_KIT.entry.stretchM / 2;
  // what is too short for a window beside it goes with the door
  const least = FRONT_KIT.windows.leastM + FRONT_KIT.windows.betweenM;
  const from = doorU - half - left < least ? left : doorU - half;
  const to = right - doorU - half < least ? right : doorU + half;
  return [
    [left, from],
    [from, to],
    [to, right]
  ];
}

/** What differs between the types with bays side by side through the upper floors. */
interface BayedStyle {
  setbackM: number;
  bay: { leastM: number; mostM(widthM: number, bays: number): number; windowM: number };
  windowM: number;
  /** Every window is one size, and a wall too short for it has none. */
  isEven: boolean;
  /** The door may stand up a stair. */
  mayRaise: boolean;
  /** The gap a door at one side has where bays come down to the ground, or a lone bay beside it. */
  doorGap: 'first' | 'middle';
  /** A lone bay stands beside the door, not over it. */
  isBesideDoor: boolean;
  plinthMaxM: number;
}

const FLATS: BayedStyle = {
  setbackM: FRONT_KIT.setbackM.FCB,
  bay: {
    leastM: FRONT_KIT.bay.leastM,
    mostM: (widthM, bays) =>
      bays === 1
        ? clamp(FRONT_KIT.FCB.bayShare * widthM, FRONT_KIT.FCB.narrowBayM, FRONT_KIT.FCB.bayM)
        : FRONT_KIT.FCB.doorBayM,
    windowM: FRONT_KIT.FCB.bayWindowM
  },
  windowM: FRONT_KIT.FCB.wallWindowM,
  isEven: false,
  mayRaise: true,
  doorGap: 'middle',
  isBesideDoor: true,
  plinthMaxM: FRONT_KIT.levels.plinthM[1]
};
const APARTMENTS: BayedStyle = {
  setbackM: FRONT_KIT.setbackM.AP,
  bay: {
    leastM: FRONT_KIT.AP.leastBayM,
    mostM: () => FRONT_KIT.AP.bayM,
    windowM: FRONT_KIT.AP.windowM
  },
  windowM: FRONT_KIT.AP.windowM,
  isEven: true,
  mayRaise: false,
  doorGap: 'first',
  isBesideDoor: false,
  plinthMaxM: FRONT_KIT.levels.apartmentPlinthMaxM
};

type LayoutOf = (r: FrontRecord, s: FrontSite, limits: Limits) => Layout;

/** FCB and AP: bays side by side through the upper floors. */
const bayedLayout =
  (style: BayedStyle): LayoutOf =>
  (r, s, limits) => {
    const { widthM } = s;
    const usable = usableOf(s);
    const isCentre = r.doorSide === 'centre';
    const wantsUp = style.mayRaise && wantsRaisedDoor(r);
    const count = r.bay === 'none' ? 0 : Math.min(r.bays, limits.bays);
    const size = { leastM: style.bay.leastM, mostM: style.bay.mostM(widthM, r.bays) };
    const place = doorPlace(r, s);
    // over the pavement a door needs a gap between the bays only where they come down to the ground
    const needsGap = wantsUp || hasRoomsBelow(r);
    /** Bays with a gap for the door, and the door in it. */
    const withGap = (): { bays: Span[]; doorU: number } | null => {
      if (isCentre && count === 1) {
        // the bay to the right of it; without room there, the door goes to the side
        const beside = place.u + FRONT_KIT.entry.stretchM / 2;
        const row = bayRow([beside, usable[1]], { ...size, count, doorGap: null });
        if (row) return { bays: row.bays, doorU: place.u };
      }
      const doorGap = count > 1 && isCentre ? 'middle' : count > 1 ? style.doorGap : 'first';
      const row = bayRow(usable, { ...size, count, doorGap });
      if (!row?.doorGap) return null;
      const gap = row.doorGap;
      const isFirst = gap[0] < usable[0] + EPS;
      return {
        bays: row.bays,
        doorU: isFirst
          ? Math.min(middleOf(gap), usable[0] + FRONT_KIT.entry.fromEndM)
          : middleOf(gap)
      };
    };
    const beside = needsGap || (style.isBesideDoor && count === 1 && !isCentre) ? withGap() : null;
    // bays low enough to stand in the door's way are left out when they do not fit beside it
    const bays =
      beside?.bays ??
      (hasRoomsBelow(r) ? [] : (bayRow(usable, { ...size, count, doorGap: null })?.bays ?? []));
    const doorU = beside?.doorU ?? place.u;

    const stretches: Stretch[] = [];
    const open = (span: Span): void => {
      if (lengthOf(span) > EPS)
        stretches.push({ span, windowM: style.windowM, isEven: style.isEven });
    };
    let from = 0;
    for (const [left, right] of [...bays, [widthM, widthM] as Span]) {
      // the ends of the front beside a gap belong to the wall too
      if (needsGap && doorU > from && doorU < left) besideDoor(doorU, [from, left]).forEach(open);
      else open([from, left]);
      if (right > left) stretches.push({ span: [left, right], windowM: 0 });
      from = right;
    }
    return {
      doorU,
      isRaised: wantsUp && place.hasRoom && (bays.length === 0 || beside !== null),
      plinthMaxM: style.plinthMaxM,
      stretches,
      forward: bays.map((span) => ({
        part: 'bay',
        span,
        form: bayFormOf(r),
        outM: style.setbackM,
        windowM: style.bay.windowM,
        isSingle: style.isEven
      }))
    };
  };

/** MR: the broad half with the big windows forward over the garage, the door under the other. */
const marinaLayout: LayoutOf = (r, s) => {
  const { widthM } = s;
  const { doorHalf, doorWindowM, railWindowM, bayOutM } = FRONT_KIT.MR;
  const { stretchM } = FRONT_KIT.entry;
  const usable = usableOf(s);
  const place = doorPlace(r, s);
  const isRaised = wantsRaisedDoor(r) && place.hasRoom && widthM >= 2 * stretchM;
  const inWall = isRaised || hasRoomsBelow(r);
  // what is forward stands clear of a neighbour, and of a door that stands in the upper wall
  const half = Math.max(
    doorHalf * widthM,
    usable[0] > 0 ? usable[0] + stretchM : 0,
    inWall ? Math.min(place.u + stretchM / 2, widthM) : 0
  );
  // its cornice goes round it: at the end of the front there is no side for one
  const right = usable[1] < widthM ? usable[1] - FRONT_KIT.cornice.outM : widthM;
  const forwardSpan: Span = [half, right];
  const isBay = (r.bay === 'angled' || r.bay === 'round') && r.bays > 0;
  const baySpan: Span = [half + FRONT_KIT.leastM, usable[1] - FRONT_KIT.bay.endM];
  const base = { doorU: place.u, isRaised, plinthMaxM: FRONT_KIT.levels.plinthM[1] };
  const doorSide = (hasBalconies: boolean): Stretch[] =>
    (inWall ? besideDoor(place.u, [0, Math.min(half, widthM)]) : [[0, Math.min(half, widthM)]])
      .map((span): Stretch => ({ span: span as Span, windowM: doorWindowM, hasBalconies }))
      .filter(({ span }) => lengthOf(span) > EPS);
  const rest = (stretch: Omit<Stretch, 'span'>): Stretch[] =>
    widthM - half > EPS ? [{ span: [half, widthM], ...stretch }] : [];
  if (isBay && lengthOf(baySpan) >= FRONT_KIT.bay.leastM)
    return {
      ...base,
      stretches: [...doorSide(true), ...rest({ windowM: 0 })],
      forward: [
        {
          part: 'bay',
          span: baySpan,
          form: bayFormOf(r),
          outM: bayOutM,
          windowM: FRONT_KIT.FCB.bayWindowM,
          isLow: true
        }
      ]
    };
  const isForward = r.bay !== 'none' || r.overhang;
  if (isForward && lengthOf(forwardSpan) >= FRONT_KIT.bay.leastM)
    return {
      ...base,
      stretches: [...doorSide(false), ...rest({ windowM: 0 })],
      forward: [
        {
          part: 'projection',
          span: forwardSpan,
          outM: FRONT_KIT.setbackM.MR,
          windowM: railWindowM,
          hasBalconies: true
        }
      ]
    };
  return {
    ...base,
    stretches: [...doorSide(false), ...rest({ windowM: railWindowM, hasBalconies: true })],
    forward: []
  };
};

const LAYOUTS: Record<KitType, LayoutOf> = {
  FCB: bayedLayout(FLATS),
  AP: bayedLayout(APARTMENTS),
  MR: marinaLayout
};

/** The door: its opening, its stair, and whether it stands at the first floor. */
interface Entry {
  opening: Opening;
  stair: Omit<Parameters<typeof stairWedge>[0], 'tone'> | null;
}

function entryOf(
  r: FrontRecord,
  s: FrontSite,
  levels: Levels,
  o: { doorU: number; isRaised: boolean; wallV: number; limits: Limits }
): Entry {
  const { widthM, tallM, depthM } = FRONT_KIT.entry;
  const { slope, outM, inM, besideM, leastRiseM } = FRONT_KIT.stair;
  const { thickM } = FRONT_KIT.wall;
  const { leastM } = FRONT_KIT;
  const { pavementM, firstM, floorM, floors, isRooms } = levels;
  const [from, to] = [o.doorU - widthM / 2, o.doorU + widthM / 2];
  /** The most an opening may run into the house. */
  const bodyM = s.depthM + o.wallV - FRONT_KIT.bodyLeftM;
  const wished = depthM[r.entry];
  // not so deep that a sliver of wall is left behind it
  const sound = (m: number): number =>
    m > thickM - leastM + EPS ? Math.max(m, thickM + leastM) : m;
  const openingOf = (depth: number, lowM: number, highM: number, zeroM: number): Opening => ({
    part: depth > thickM ? 'tunnel' : 'recess',
    from,
    to,
    lowM,
    highM,
    depthM: depth,
    zeroM,
    arch: r.entry === 'tunnel'
  });
  /** The entry's own depth, or the least that will do where the house is too shallow for it. */
  const depthFor = (leastDepthM: number): number => {
    const depth = sound(Math.max(wished, leastDepthM));
    return depth <= bodyM ? depth : sound(leastDepthM);
  };

  const riseM = firstM - pavementM;
  const runM = riseM / slope;
  const roomOutM = Math.min(outM, s.toLotLineM - o.wallV);
  const insideM = Math.max(0, runM - roomOutM);
  const isRaised =
    o.isRaised &&
    floors > 0 &&
    riseM >= leastRiseM &&
    insideM <= (o.limits.stairInside ? inM : 0) + EPS &&
    sound(insideM + depthM.recessed) <= bodyM;
  if (isRaised) {
    const depth = depthFor(insideM + depthM.recessed);
    const atWallM = firstM - insideM * slope;
    return {
      // the stair's block fills the foot of the opening
      opening: openingOf(
        depth,
        atWallM - leastM,
        Math.min(firstM + tallM, firstM + floorM - leastM),
        firstM
      ),
      stair: {
        from: from - besideM,
        to: to + besideM,
        footV: o.wallV + Math.min(runM, roomOutM),
        topV: o.wallV - insideM,
        backV: o.wallV - depth - besideM,
        footM: pavementM,
        topM: firstM
      }
    };
  }
  const ceilingM = isRooms ? firstM + floorM : firstM;
  return {
    opening: openingOf(
      depthFor(Math.min(wished, depthM.recessed)),
      FOOT,
      Math.min(pavementM + tallM, ceilingM - leastM),
      pavementM
    ),
    stair: null
  };
}

/** The garage doors, in the wall the door leaves free; none with rooms on the lowest floor. */
function garagesOf(
  r: FrontRecord,
  s: FrontSite,
  levels: Levels,
  o: { door: Opening; limits: Limits; pavementAt(u: number): number }
): Opening[] {
  const g = FRONT_KIT.garage;
  const { endM } = FRONT_KIT.bay;
  if (r.garage === 'none' || levels.isRooms) return [];
  // none behind a neighbour's building
  const usable = usableOf(s);
  const free = (
    [
      [usable[0] + endM, o.door.from - endM],
      [o.door.to + endM, usable[1] - endM]
    ] as Span[]
  )
    .filter((span) => lengthOf(span) >= g.leastM)
    .sort((a, b) => lengthOf(b) - lengthOf(a) || a[0] - b[0]);
  if (free.length === 0) return [];
  const inMiddle = (span: Span, widthM: number): Span => {
    const width = Math.min(widthM, lengthOf(span));
    return [middleOf(span) - width / 2, middleOf(span) + width / 2];
  };
  const double = (span: Span): Span =>
    inMiddle(span, lengthOf(span) >= g.leastDoubleM ? g.doubleM : g.widthM);
  let spans: Span[];
  if (r.garage === 'single') spans = [inMiddle(free[0], g.widthM)];
  else if (r.garage === 'double')
    spans =
      lengthOf(free[0]) >= g.leastDoubleM
        ? [double(free[0])]
        : free.map((span) => inMiddle(span, g.widthM));
  else spans = free.map(double);
  return spans.slice(0, o.limits.garages).flatMap((span): Opening[] => {
    const zeroM = o.pavementAt(middleOf(span));
    const highM = Math.min(zeroM + g.tallM, levels.firstM - FRONT_KIT.leastM);
    if (highM - zeroM < g.leastTallM) return [];
    return [
      { part: 'garage', from: span[0], to: span[1], lowM: FOOT, highM, depthM: g.depthM, zeroM }
    ];
  });
}

const trianglesIn = (solids: readonly KitSolid[]): number =>
  solids.reduce((sum, s) => sum + s.faceOf.length, 0);

const SPACES = { recess, tunnel, garage: garageRecess };

/**
 * The front with these limits, and about how many triangles it has once it is joined to a body: its
 * own, and what the joining adds.
 */
function build(r: FrontRecord, s: FrontSite, limits: Limits): { front: Front; triangles: number } {
  const type = r.type as KitType;
  const isTurned = r.doorSide === 'right' && !s.corner;
  const tone = FRONT_KIT.tonePct[r.tone];
  const wallV = -FRONT_KIT.setbackM[type];
  const { widthM, roofM } = s;
  const turned = ([from, to]: Span): Span => (isTurned ? [widthM - to, widthM - from] : [from, to]);
  const at = (span: Span): { from: number; to: number } => {
    const [from, to] = turned(span);
    return { from, to };
  };
  const pavementAt = (u: number): number => s.pavementM(isTurned ? widthM - u : u);
  // the layout has the door on the left, the neighbour there with it
  const site = isTurned ? { ...s, roomLeftM: s.roomRightM, roomRightM: s.roomLeftM } : s;

  const { blankUnderM } = FRONT_KIT;
  const layout: Layout = s.corner
    ? {
        doorU: widthM / 2,
        isRaised: false,
        plinthMaxM: FRONT_KIT.levels.plinthM[1],
        stretches: [{ span: [0, widthM], windowM: FRONT_KIT.corner.windowM }],
        forward: []
      }
    : LAYOUTS[type](r, site, limits);
  const levels = levelsOf(r, roofM, pavementAt(layout.doorU), layout.plinthMaxM);
  const isBlank = widthM < blankUnderM.width || roofM - levels.pavementM < blankUnderM.height - EPS;

  const { cornice: corniceFlag } = FRONT_FLAG;
  const hasCornice = r.roof === 'cornice';
  const edgeFlag = hasCornice ? corniceFlag : 0;
  const add: KitSolid[] = [];
  const front: Front = {
    setbackM: -wallV + FRONT_KIT.wall.thickM - FRONT_KIT.wall.inBodyM,
    add,
    cut: [],
    doorZeroM: null,
    garageZeroM: null,
    doorU: null,
    garageU: null
  };
  const wall = (panels: Panel[], openings: Opening[], steps: CorniceStep[]): void => {
    add.push(mainWall({ widthM, wallV, topM: roofM, panels, openings, tone }));
    if (hasCornice && limits.isCorniceSolid)
      add.push(cornice({ widthM, wallV, roofM, tone, steps }));
  };
  if (isBlank) {
    const floors = { zeroM: FOOT, floorM: 0, topM: roofM };
    const look = wallLook(FRONT_KIND.wall, floors, tone, { flags: edgeFlag });
    wall([{ from: 0, to: widthM, lowM: FOOT, highM: roofM, look }], [], []);
    return { front, triangles: trianglesIn(add) };
  }

  const { firstM, floorM, floors, isRooms } = levels;
  const entry = s.corner ? null : entryOf(r, site, levels, { ...layout, wallV, limits });
  const garages = entry
    ? garagesOf(r, site, levels, { door: entry.opening, limits, pavementAt })
    : [];
  const openings = [...(entry ? [entry.opening] : []), ...garages].map((o): Opening => ({
    ...o,
    ...at([o.from, o.to])
  }));

  /** The least and the most of the pavement along a span, looked at every metre or closer. */
  const pavementAlong = ([from, to]: Span): Span => {
    const steps = Math.max(2, Math.ceil(to - from));
    const at = Array.from({ length: steps + 1 }, (_, k) =>
      pavementAt(from + ((to - from) * k) / steps)
    );
    return [Math.min(...at), Math.max(...at)];
  };
  /** The lowest floor of a span that the pavement leaves in the open; `floors` for none. */
  const openFloor = (span: Span): number => {
    const sunk = pavementAlong(span)[1] - FRONT_KIT.levels.sunkFloorM - firstM;
    return floorM > 0 ? clamp(Math.ceil(sunk / floorM - EPS), 0, floors) : floors;
  };
  /** The floors of a wall counted from the lowest open one. */
  const floorsFrom = (lowest: number, topM = roofM): Floors => ({
    zeroM: firstM + lowest * floorM,
    floorM,
    topM
  });
  const blank = (span: Span, lowM: number, highM: number): Panel => ({
    ...at(span),
    lowM,
    highM,
    look: wallLook(
      FRONT_KIND.wall,
      { zeroM: Math.min(levels.pavementM, highM), floorM: 0, topM: highM },
      tone,
      { flags: highM === roofM ? edgeFlag : 0 }
    )
  });
  const slabs: KitSolid[] = [];
  /**
   * The bands of a wall with a row of windows from floor `lowest` up: one, or with balconies the
   * floor that has them apart from those under and over it, for a rail is drawn on a whole face.
   */
  const bandsOf = (
    span: Span,
    o: { v: number; lowest: number; row: WindowRow; kind: number; hasBalconies?: boolean }
  ): Band[] => {
    const { v, lowest, row, kind } = o;
    const band = (from: number, to: number, flags = 0): Band => {
      const highM = to === floors ? roofM : firstM + to * floorM;
      const look = wallLook(kind, floorsFrom(from, highM), tone, {
        row,
        flags: flags | (to === floors ? edgeFlag : 0)
      });
      return { highM, look };
    };
    const { overFloorM, thickM, clearM } = FRONT_KIT.balcony;
    const leastM = pavementAlong(span)[1] + clearM + thickM - overFloorM;
    const floor = Math.max(lowest, Math.ceil((leastM - firstM) / floorM - EPS));
    const isRailed =
      o.hasBalconies && floor < floors && slabs.length + row.columns <= limits.balconies;
    if (!isRailed) return [band(lowest, floors)];
    const cellM = lengthOf(span) / row.columns;
    for (let k = 0; k < row.columns; k++) {
      const middleU = span[0] + (k + 0.5) * cellM;
      const place = at([middleU - row.windowM / 2, middleU + row.windowM / 2]);
      slabs.push(
        balcony({ ...place, wallV: v, floorM: firstM + floor * floorM + overFloorM, tone })
      );
    }
    return [
      ...(floor > lowest ? [band(lowest, floor)] : []),
      band(floor, floor + 1, FRONT_FLAG.rail),
      ...(floor + 1 < floors ? [band(floor + 1, floors)] : [])
    ];
  };
  /** Where a stretch is cut so that a climbing pavement hides less of it; never at the door. */
  const piecesOf = (span: Span): Span[] => {
    const [low, high] = pavementAlong(span);
    const count =
      openFloor(span) > 0
        ? Math.max(1, Math.ceil((high - low) / FRONT_KIT.windows.splitClimbM))
        : 1;
    const { leastM } = FRONT_KIT.windows;
    const door = entry && [
      entry.opening.from - FRONT_KIT.leastM,
      entry.opening.to + FRONT_KIT.leastM
    ];
    const seams: number[] = [span[0]];
    for (let k = 1; k < count; k++) {
      let u = span[0] + (lengthOf(span) * k) / count;
      if (door && u > door[0] && u < door[1])
        u = u < middleOf([door[0], door[1]]) ? door[0] : door[1];
      if (u - seams.at(-1)! >= leastM && span[1] - u >= leastM) seams.push(u);
    }
    return seams.map((from, k) => [from, seams[k + 1] ?? span[1]]);
  };
  /** The panels of a stretch from `lowM` to the roof, its windows from `leastFloor` up. */
  const panelsOf = (stretch: Stretch, lowM: number, leastFloor = 0): Panel[] => {
    const { span, windowM, hasBalconies } = stretch;
    if (windowM === 0) return [blank(span, lowM, roofM)];
    return piecesOf(span).flatMap((piece): Panel[] => {
      const lowest = Math.max(leastFloor, openFloor(piece));
      const row = windowRow(lengthOf(piece), windowM);
      const isShort = stretch.isEven && row.windowM < windowM - EPS;
      if (lowest >= floors || row.columns === 0 || isShort) return [blank(piece, lowM, roofM)];
      const kind = s.corner ? FRONT_KIND.side : FRONT_KIND.wall;
      const bands = bandsOf(piece, { v: wallV, lowest, row, kind, hasBalconies });
      return bands.map((band, k) => ({
        ...at(piece),
        lowM: k === 0 ? lowM : bands[k - 1].highM,
        ...band
      }));
    });
  };
  // a bay's underside meets the seam between two panels, and so cuts neither
  const seamM = firstM - FRONT_KIT.bay.underM;
  const upperLowM = isRooms ? FOOT : seamM;
  const isRaised = entry?.stair != null;
  // the door's own floor has no window over it: the door stands in it
  const takesFloor = entry !== null && (isRaised || isRooms);
  const panels = layout.stretches.flatMap((stretch): Panel[] => {
    const [from, to] = stretch.span;
    if (!takesFloor || layout.doorU <= from || layout.doorU >= to)
      return panelsOf(stretch, upperLowM);
    return [
      ...(isRaised && isRooms ? [blank(stretch.span, FOOT, seamM)] : []),
      ...panelsOf(stretch, isRaised ? seamM : FOOT, 1)
    ];
  });
  if (!isRooms) panels.unshift(blank([0, widthM], FOOT, seamM));
  // nothing stands forward where the pavement hides all of its floors
  const forward = layout.forward.filter((f) => openFloor(f.span) < floors);
  // the cornice goes round what reaches the roof edge
  const steps = forward
    .filter((f) => !(f.part === 'bay' && f.isLow))
    .map((f): CorniceStep => ({
      ...at(f.span),
      form: f.part === 'bay' ? f.form : 'square',
      outM: f.outM
    }))
    .sort((a, b) => a.from - b.from);
  wall(panels, openings, steps);

  for (const f of forward) {
    const lowM = isRooms && f.part === 'bay' ? FOOT : seamM;
    const lowest = openFloor(f.span);
    if (f.part === 'projection') {
      const { span, outM, hasBalconies } = f;
      const row = windowRow(lengthOf(span), f.windowM);
      const v = wallV + outM;
      const bands = bandsOf(span, { v, lowest, row, kind: FRONT_KIND.wall, hasBalconies });
      add.push(projection({ ...at(span), wallV, outM, lowM, tone, bands }));
      continue;
    }
    const topM = f.isLow ? roofM - FRONT_KIT.bay.underRoofM : roofM;
    add.push(
      bay({
        ...at(f.span),
        form: f.form,
        wallV,
        outM: f.outM,
        lowM,
        floors: floorsFrom(lowest, topM),
        windowM: f.windowM,
        isSingle: f.isSingle,
        tone,
        flags: f.isLow ? 0 : edgeFlag,
        roofed: f.isLow
      })
    );
  }

  add.push(...slabs);
  if (entry) {
    if (entry.stair)
      add.push(stairWedge({ ...entry.stair, ...at([entry.stair.from, entry.stair.to]), tone }));
    front.cut = openings.map((o) => SPACES[o.part](o, wallV, tone));
    front.doorZeroM = levels.pavementM;
    front.doorU = turned([layout.doorU, layout.doorU])[0];
    if (garages.length > 0) {
      const [first] = garages;
      front.garageZeroM = first.zeroM;
      front.garageU = middleOf(turned([first.from, first.to]));
    }
  }
  const { joiningTriangles: joining } = FRONT_KIT;
  const isSolid = hasCornice && limits.isCorniceSolid;
  const hasTunnel = openings.some((o) => o.part === 'tunnel');
  const triangles =
    trianglesIn(add) +
    (isRaised
      ? joining.stair + (isSolid ? joining.corniceWithStair : 0)
      : (isSolid ? joining.cornice : 0) + (hasTunnel ? joining.tunnel : 0)) +
    slabs.length * joining.balcony;
  return { front, triangles };
}

function checkSite(s: FrontSite): void {
  const numbers: [string, number, number][] = [
    ['width', s.widthM, 0.1],
    ['depth', s.depthM, 0.1],
    ['roof edge', s.roofM, FRONT_KIT.leastM - FRONT_KIT.footM],
    ['distance to the lot line', s.toLotLineM, 0],
    ['room at the left', s.roomLeftM, -Infinity],
    ['room at the right', s.roomRightM, -Infinity],
    ...[0, 0.5, 1].map((k): [string, number, number] => [
      'pavement',
      s.pavementM(k * s.widthM),
      -FRONT_KIT.footM
    ])
  ];
  for (const [name, value, least] of numbers)
    if (Number.isNaN(value) || Math.abs(value) === Infinity || value < least)
      throw new RangeError(`front kit: a ${name} of ${value} m`);
}

/** The kit has no such type yet. */
export class NoKitError extends Error {
  constructor(type: string) {
    super(`no kit for ${type}`);
  }
}

/**
 * The front of a house by its record, on its site. Where there is no room for one (a roof edge near
 * or under the pavement, or a very narrow side) it is a blank wall, with no door. It throws for a
 * site that is not in finite numbers and for a type it has no kit for.
 */
export function frontOf(r: FrontRecord, s: FrontSite): Front {
  if (!Object.hasOwn(LAYOUTS, r.type)) throw new NoKitError(r.type);
  checkSite(s);
  // too many triangles: first all garages but one go, then the cornice is only drawn, then the
  // balconies go, then a door whose stair runs inside comes down to the pavement, and bays go last
  let limits: Limits = {
    bays: Math.max(r.bays, 0),
    garages: 3,
    balconies: FRONT_KIT.balcony.most,
    isCorniceSolid: true,
    stairInside: true
  };
  for (;;) {
    const { front, triangles } = build(r, s, limits);
    if (triangles <= FRONT_KIT.triangles) return front;
    if (limits.garages > 1) limits = { ...limits, garages: 1 };
    else if (limits.isCorniceSolid) limits = { ...limits, isCorniceSolid: false };
    else if (limits.balconies > 0) limits = { ...limits, balconies: limits.balconies - 1 };
    else if (limits.stairInside) limits = { ...limits, stairInside: false };
    else if (limits.bays > 0) limits = { ...limits, bays: limits.bays - 1 };
    else return front;
  }
}
