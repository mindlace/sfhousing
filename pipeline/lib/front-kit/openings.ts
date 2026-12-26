// The openings of a front's wall: where the door stands and by what stair, and the garage doors.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';
import {
  clamp,
  EPS,
  FOOT,
  groundOf,
  hasRoomsBelow,
  lengthOf,
  middleOf,
  usableOf,
  type Levels,
  type Span
} from './levels.js';
import type { Opening, stairWedge } from './parts.js';

/** Fewer things on a front that would have too many triangles. */
export interface Limits {
  bays: number;
  garages: number;
  balconies: number;
  /** The cornice stands out; else it is only drawn. */
  isCorniceSolid: boolean;
  /** A small roof over the door, a shop's awning, the piers of a porch. */
  hasExtras: boolean;
  /** The porch across a front has a roof, where a floor stands over it. */
  hasPorchRoof: boolean;
  /** Long bare stretches of the lowest wall beside a door or a garage have windows. */
  hasGroundWindows: boolean;
  /** A dormer, or a parapet's shape. */
  hasOrnament: boolean;
  /** The entry may stand in a low wing. */
  hasWing: boolean;
  /** A stair may run on into the house, through the wall. */
  stairInside: boolean;
  /** A corner side has windows on its lowest floor. */
  hasCornerWindows: boolean;
  /** Tall upper floors are drawn as more of them (`levelsOf`). */
  partsTall: boolean;
  /** On a corner side under the main front's roof edge, the upper floors of that; else null. */
  mainFloors: number | null;
}

export const wantsRaisedDoor = (r: FrontRecord): boolean =>
  hasRoomsBelow(r) ||
  ((r.doorLevel === 'upper' || r.stair === 'straight' || r.stair === 'side') &&
    r.entry !== 'tunnel' &&
    r.stair !== 'inside');

/** The front a door takes up, up a stair or not. */
export const stretchOf = (isRaised: boolean): number =>
  isRaised ? FRONT_KIT.entry.raisedStretchM : FRONT_KIT.entry.stretchM;

/** Where a door stands that no bay moves: clear of the neighbours, where there is room for it. */
export function doorPlace(
  r: FrontRecord,
  s: FrontSite,
  isRaised: boolean
): { u: number; hasRoom: boolean } {
  const { fromEndM } = FRONT_KIT.entry;
  const stretchM = stretchOf(isRaised);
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

/** The door: its opening, its stair, and whether it stands at the first floor. */
export interface Entry {
  opening: Opening;
  stair: Omit<Parameters<typeof stairWedge>[0], 'tone'> | null;
}

export function entryOf(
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
    arch: r.entry === 'tunnel' || r.type === 'SS'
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
export function garagesOf(
  r: FrontRecord,
  s: FrontSite,
  levels: Levels,
  /** `fromU`: where the wall they stand in begins, for one that is not the door's. */
  o: { door: Opening; limits: Limits; fromU?: number; pavementAt(u: number): number }
): Opening[] {
  const g = FRONT_KIT.garage;
  const { endM } = FRONT_KIT.bay;
  if (levels.isRooms || groundOf(r) !== 'garage') return [];
  // none behind a neighbour's building
  const usable = usableOf(s);
  const free = (
    [
      [usable[0] + endM, o.door.from - endM],
      [Math.max(o.door.to, o.fromU ?? 0) + endM, usable[1] - endM]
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
  if (r.garage === 'single' || r.garage === 'none') spans = [inMiddle(free[0], g.widthM)];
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
