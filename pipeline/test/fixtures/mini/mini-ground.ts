/**
 * The mini fixture's ground: one shape, drawn into its LiDAR tile and its ground grid. The ramps
 * run between the buildings, so each stands on level ground but `b14`.
 */
import proj4 from 'proj4';
import type { GroundGrid } from '../../../../src/lib/data/ground-codec';

proj4.defs(
  'EPSG:7131',
  '+proj=tmerc +lat_0=37.75 +lon_0=-122.45 +k=1.000007 +x_0=48000 +y_0=24000 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs'
);
/** The mini's origin in EPSG:7131; its local metres are measured from here. */
export const [OX, OY] = proj4('EPSG:4326', 'EPSG:7131', [-122.4195, 37.76]);

// The basemap extract has z15 earth in tile columns 5240 and 5241 only, so the east edge of 5241
// is the fixture's shoreline. E is that meridian's local x at y = 15 m, through the projection.
const TILE_EAST_LNG = (5242 / 2 ** 15) * 360 - 180;
export const E = (() => {
  let x = 0;
  for (let k = 0; k < 8; k++) {
    const [, lat] = proj4('EPSG:7131', 'EPSG:4326', [OX + x, OY + 15]);
    x = proj4('EPSG:4326', 'EPSG:7131', [TILE_EAST_LNG, lat])[0] - OX;
  }
  return x;
})();

/** [local metres, metres added], linear between the points and level outside them. */
type Profile = [number, number][];
const EASTWARD: Profile = [
  [41, 0],
  [46, 2],
  [60, 2],
  [94, 6],
  [106, 6],
  [121, 9],
  [130, 9],
  [140, 10]
];
const NORTHWARD: Profile = [
  [-31, -4],
  [3, 0],
  [27, 0],
  [42, 3]
];
const BASE_M = 20;
/** A cone under no building. */
const HILL = { x: -300, y: 300, radius: 100, heightM: 60 };
/** From here east the ground falls to SHORE_M at the shoreline, whatever its height here. */
const FALL_FROM = 300;
const SHORE_M = 3;
const SEA_M = 1;

function along(profile: Profile, at: number): number {
  if (at <= profile[0][0]) return profile[0][1];
  for (let k = 1; k < profile.length; k++) {
    const [a, from] = profile[k - 1];
    const [b, to] = profile[k];
    if (at <= b) return from + ((to - from) * (at - a)) / (b - a);
  }
  return profile[profile.length - 1][1];
}

/** The ground in metres at local metres from the mini's origin. */
export function miniGround(x: number, y: number): number {
  if (x > E) return SEA_M;
  const fromTop = Math.hypot(x - HILL.x, y - HILL.y) / HILL.radius;
  const hill = HILL.heightM * Math.max(0, 1 - fromTop);
  const land = BASE_M + along(EASTWARD, x) + along(NORTHWARD, y) + hill;
  const fallen = Math.max(0, (x - FALL_FROM) / (E - FALL_FROM));
  return land + (SHORE_M - land) * fallen;
}

/** miniGround over z15 tiles x 5240 to 5242, y 12666 to 12668. */
export function miniGroundGrid(): GroundGrid {
  const [x0, y0, width, height] = [5240 * 256, 12666 * 256, 3 * 256, 3 * 256];
  const world = 2 ** 15 * 256;
  const dm = new Int16Array(width * height);
  for (let j = 0; j < height; j++) {
    const mercator = Math.PI * (1 - (2 * (y0 + j + 0.5)) / world);
    const lat = (Math.atan(Math.sinh(mercator)) * 180) / Math.PI;
    for (let i = 0; i < width; i++) {
      const lng = ((x0 + i + 0.5) / world) * 360 - 180;
      const [x, y] = proj4('EPSG:4326', 'EPSG:7131', [lng, lat]);
      dm[j * width + i] = Math.round(miniGround(x - OX, y - OY) * 10);
    }
  }
  return { x0, y0, width, height, dm };
}
