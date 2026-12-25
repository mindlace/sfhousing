// How each type arranges a front along its width: the stretches of its wall, what stands forward of
// them and where the door is, always laid out with the door on the left.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';
import { clamp, EPS, hasRoomsBelow, lengthOf, middleOf, usableOf, type Span } from './levels.js';
import { doorPlace, wantsRaisedDoor, type Limits } from './openings.js';
import type { BayForm } from './parts.js';

export type KitType = keyof typeof FRONT_KIT.setbackM;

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
export interface Stretch {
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
export interface Layout {
  doorU: number;
  /** The door is to stand up a stair, and nothing stands before the wall there. */
  isRaised: boolean;
  /** The highest plinth under rooms on the lowest floor. */
  plinthMaxM: number;
  stretches: Stretch[];
  forward: Forward[];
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

export const LAYOUTS: Record<KitType, LayoutOf> = {
  FCB: bayedLayout(FLATS),
  AP: bayedLayout(APARTMENTS),
  MR: marinaLayout
};
