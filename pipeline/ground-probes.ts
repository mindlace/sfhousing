/**
 * What V44 holds a live ground grid to. Apart from ground-config.ts, whose bytes are in the
 * `ground-surface` artifact's code hash: a probe is no input to the surface.
 */

/** Places of known height: metres NAVD88, and how far off the grid may be. */
export const GROUND_PROBES = [
  { name: 'ocean', lng: -122.52, lat: 37.76, metres: 1, tolerance: 0 },
  { name: 'bay', lng: -122.37, lat: 37.79, metres: 1, tolerance: 0 },
  { name: 'Lake Merced', lng: -122.4941, lat: 37.7191, metres: 5.7, tolerance: 0.5 },
  { name: 'Twin Peaks', lng: -122.44771, lat: 37.75163, metres: 281, tolerance: 2 },
  { name: 'Mount Davidson', lng: -122.45475, lat: 37.73833, metres: 283, tolerance: 2 },
  { name: 'Pier 30-32', lng: -122.386, lat: 37.7865, metres: 3.8, tolerance: 0.5 }
] as const;

/**
 * Lines [lng, lat] where the ground runs at a straight grade: three along Geary under Fillmore, and
 * Blanken Avenue under 101, which is laid by hand (GROUND.streetsUnder).
 */
export const GRADE_PROBES: readonly (readonly [number, number])[][] = [
  [
    [-122.433141, 37.784272],
    [-122.43269, 37.784315]
  ],
  [
    [-122.433152, 37.784343],
    [-122.432701, 37.784387]
  ],
  [
    [-122.433163, 37.784415],
    [-122.432712, 37.784458]
  ],
  [
    [-122.395901, 37.710897],
    [-122.395088, 37.711006]
  ]
];
/** Points read along each grade line, and how far one may be off the line between its ends. */
export const GRADE = { points: 21, toleranceM: 0.5 } as const;
