/**
 * Thresholds of the bridge decks. Their canonical JSON is hashed into the bridge-decks artifact's
 * inputs, so a change here makes the recorded decks stale.
 */
export const DECKS = {
  /** An end whose top is no more than this above the ground has landed. */
  landedM: 0.3,
  /** Metres from one place where a deck is read to the next. */
  stationM: 2,
  /** How far the road past an end is followed. */
  approachM: 100,
  /** A basemap bridge this near one of Overture's is the same bridge. */
  matchM: 5,
  /** The longest stretch with no flag between two bridges that is offered as one. */
  gapM: 150,
  /**
   * A place on each gap that was looked at and is a bridge, though it is longer or ends at another
   * paint: Sterling Street's ramp on to the Bay Bridge. The road between the two short bridges of
   * the Transbay bus ramp, 218 m at (-122.394, 37.785), is not listed: the cloud shows it on the
   * ground, and nothing over it but decks to its side.
   */
  joinedGaps: [[-122.39127, 37.78564]],
  /** An unseen stretch up to this long is filled in from both its sides, and no more. */
  fillM: 150,
  /** A deck may climb this steeply at no cost; a sudden step past it is not the deck. */
  freeGrade: 0.1,
  /** What a bend counts for beside a reading: the second difference over 4 m. */
  smoothing: 60,
  /** What thinning may move a line by, along the ground or in height. */
  simplifyM: 0.1,
  /** A run that is never more than this over the ground has no slab. */
  onGroundM: 1,
  /**
   * An unclassified surface that is a deck: this high over the ground, at least `points` within
   * `flatM` of height, `share` of all within `withinM` of the line and of that height, and no more
   * than `stepM` from one station to the next beside the free grade. Trees and hedges fail it.
   */
  strip: { fromM: 2, toM: 20, withinM: 1.5, points: 8, flatM: 0.25, share: 0.6, stepM: 0.3 },
  /**
   * A deck under another: the densest layer this far below it, among the points within `withinM`
   * of the line, as the median over `eitherWayM` along it; `elseM` below where none shows.
   */
  lower: { withinM: 15, fromM: 5.5, toM: 10.5, points: 8, flatM: 0.3, eitherWayM: 30, elseM: 8 },
  /** A worked-out top's least height over what it crosses: measured decks' lowest tenth. */
  clearM: { road: 6.4, rail: 6.4, path: 3.5 },
  /** Where no width was measured: the median of those that were. */
  widthM: { highway: 14.8, link: 9.3, major: 10.3, minor: 10.3, service: 10.3, rail: 3, path: 3 }
} as const;
