import proj4 from 'proj4';
import type { Pt } from '../../../src/lib/solids/rings.js';

// EPSG:7131, NAD83(2011) / San Francisco CS13, taken as WGS 84 as the database takes it.
const toLngLat = proj4(
  '+proj=tmerc +lat_0=37.75 +lon_0=-122.45 +k=1.000007 +x_0=48000 +y_0=24000 +ellps=GRS80 ' +
    '+towgs84=0,0,0,0,0,0,0 +units=m +no_defs',
  'WGS84'
);

/** Longitude and latitude of a point in EPSG:7131, for `groundAt`. */
export const lngLatOf = (p: Pt): Pt => toLngLat.forward([p[0], p[1]]);
