// Along and up a front: spans of it, the part free of its neighbours, and the heights of its
// floors.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';

export const FOOT = -FRONT_KIT.footM;
export const EPS = 1e-6;

export type Span = readonly [from: number, to: number];

export const clamp = (v: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, v));
export const middleOf = ([from, to]: Span): number => (from + to) / 2;
/**
 * The part of the front that no neighbour's building stands before; back to front for none. A wall
 * that passes its end by a rounding is a shared one.
 */
export const usableOf = (s: FrontSite): Span => [
  s.roomLeftM < -EPS ? -s.roomLeftM : 0,
  s.widthM + (s.roomRightM < -EPS ? s.roomRightM : 0)
];
export const lengthOf = ([from, to]: Span): number => to - from;

/** The heights of a front, above the base. */
export interface Levels {
  /** The pavement the floors count from. */
  pavementM: number;
  /** Whether rooms are on the lowest floor, on a plinth, and not a garage or a shop. */
  isRooms: boolean;
  /** The first floor of rooms, how many there are, and the height of each. */
  firstM: number;
  floors: number;
  floorM: number;
  /** They are more than the record has, whose own would be too tall. */
  isParted: boolean;
  roofM: number;
}

/** These stand over a garage whatever their record says: it is what makes the type. */
const OVER_GARAGE: ReadonlySet<FrontRecord['type']> = new Set(['SS', 'OG', 'PB']);

/** What the lowest level holds. */
export type Ground = 'rooms' | 'garage' | 'shop';
export function groundOf(r: FrontRecord): Ground {
  if (r.shop || r.type === 'SH' || (r.type === 'CO' && r.floors === 1)) return 'shop';
  return r.garage !== 'none' || OVER_GARAGE.has(r.type) ? 'garage' : 'rooms';
}
export const hasRoomsBelow = (r: FrontRecord): boolean => groundOf(r) === 'rooms';

/** One floor of rooms up a stair makes these: a low one stands over a basement. */
const OVER_BASEMENT: ReadonlySet<FrontRecord['type']> = new Set(['CT', 'CR']);

export function levelsOf(
  r: FrontRecord,
  o: {
    /** The top of the front's wall: under the roof edge where a gable's eaves are. */
    roofM: number;
    /** The roof edge at the street, to which a record's floors are counted. */
    edgeM: number;
    pavementM: number;
    plinthMaxM: number;
    /** Its door stands up a stair. */
    isRaised: boolean;
    /** Upper floors of `levels.tallM` or more are drawn as more of them. */
    partsTall: boolean;
    /**
     * On a corner side that shares the main front's roof edge, the upper floors of that: tall ones
     * are parted here into as many where they have the room, never into more. Else null.
     */
    mainFloors?: number | null;
  }
): Levels {
  const { roofM, pavementM, isRaised } = o;
  const { roomsM, baseM, shopM, roomsOnPlinthM, plinthM, stairPlinthM, basementM, underEavesM } =
    FRONT_KIT.levels;
  const { tallM, leastPartedM } = FRONT_KIT.levels;
  const mostFloorM = FRONT_KIT.floorM[1];
  const heightM = roofM - pavementM;
  const toEdgeM = Math.max(heightM, o.edgeM - pavementM);
  // the roof over the eaves gives the rooms under it what their wall is short of
  const leastFloorM = toEdgeM > heightM + EPS ? underEavesM : FRONT_KIT.floorM[0];
  const storeys = clamp(
    r.floors,
    Math.ceil(heightM / mostFloorM - EPS),
    Math.max(
      1,
      Math.min(
        Math.floor(toEdgeM / FRONT_KIT.floorM[0] + EPS),
        Math.floor(heightM / leastFloorM + EPS)
      )
    )
  );
  const ground = groundOf(r);
  const isRooms = ground === 'rooms';
  const hasBasement =
    storeys === 1 &&
    isRaised &&
    ground === 'garage' &&
    OVER_BASEMENT.has(r.type) &&
    toEdgeM >= basementM[0] + FRONT_KIT.floorM[0] - EPS &&
    heightM >= basementM[0] + leastFloorM - EPS;
  const [leastLowM, mostLowM] = ground === 'shop' ? shopM : baseM;
  const ownFloors = isRooms || hasBasement ? storeys : storeys - 1;
  let floors = ownFloors;
  let lowM = isRooms
    ? clamp(heightM - floors * roomsOnPlinthM, isRaised ? stairPlinthM : plinthM[0], o.plinthMaxM)
    : hasBasement
      ? // under eaves too the rooms have a floor's height up to the roof edge
        Math.min(basementM[1], toEdgeM - FRONT_KIT.floorM[0])
      : clamp(heightM - floors * roomsM, leastLowM, mostLowM);
  // here and nowhere else a front gets more floors than its record: all that is drawn on it is
  // counted from these. A CO of one floor is one storey by design
  if (floors > 0 && o.partsTall && !(r.type === 'CO' && r.floors === 1)) {
    const upperM = heightM - lowM;
    const hasRoom = (n: number): boolean => upperM / n >= leastPartedM - EPS;
    const { mainFloors = null } = o;
    if (mainFloors !== null && mainFloors > floors && hasRoom(mainFloors)) floors = mainFloors;
    const most = mainFloors ?? Infinity;
    while (floors < most && upperM / floors >= tallM - EPS && hasRoom(floors + 1)) floors++;
  }
  // the lowest level takes what would make a floor too high and gives what makes one too low;
  // alone, it is the whole height
  lowM =
    floors === 0
      ? heightM
      : clamp(lowM, heightM - floors * mostFloorM, heightM - floors * leastFloorM);
  return {
    pavementM,
    isRooms,
    firstM: pavementM + lowM,
    floors,
    floorM: floors ? (heightM - lowM) / floors : 0,
    isParted: floors > ownFloors,
    roofM
  };
}
