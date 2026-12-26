// Decoded roofer fits for the fit tests, built by hand: each face wound counter-clockwise seen from
// outside, as CityJSON winds a solid's faces. EPSG:7131 metres from the origin corner (0, 0); lng/lat
// by a local metres-to-degrees scale from ORIGIN.
import {
  type DecodedFit,
  type FitContext,
  type FitFace,
  type FitMesh,
  type Surface
} from '../lib/roofs/fit-solid';
import { LidarMosaic } from '../lib/lidar/mosaic';
import type { RoofErrorResult } from '../lib/roofs/roof-error';
import { rect, synthTile, type SynthScene } from './lidar-synth';

type P = [number, number, number];

/** lng, lat of the (0, 0) corner. */
export const ORIGIN: [number, number] = [-122.4195, 37.76];

const M_PER_DEG_LAT = 111_320;
const mPerDegLng = (lat: number) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);

/** lng, lat of a point `p` metres east and north of `origin`, by the local scale. */
export const lngLatOf = (
  p: readonly number[],
  origin: [number, number] = ORIGIN
): [number, number] => [origin[0] + p[0] / mPerDegLng(origin[1]), origin[1] + p[1] / M_PER_DEG_LAT];

function face(surface: Surface, rings: P[][], origin: [number, number] = ORIGIN): FitFace {
  return { surface, rings, lngLat: rings.map((r) => r.map((p) => lngLatOf(p, origin))) };
}

function fit(faces: FitFace[], planes: number): DecodedFit {
  return {
    mode: 'standard',
    forceLod11: false,
    pointcloudUnusable: false,
    rmseM: 0.1,
    planes,
    faces
  };
}

interface GableCorners {
  [name: string]: P;
}

function gableCorners(w: number, d: number, eaveM: number, ridgeM: number): GableCorners {
  return {
    A: [0, 0, 0],
    B: [w, 0, 0],
    C: [w, d, 0],
    D: [0, d, 0],
    E: [0, 0, eaveM],
    F: [w, 0, eaveM],
    G: [w, d, eaveM],
    H: [0, d, eaveM],
    R1: [0, d / 2, ridgeM],
    R2: [w, d / 2, ridgeM]
  };
}

const ring = (c: GableCorners, names: string): P[] => names.split(' ').map((n) => c[n]);

/** A gable: w along x, d along y, eave and ridge over ground, the ridge along x at d / 2. */
export function gable(
  o: { w?: number; d?: number; eaveM?: number; ridgeM?: number; origin?: [number, number] } = {}
): DecodedFit {
  const c = gableCorners(o.w ?? 10, o.d ?? 8, o.eaveM ?? 6, o.ridgeM ?? 9);
  const at = o.origin ?? ORIGIN;
  return fit(
    [
      face('ground', [ring(c, 'A D C B')], at),
      face('wall', [ring(c, 'A B F E')], at),
      face('wall', [ring(c, 'C D H G')], at),
      face('wall', [ring(c, 'B C G R2 F')], at),
      face('wall', [ring(c, 'D A E R1 H')], at),
      face('roof', [ring(c, 'E F R2 R1')], at),
      face('roof', [ring(c, 'G H R1 R2')], at)
    ],
    2
  );
}

/** A flat-roofed box from the origin corner. */
export function flatBox(w: number, d: number, topM: number): DecodedFit {
  const c = gableCorners(w, d, topM, topM);
  return fit(
    [
      face('ground', [ring(c, 'A D C B')]),
      face('wall', [ring(c, 'A B F E')]),
      face('wall', [ring(c, 'B C G F')]),
      face('wall', [ring(c, 'C D H G')]),
      face('wall', [ring(c, 'D A E H')]),
      face('roof', [ring(c, 'E F G H')])
    ],
    1
  );
}

/**
 * The mini's b06 as a fit: a flat 9 m roof over x[51, 59] y[5, 25] round a courtyard x[54, 56]
 * y[12, 18], in metres from the origin corner.
 */
export function courtyardFit(): DecodedFit {
  const topM = 9;
  // outer counter-clockwise, courtyard clockwise in plan: the solid on each ring's left
  const outer: [number, number][] = [
    [51, 5],
    [59, 5],
    [59, 25],
    [51, 25]
  ];
  const court: [number, number][] = [
    [54, 12],
    [54, 18],
    [56, 18],
    [56, 12]
  ];
  const at =
    (z: number) =>
    (ring: [number, number][]): P[] =>
      ring.map(([x, y]) => [x, y, z]);
  const walls = [outer, court].flatMap((ring) =>
    ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length];
      return face('wall', [[...at(0)([a, b]), ...at(topM)([b, a])]]);
    })
  );
  return fit(
    [
      face('ground', [at(0)([...outer].reverse()), at(0)([...court].reverse())]),
      ...walls,
      face('roof', [at(topM)(outer), at(topM)(court)])
    ],
    1
  );
}

