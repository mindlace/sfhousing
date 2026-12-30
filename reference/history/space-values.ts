import type { SpaceQuestion } from './space';

/** The name a judgment has on a thing's item; its chance, what decided it and, by a rule, why follow. */
export const SPACE_VALUE: Record<SpaceQuestion, string> = {
  adds_floor_area: 'addsFloorArea',
  removes_floor_area: 'removesFloorArea',
  changes_use: 'changesUse',
  homes_from_garage: 'homesFromGarage'
};

/** The stories a permit's form adds, on the item of one judged to add floor area. */
export const STORIES_ADDED = 'storiesAdded';

/** Why a permit over the garage bar, and not under `unsureFrom` of a change of use, changes none. */
export const GARAGE_ONLY = 'garage or storage made into homes: none of the seven uses changes';
