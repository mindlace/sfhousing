/** Thresholds of the bridge decks. */
export const DECKS = {
  /** An end whose top is no more than this above the ground has landed. */
  landedM: 0.3,
  /** How far the road past an end is followed. */
  approachM: 100,
  /** A basemap bridge this near one of Overture's is the same bridge. */
  matchM: 5,
  /** The longest stretch with no flag between two bridges that is offered as one. */
  gapM: 150,
  /**
   * A place on each gap that was looked at and is a bridge, though it is longer or ends at another
   * paint: the Transbay bus ramp, and Sterling Street's ramp on to the Bay Bridge.
   */
  joinedGaps: [
    [-122.394, 37.785],
    [-122.39127, 37.78564]
  ]
} as const;
