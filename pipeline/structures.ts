import type { LngLat } from './lib/decks/artifact';

/**
 * A bridge a hand-made model can stand with or replace. It is found by place, as the way of its
 * deck may run on over land: it is what lies within `withinM` of `along` for 100 m or more.
 */
export interface Structure {
  id: string;
  along: LngLat[];
  withinM: number;
}

export const STRUCTURES: readonly Structure[] = [
  {
    id: 'golden-gate-bridge',
    withinM: 40,
    along: [
      [-122.47657, 37.80805],
      [-122.47758, 37.81088],
      [-122.4796, 37.8281],
      [-122.47996, 37.83097],
      [-122.48085, 37.83231]
    ]
  },
  {
    id: 'bay-bridge-west',
    withinM: 40,
    along: [
      [-122.3672, 37.80816],
      [-122.38838, 37.78839]
    ]
  }
];
