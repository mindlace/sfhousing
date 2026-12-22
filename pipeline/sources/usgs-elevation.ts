/**
 * The USGS 3DEP 1/3 arc-second elevation, tile n38w123: ground heights outside the city. A fixed,
 * dated version of the public-domain GeoTIFF (float32 metres, NAD83, NAVD88, nodata -999999)
 * covering 37 to 38 N and 123 to 122 W, so the whole map area. Fetched only when asked for.
 */
import { BuildError } from '../lib/build-error';
import type { Http } from '../lib/http';
import type { LockEntry } from '../lib/lock';
import { storeBytes } from '../lib/raw';

export const USGS_ELEVATION_ID = 'usgs-3dep-13';
export const USGS_ELEVATION_FILE = 'usgs-3dep-13/USGS_13_n38w123_20250826.tif';
export const USGS_ELEVATION_URL =
  'https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/historical/n38w123/USGS_13_n38w123_20250826.tif';

/** Little-endian classic TIFF. */
const TIFF_MAGIC = [0x49, 0x49, 0x2a, 0x00];

export async function fetchUsgsElevation(
  http: Http,
  rawDir: string,
  now: string
): Promise<LockEntry> {
  const res = await http.get(USGS_ELEVATION_URL);
  if (res.status !== 200) throw new Error(`GET ${USGS_ELEVATION_URL}: HTTP ${res.status}`);
  if (!TIFF_MAGIC.every((b, i) => res.body[i] === b)) {
    throw new BuildError(`${USGS_ELEVATION_ID}: ${USGS_ELEVATION_URL} did not return a TIFF`);
  }
  return {
    id: USGS_ELEVATION_ID,
    files: [storeBytes(rawDir, USGS_ELEVATION_FILE, USGS_ELEVATION_URL, res.body)],
    retrievedAt: now,
    upstreamVersion: '2025-08-26',
    rowCount: 1,
    license: 'public-domain',
    label: 'USGS 3DEP 1/3 arc-second elevation, n38w123',
    homepage: 'https://www.usgs.gov/3d-elevation-program'
  };
}
