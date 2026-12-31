import type { LngLat } from './lib/decks/artifact';

/**
 * A bridge a hand-made model can stand with or replace. It is found by place, as the way of its
 * deck may run on over land: it is what lies within `withinM` of `along` for 100 m or more. With
 * `twoRoads` a gap that runs on from the lower road is part of it there, however short.
 */
export interface Structure {
  id: string;
  along: LngLat[];
  withinM: number;
  /**
   * Two roads, one over the other, whose place is measured: how far each side is from `along`,
   * which is the axis, and how far the lower road lies under the upper one.
   */
  twoRoads?: { upperSideM: number; lowerSideM: number; lowerDownM: number };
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
    twoRoads: { upperSideM: 11.1, lowerSideM: 9.3, lowerDownM: 8.05 },
    // from anchorage to anchorage: X 1447 and X -1680, where X 0 is the central one
    along: [
      [-122.3671971, 37.8081212],
      [-122.3901916, 37.7866551]
    ]
  }
];
