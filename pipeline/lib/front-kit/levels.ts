// Along and up a front: spans of it, the part free of its neighbours, and the heights of its floors.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { FrontSite } from './frame.js';

export const FOOT = -FRONT_KIT.footM;
export const EPS = 1e-6;

export type Span = readonly [from: number, to: number];

export const clamp = (v: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, v));
export const middleOf = ([from, to]: Span): number => (from + to) / 2;
/** The part of the front that no neighbour's building stands before; back to front for none. */
export const usableOf = (s: FrontSite): Span => [
  Math.max(0, -s.roomLeftM),
  s.widthM + Math.min(0, s.roomRightM)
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
  roofM: number;
}

export const hasRoomsBelow = (r: FrontRecord): boolean => r.garage === 'none' && !r.shop;

export function levelsOf(
  r: FrontRecord,
  roofM: number,
  pavementM: number,
  plinthMaxM: number
): Levels {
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
  // the lowest level takes what would make a floor too high, and a plinth gives what makes one too
  // low; alone, it is the whole height
  lowM = floors === 0 ? heightM : Math.max(lowM, heightM - floors * mostFloorM);
  if (isRooms) lowM = Math.max(0, Math.min(lowM, heightM - floors * leastFloorM));
  return {
    pavementM,
    isRooms,
    firstM: pavementM + lowM,
    floors,
    floorM: floors ? (heightM - lowM) / floors : 0,
    roofM
  };
}
