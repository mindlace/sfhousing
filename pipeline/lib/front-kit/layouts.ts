// How each type arranges a front along its width: the stretches of its wall, what stands forward of
// them and where the door is, always laid out with the door on the left.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord, FrontType } from '../fronts/record.js';
import type { FrontSite } from './frame.js';
import { clamp, EPS, hasRoomsBelow, lengthOf, middleOf, usableOf, type Span } from './levels.js';
import { doorPlace, stretchOf, wantsRaisedDoor, type Limits } from './openings.js';
import type { BayForm } from './parts.js';
import { isLevelTo } from './roof-plan.js';

/** Bays side by side in a span, evenly spread, with room for the door in one of the gaps. */
interface BayRow {
  bays: Span[];
  /** The gap left for the door. */
  doorGap: Span | null;
}

function bayRow(
  [lo, hi]: Span,
  o: {
    count: number;
    leastM: number;
    mostM: number;
    doorGap: 'first' | 'middle' | null;
    /** The door's own stretch of the front. */
    doorM: number;
  }
): BayRow | null {
  const { endM, betweenM } = FRONT_KIT.bay;
  for (let count = o.count; count > 0; count--) {
    // the gaps run from the left end to the right one
    const door =
      o.doorGap === null ? -1 : o.doorGap === 'middle' ? Math.ceil(count / 2) % count : 0;
    const gaps = Array.from({ length: count + 1 }, (_, k) =>
      k === door ? o.doorM : k === 0 || k === count ? endM : betweenM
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
  /** Its window has uprights between its panes. */
  isWide?: boolean;
}

/** What stands forward of the main wall. */
export type Forward =
  | {
      part: 'bay';
      span: Span;
      form: BayForm;
      outM: number;
      windowM: number;
      isLow?: boolean;
      isSingle?: boolean;
      /** On one floor alone, before a wall that has its own windows. */
      isOriel?: boolean;
    }
  | {
      part: 'projection';
      span: Span;
      outM: number;
      windowM: number;
      isWide?: boolean;
      hasBalconies?: boolean;
    };

/** Where a type puts things, the door on the left, and what else is its own. */
export interface Layout {
  doorU: number;
  /** The door is to stand up a stair, and nothing stands before the wall there. */
  isRaised: boolean;
  /** The highest plinth under rooms on the lowest floor. */
  plinthMaxM: number;
  stretches: Stretch[];
  forward: Forward[];
  /** The entry stands in a low wing of its own at the left, up to here. */
  wingToM?: number;
  /** A porch across the front beside the stair. */
  hasVerandah?: boolean;
}

/** How far the main wall stands behind the front line. */
export function wallSetback(r: FrontRecord, isCorner: boolean): number {
  if (isCorner) return FRONT_KIT.corner.setbackM;
  const isFlat = r.bay === 'none' || r.bays === 0;
  if (r.type === 'SH' && isFlat) return FRONT_KIT.SH.flatSetbackM;
  if (r.type === 'MB' && isFlat && !r.overhang) return FRONT_KIT.MB.flatSetbackM;
  return FRONT_KIT.setbackM[r.type];
}

/** How deep a front with its wall this far back takes the body off behind its line. */
export const cutDepth = (setbackM: number): number =>
  setbackM + FRONT_KIT.wall.thickM - FRONT_KIT.wall.inBodyM;

/**
 * The span a part forward across the whole front takes: with room for its cornice by a neighbour.
 */
const wholeSpan = (s: FrontSite): Span => {
  const [left, right] = usableOf(s);
  const { outM } = FRONT_KIT.cornice;
  return [left > 0 ? left + outM : 0, right < s.widthM ? right - outM : s.widthM];
};

/**
 * A door over which there are bays, in the middle under one or between two, if a garage still fits.
 */
function underBays(doorU: number, bays: readonly Span[], [left, right]: Span): number {
  const half = FRONT_KIT.entry.widthM / 2;
  const over = bays.find(([from, to]) => doorU + half > from + EPS && doorU - half < to - EPS);
  if (!over) return doorU;
  const middle = middleOf(over);
  const { endM } = FRONT_KIT.bay;
  const beside = Math.max(middle - left, right - middle) - half - 2 * endM;
  return beside >= FRONT_KIT.garage.leastM ? middle : doorU;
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
  /** That of a front with no bays, where it is another. */
  flatWindowM?: number;
  hasBalconies?: boolean;
  /** With no bays, one that hangs over has its whole upper front out. */
  mayHang?: boolean;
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

/** A house with a lone bay beside its door, or none. */
const houses = (type: 'GB' | 'CT' | 'DH'): BayedStyle => ({
  ...FLATS,
  setbackM: FRONT_KIT.setbackM[type],
  bay: {
    ...FLATS.bay,
    mostM: (widthM) => {
      const { bayShare, narrowBayM, bayM } = FRONT_KIT[type];
      return clamp(bayShare * widthM, narrowBayM, bayM);
    }
  },
  windowM: FRONT_KIT[type].wallWindowM,
  flatWindowM: FRONT_KIT[type].broadWindowM
});
const SHOPS: BayedStyle = {
  ...APARTMENTS,
  setbackM: FRONT_KIT.setbackM.SH,
  bay: { ...FLATS.bay, mostM: () => FRONT_KIT.SH.bayM },
  windowM: FRONT_KIT.SH.windowM,
  isEven: false
};
const MODERN_BLOCKS: BayedStyle = {
  ...APARTMENTS,
  setbackM: FRONT_KIT.setbackM.MB,
  bay: { ...FLATS.bay, mostM: () => FRONT_KIT.MB.bayM, windowM: FRONT_KIT.MB.windowM },
  windowM: FRONT_KIT.MB.windowM,
  isEven: false,
  hasBalconies: true,
  mayHang: true
};
const COMMERCIAL: BayedStyle = {
  ...APARTMENTS,
  setbackM: FRONT_KIT.setbackM.CO,
  windowM: FRONT_KIT.CO.windowM,
  isEven: false
};
const CRAFTSMAN: BayedStyle = {
  ...FLATS,
  setbackM: FRONT_KIT.setbackM.CR,
  windowM: FRONT_KIT.CR.windowM
};

type LayoutOf = (r: FrontRecord, s: FrontSite, limits: Limits) => Layout;

/** Most types: bays side by side through the upper floors. */
const bayedLayout =
  (style: BayedStyle): LayoutOf =>
  (r, s, limits) => {
    const { widthM } = s;
    const usable = usableOf(s);
    const isCentre = r.doorSide === 'centre';
    const wantsUp = style.mayRaise && wantsRaisedDoor(r);
    const count = r.bay === 'none' ? 0 : Math.min(r.bays, limits.bays);
    const doorM = stretchOf(wantsUp);
    const size = { leastM: style.bay.leastM, mostM: style.bay.mostM(widthM, r.bays), doorM };
    const place = doorPlace(r, s, wantsUp);
    // over the pavement a door needs a gap between the bays only where they come down to the ground
    const needsGap = wantsUp || hasRoomsBelow(r);
    /** Bays with a gap for the door, and the door in it. */
    const withGap = (): { bays: Span[]; doorU: number } | null => {
      if (isCentre && count === 1) {
        // the bay to the right of it; without room there, the door goes to the side
        const beside = place.u + doorM / 2;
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
          ? Math.min(middleOf(gap), usable[0] + Math.max(FRONT_KIT.entry.fromEndM, doorM / 2))
          : middleOf(gap)
      };
    };
    const isHung = r.bay === 'full' || (style.mayHang && r.overhang && count === 0);
    const isWhole = isHung && !needsGap && lengthOf(wholeSpan(s)) >= style.bay.leastM;
    // bays low enough to stand in the door's way are left out when they do not fit beside it
    const side = hasRoomsBelow(r) ? null : bayRow(usable, { ...size, count, doorGap: null });
    const gapped = needsGap || (style.isBesideDoor && count > 0) ? withGap() : null;
    // over a door at the pavement, a gap is not worth a bay
    const isWorth = needsGap || gapped?.bays.length === side?.bays.length;
    const beside = isWhole || !isWorth ? null : gapped;
    const bays = isWhole ? [] : (beside?.bays ?? side?.bays ?? []);
    const doorU = beside?.doorU ?? (needsGap ? place.u : underBays(place.u, bays, usable));
    if (isWhole)
      return {
        doorU,
        isRaised: false,
        plinthMaxM: style.plinthMaxM,
        stretches: [{ span: [0, widthM], windowM: 0 }],
        forward: [
          {
            part: 'projection',
            span: wholeSpan(s),
            outM: style.setbackM,
            windowM: style.windowM
          }
        ]
      };

    const { isEven, hasBalconies } = style;
    const wallWindowM = bays.length ? style.windowM : (style.flatWindowM ?? style.windowM);
    const stretches: Stretch[] = [];
    const open = (span: Span): void => {
      if (lengthOf(span) > EPS)
        stretches.push({ span, windowM: wallWindowM, isEven, hasBalconies });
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

/** What differs between the types with the door on one side and the rooms on the other. */
interface HalvesStyle {
  setbackM: number;
  /** The door's side, a share of the front. */
  doorShare: number;
  doorWindowM: number;
  windowM: number;
  isWide?: boolean;
  bay: { outM: number; windowM: number; isOriel?: boolean } | null;
  /** The rooms stand forward of the door's side. */
  forward: 'never' | 'by record' | 'always';
  hasBalconies: boolean;
  mayRaise: boolean;
  /** Its door is up a stair whatever way in lies behind it. */
  isUpstairs?: boolean;
}

const MARINA: HalvesStyle = {
  setbackM: FRONT_KIT.setbackM.MR,
  doorShare: FRONT_KIT.MR.doorHalf,
  doorWindowM: FRONT_KIT.MR.doorWindowM,
  windowM: FRONT_KIT.MR.railWindowM,
  bay: { outM: FRONT_KIT.MR.bayOutM, windowM: FRONT_KIT.FCB.bayWindowM },
  forward: 'by record',
  hasBalconies: true,
  mayRaise: true
};
const SUNSET: HalvesStyle = {
  setbackM: FRONT_KIT.setbackM.SS,
  doorShare: FRONT_KIT.SS.doorShare,
  doorWindowM: FRONT_KIT.SS.doorWindowM,
  windowM: FRONT_KIT.SS.windowM,
  isWide: true,
  bay: { outM: FRONT_KIT.SS.bayOutM, windowM: FRONT_KIT.SS.bayWindowM },
  forward: 'never',
  hasBalconies: false,
  mayRaise: true,
  isUpstairs: true
};
const FLAT_CITY: HalvesStyle = {
  setbackM: FRONT_KIT.setbackM.FC,
  doorShare: FRONT_KIT.FC.doorShare,
  doorWindowM: FRONT_KIT.FC.doorWindowM,
  windowM: FRONT_KIT.FC.windowM,
  isWide: true,
  bay: { outM: FRONT_KIT.FC.oriel.outM, windowM: FRONT_KIT.FCB.bayWindowM, isOriel: true },
  forward: 'never',
  hasBalconies: false,
  mayRaise: true
};
const PLAIN_BOX: HalvesStyle = {
  setbackM: FRONT_KIT.setbackM.PB,
  doorShare: FRONT_KIT.PB.doorShare,
  doorWindowM: FRONT_KIT.PB.doorWindowM,
  windowM: FRONT_KIT.PB.windowM,
  bay: null,
  forward: 'always',
  hasBalconies: false,
  mayRaise: false
};
const OVER_GARAGE: HalvesStyle = {
  ...PLAIN_BOX,
  setbackM: FRONT_KIT.setbackM.OG,
  doorShare: FRONT_KIT.OG.doorShare,
  doorWindowM: FRONT_KIT.OG.doorWindowM,
  windowM: FRONT_KIT.OG.windowM,
  isWide: true
};

/** The door and a narrow window on one side, the rooms over the garage on the other. */
const halvesLayout =
  (style: HalvesStyle): LayoutOf =>
  (r, s, limits) => {
    const { widthM } = s;
    const { doorWindowM, windowM, isWide, hasBalconies } = style;
    const usable = usableOf(s);
    const wantsUp =
      style.mayRaise && (style.isUpstairs ? r.stair !== 'inside' : wantsRaisedDoor(r));
    const stretchM = stretchOf(wantsUp);
    const place = doorPlace(r, s, wantsUp);
    const isRaised = wantsUp && place.hasRoom && widthM >= 2 * stretchM;
    const inWall = isRaised || hasRoomsBelow(r);
    // what is forward stands clear of a neighbour, and of a door that stands in the upper wall
    const half = Math.max(
      style.doorShare * widthM,
      usable[0] > 0 ? usable[0] + stretchM : 0,
      inWall ? Math.min(place.u + stretchM / 2, widthM) : 0
    );
    // its cornice goes round it: at the end of the front there is no side for one
    const right = usable[1] < widthM ? usable[1] - FRONT_KIT.cornice.outM : widthM;
    const forwardSpan: Span =
      r.bay === 'full' && !inWall && style.forward === 'by record' ? wholeSpan(s) : [half, right];
    const baySpan: Span = [half + FRONT_KIT.leastM, usable[1] - FRONT_KIT.bay.endM];
    const { bay } = style;
    const isBay =
      bay !== null &&
      (r.bay === 'angled' ||
        r.bay === 'round' ||
        (r.bay !== 'none' && style.forward === 'never')) &&
      Math.min(r.bays, limits.bays) > 0 &&
      lengthOf(baySpan) >= FRONT_KIT.bay.leastM;
    const base = { doorU: place.u, isRaised, plinthMaxM: FRONT_KIT.levels.plinthM[1] };
    const doorSide = (balconies: boolean): Stretch[] =>
      (inWall ? besideDoor(place.u, [0, Math.min(half, widthM)]) : [[0, Math.min(half, widthM)]])
        .map((span): Stretch => ({
          span: span as Span,
          windowM: doorWindowM,
          hasBalconies: balconies
        }))
        .filter(({ span }) => lengthOf(span) > EPS);
    const rest = (stretch: Omit<Stretch, 'span'>): Stretch[] =>
      widthM - half > EPS ? [{ span: [half, widthM], ...stretch }] : [];
    if (isBay) {
      const mostM = FRONT_KIT.FCB.bayM;
      const middle = middleOf(baySpan);
      const wide = Math.min(lengthOf(baySpan), mostM);
      return {
        ...base,
        stretches: [
          ...doorSide(hasBalconies),
          ...rest(bay.isOriel ? { windowM: FRONT_KIT.FC.doorWindowM + 0.4 } : { windowM: 0 })
        ],
        forward: [
          {
            part: 'bay',
            span: style === MARINA ? baySpan : [middle - wide / 2, middle + wide / 2],
            form: bayFormOf(r),
            outM: bay.outM,
            windowM: bay.windowM,
            isLow: true,
            isOriel: bay.isOriel
          }
        ]
      };
    }
    const isForward =
      style.forward === 'always' ||
      (style.forward === 'by record' && (r.bay !== 'none' || r.overhang));
    if (isForward && lengthOf(forwardSpan) >= FRONT_KIT.bay.leastM)
      return {
        ...base,
        stretches: [...doorSide(false), ...rest({ windowM: 0 })],
        forward: [
          {
            part: 'projection',
            span: forwardSpan,
            outM: style.setbackM,
            windowM,
            isWide,
            hasBalconies
          }
        ]
      };
    return {
      ...base,
      stretches: [...doorSide(false), ...rest({ windowM, isWide, hasBalconies })],
      forward: []
    };
  };

/** OG: the whole upper floor forward of the garage, the entry in a low wing beside it. */
const wingLayout: LayoutOf = (r, s, limits) => {
  const { wing, leastDepthM, leastUpperM, windowM } = FRONT_KIT.OG;
  const { widthM } = s;
  const to = clamp(wing.share * widthM, wing.widthM[0], wing.widthM[1]);
  const [left, right] = usableOf(s);
  const lowM = FRONT_KIT.setbackM.OG + wing.behindM + wing.deepM;
  const hasRoom =
    limits.hasWing &&
    left <= 0 &&
    right >= widthM &&
    r.doorSide !== 'centre' &&
    widthM - to >= leastUpperM &&
    s.depthM >= leastDepthM &&
    isLevelTo(s, lowM + 0.5);
  if (!hasRoom) return halvesLayout(OVER_GARAGE)(r, s, limits);
  return {
    doorU: to / 2,
    isRaised: false,
    plinthMaxM: FRONT_KIT.levels.plinthM[1],
    stretches: [{ span: [to, widthM], windowM: 0 }],
    forward: [
      {
        part: 'projection',
        span: [to, widthM],
        outM: FRONT_KIT.setbackM.OG,
        windowM,
        isWide: true
      }
    ],
    wingToM: to
  };
};

/** CR: a porch across the front, always up a stair where there is room for one. */
const porchLayout: LayoutOf = (r, s, limits) => ({
  ...bayedLayout(CRAFTSMAN)(
    { ...r, bay: 'none', bays: 0, stair: 'straight', entry: 'porch' },
    s,
    limits
  ),
  hasVerandah: true
});

/** The types whose door may stand up a stair before the wall. */
export const RAISED_DOOR_TYPES: ReadonlySet<FrontType> = new Set<FrontType>([
  'GB',
  'CT',
  'FC',
  'FCB',
  'DH',
  'MR',
  'SS',
  'CR'
]);

export const LAYOUTS: Record<FrontType, LayoutOf> = {
  GB: bayedLayout(houses('GB')),
  CT: bayedLayout(houses('CT')),
  FC: halvesLayout(FLAT_CITY),
  FCB: bayedLayout(FLATS),
  SH: bayedLayout(SHOPS),
  DH: bayedLayout(houses('DH')),
  MR: halvesLayout(MARINA),
  SS: halvesLayout(SUNSET),
  OG: wingLayout,
  PB: halvesLayout(PLAIN_BOX),
  MB: bayedLayout(MODERN_BLOCKS),
  AP: bayedLayout(APARTMENTS),
  CO: bayedLayout(COMMERCIAL),
  CR: porchLayout
};