/** gable() with its east end split at the eave line into a rectangle and a triangle. */
export function gableWithSplitWall(): DecodedFit {
  const c = gableCorners(10, 8, 6, 9);
  const g = gable();
  return {
    ...g,
    faces: [
      ...g.faces.filter((_, i) => i !== 3),
      face('wall', [ring(c, 'B C G F')]),
      face('wall', [ring(c, 'F G R2')])
    ]
  };
}

/**
 * An L-shaped flat roof at 6 m cut into two rectangles that meet at (0, 4) on the west wall, which
 * holds that corner, and a 1 x 1 m dormer (to 7.5 m) through the northern rectangle. Merging the
 * two must keep (0, 4) though it lies on a straight edge.
 */
export function lShapeWithDormer(): DecodedFit {
  const L: [number, number][] = [
    [0, 0],
    [10, 0],
    [10, 4],
    [4, 4],
    [4, 10],
    [0, 10]
  ];
  const at = (xy: [number, number], z: number): P => [xy[0], xy[1], z];
  const walls = L.map((a, i) => {
    const b = L[(i + 1) % L.length];
    const top = [at(b, 6), at(a, 6)];
    // the west wall (0, 10) -> (0, 0) carries the roof's corner (0, 4) on its top edge
    if (a[0] === 0 && b[0] === 0) top.splice(1, 0, [0, 4, 6]);
    return face('wall', [[at(a, 0), at(b, 0), ...top]]);
  });
  const dormer: [number, number][] = [
    [1, 6],
    [2, 6],
    [2, 7],
    [1, 7]
  ];
  const dormerWalls = dormer.map((a, i) => {
    const b = dormer[(i + 1) % dormer.length];
    return face('wall', [[at(a, 6), at(b, 6), at(b, 7.5), at(a, 7.5)]]);
  });
  return fit(
    [
      face('ground', [[...L].reverse().map((p) => at(p, 0))]),
      ...walls,
      face('roof', [
        [
          [0, 0, 6],
          [10, 0, 6],
          [10, 4, 6],
          [4, 4, 6],
          [0, 4, 6]
        ]
      ]),
      face('roof', [
        [
          [0, 4, 6],
          [4, 4, 6],
          [4, 10, 6],
          [0, 10, 6]
        ],
        [...dormer].reverse().map((p) => at(p, 6))
      ]),
      ...dormerWalls,
      face('roof', [dormer.map((p) => at(p, 7.5))])
    ],
    2
  );
}

/** gable() with a square hole of side `sideM` (in its plane) in the south roof face, unfilled. */
export function gableWithGap(sideM: number): DecodedFit {
  const g = gable();
  // the south roof rises 3 m over 4 m: 5 m of slope; a side of s in the plane is 0.8 s across y
  const [x0, x1] = [5 - sideM / 2, 5 + sideM / 2];
  const [y0, y1] = [2 - 0.4 * sideM, 2 + 0.4 * sideM];
  const z = (y: number) => 6 + 0.75 * y;
  const hole: P[] = [
    [x0, y0, z(y0)],
    [x0, y1, z(y1)],
    [x1, y1, z(y1)],
    [x1, y0, z(y0)]
  ];
  const south = g.faces[5];
  return {
    ...g,
    faces: g.faces.map((f, i) => (i === 5 ? face('roof', [south.rings[0], hole]) : f))
  };
}

/**
 * A closed 10 x 8 m prism under a faceted pyramid roof (apex 9 m at the centre) whose eave corners
 * alternate between 6 and 6.5 m, so no two facets share a plane: at least `triangles` triangles
 * after the merge.
 */
export function manyPlanes(triangles: number): DecodedFit {
  const sides: [P, P][] = [
    [
      [0, 0, 0],
      [10, 0, 0]
    ],
    [
      [10, 0, 0],
      [10, 8, 0]
    ],
    [
      [10, 8, 0],
      [0, 8, 0]
    ],
    [
      [0, 8, 0],
      [0, 0, 0]
    ]
  ];
  const perSide = Math.ceil(triangles / 4);
  let k = 0;
  const eaves: P[][] = sides.map(([a, b]) =>
    Array.from({ length: perSide + 1 }, (_, i): P => {
      const t = i / perSide;
      const z = (k + i) % 2 === 0 ? 6 : 6.5;
      if (i === perSide) k += perSide;
      return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), z];
    })
  );
  // each side's last eave corner is the next side's first
  for (let s = 0; s < 4; s++) eaves[(s + 1) % 4][0] = eaves[s][perSide];
  const apex: P = [5, 4, 9];
  const walls = sides.map(([a, b], s) => face('wall', [[a, b, ...[...eaves[s]].reverse()]]));
  const roof: FitFace[] = [];
  for (const side of eaves)
    for (let i = 0; i < perSide; i++) roof.push(face('roof', [[side[i], side[i + 1], apex]]));
  return fit(
    [
      face('ground', [
        [
          [0, 0, 0],
          [0, 8, 0],
          [10, 8, 0],
          [10, 0, 0]
        ]
      ]),
      ...walls,
      ...roof
    ],
    roof.length
  );
}

