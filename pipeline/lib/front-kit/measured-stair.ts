// The record of a guessed house whose stair the LiDAR has: its door goes where the stair is. This
// is the one place where a measurement changes a record. It is in the kit and not in the `fronts`
// command because only the kit reads the survey: the stair that clears the body's ground is the one
// that places the door.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import { RAISED_DOOR_TYPES } from './layouts.js';
import type { LowPart } from './low-before.js';
import { wantsRaisedDoor } from './openings.js';

/** Where the kit puts a door on each side, along the front. */
const doorPlaces = (lengthM: number): [FrontRecord['doorSide'], number][] => {
  const { fromEndM } = FRONT_KIT.entry;
  return [
    ['left', fromEndM],
    ['centre', lengthM / 2],
    ['right', lengthM - fromEndM]
  ];
};

/**
 * The record with its door at the side nearest to the stair, up a stair if its type can have one.
 * A read record stays as it was read.
 */
export function recordAtStair(
  r: FrontRecord,
  { lengthM, middleU }: { lengthM: number } & Pick<LowPart, 'middleU'>
): FrontRecord {
  if (r.source === 'read') return r;
  const offM = (u: number): number => Math.abs(u - middleU);
  const [[doorSide]] = doorPlaces(lengthM).sort(([, a], [, b]) => offM(a) - offM(b));
  const moved = { ...r, doorSide };
  if (!RAISED_DOOR_TYPES.has(r.type) || wantsRaisedDoor(r)) return moved;
  // a tunnel has its stair behind the wall
  const entry = r.entry === 'tunnel' ? 'recessed' : r.entry;
  return { ...moved, doorLevel: 'upper', stair: 'straight', entry };
}