/** A point (x, y) metres turned `degrees` counter-clockwise about the origin corner. */
export function turned(degrees: number): (p: readonly number[]) => [number, number] {
  const r = (degrees * Math.PI) / 180;
  return ([x, y]) => [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];
}

/** The fit turned `degrees` counter-clockwise about the origin corner, its lng/lat recomputed. */
export function rotated(f: DecodedFit, degrees: number): DecodedFit {
  return {
    ...f,
    faces: f.faces.map((x) => {
      const rings = x.rings.map((r) => r.map((p): P => [...turned(degrees)(p), p[2]]));
      return { surface: x.surface, rings, lngLat: rings.map((r) => r.map((p) => lngLatOf(p))) };
    })
  };
}

/** The fit moved by (dx, dy) metres, its lng/lat by the same local scale. */
export function moved(f: DecodedFit, dx: number, dy: number): DecodedFit {
  return {
    ...f,
    faces: f.faces.map((x) => ({
      surface: x.surface,
      rings: x.rings.map((r) => r.map(([px, py, pz]): P => [px + dx, py + dy, pz])),
      lngLat: x.lngLat.map((r) =>
        r.map(([lng, lat]): [number, number] => [
          lng + dx / mPerDegLng(ORIGIN[1]),
          lat + dy / M_PER_DEG_LAT
        ])
      )
    }))
  };
}

export const err = (rmseM: number, within1mShare = 1): RoofErrorResult => ({
  cells: 100,
  rmseM,
  meanM: rmseM,
  within1mShare
});

/** The 10 x 8 m footprint of gable() and flatBox(10, 8, …). */
export const FOOTPRINT: [number, number][][][] = [
  [
    [
      [0, 0],
      [10, 0],
      [10, 8],
      [0, 8],
      [0, 0]
    ]
  ]
];

export function ctx(over: Partial<FitContext> = {}): FitContext {
  return {
    footprint: FOOTPRINT,
    budget: 1024,
    heightRangeM: [2.5, 340],
    boxesTopM: null,
    aboveBoxesMaxM: 5,
    holeFill: { maxEdges: 8, maxAreaM2: 1 },
    coplanar: { angleDeg: 1, distanceM: 0.02 },
    insideToleranceM: 0.25,
    roofError: () => err(0.3),
    boxesError: err(0.9),
    roofErrorMaxM: 1.0,
    within1mShareMin: 0.9,
    worseThanBoxesM: 0.01,
    ...over
  };
}

/** Six times the mesh's volume over six: positive when every triangle faces out. */
export function signedVolume(m: FitMesh): number {
  const p = (v: number): P => [
    m.xy7131[2 * v] - m.xy7131[0],
    m.xy7131[2 * v + 1] - m.xy7131[1],
    m.zM[v]
  ];
  let six = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(m.indices[t]), p(m.indices[t + 1]), p(m.indices[t + 2])];
    six +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return six / 6;
}

/** The fit as a line of sfh_lidar.roofjson. */
export function toRoofjsonLine(bid: string, f: DecodedFit): string {
  return JSON.stringify({
    bid,
    mode: f.mode,
    force_lod11: f.forceLod11,
    pointcloud_unusable: f.pointcloudUnusable,
    rmse_m: f.rmseM,
    planes: f.planes,
    faces: f.faces.map((x) => ({ surface: x.surface, rings: x.rings, lng_lat: x.lngLat }))
  });
}

// ---- height rasters in gable()'s frame, ground at 20 m ----

const gableTop = (_x: number, y: number) => 6 + 3 * (1 - Math.abs(y - 4) / 4);

/** gable()'s roof over its footprint: 6 m at the eaves rising to 9 m at the ridge. */
export const GABLE: SynthScene = {
  ground: () => 20,
  boxes: [{ ring: rect(0, 0, 10, 8), top: gableTop }]
};

/** GABLE with its western half flagged vegetation. */
export const GABLE_HALF_VEG: SynthScene = {
  ...GABLE,
  veg: [{ ring: rect(0, 0, 5, 8), top: 9 }]
};

/**
 * GABLE with a 12 m neighbour along its west wall, the whole raster 1 m east of the footprint.
 * The gable does not change along its ridge, so the neighbour is what an unshifted read meets.
 */
export const GABLE_SHIFTED_EAST_1M: SynthScene = {
  ground: () => 20,
  boxes: [...GABLE.boxes, { ring: rect(-6, 0, 0, 8), top: 12 }],
  shift: [1, 0]
};

export const mosaic = (scene: SynthScene): LidarMosaic =>
  new LidarMosaic((tx, ty) => synthTile(tx, ty, scene));
