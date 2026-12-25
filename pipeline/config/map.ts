// Settings of the map group, which no simulation step reads (docs/dev/pipeline.md).
import type { BuildMode } from '../lib/build-mode.js';

/**
 * Raise it to publish new files when nothing the map's key covers has changed: a package upgrade
 * that `--fresh --compare` finds has changed them.
 */
export const MAP_REVISION = 1;

export const BBOX = { w: -122.53, s: 37.69, e: -122.34, n: 37.84 } as const;
/** The pinned tools only the map runs. */
export const MAP_TOOL_VERSIONS = { tippecanoe: '2.79.0', pmtiles: '1.31.2' } as const;
export const FONT_STACKS = {
  'Noto Sans Regular': 'NotoSans-Regular',
  'Noto Sans Medium': 'NotoSans-Medium',
  'Noto Sans Italic': 'NotoSans-Italic'
} as const;
export const FONTS_COMMIT = '028c18f713baecad011301ff7a69acc39bcc2ae7';
export const BASEMAP_BUILD = '20261009';

export { MAP_SQL_VARS } from './map-sql-vars.js';

/** The limit the mesh tiles are counted against as they are written. */
export interface MapProfile {
  /** Largest stored (gzip) mesh tile, bytes (`mesh_tiles.over_cap`; tier 4, invented). */
  meshTileMaxBytes: number;
}

const LIVE: MapProfile = {
  // Invented (tier 4): room above the largest downtown tile with every hand-made tower in it. It
  // was 8 MiB, five times the largest tile before the towers. The report prints the largest at
  // each zoom (mesh_tiles.max_bytes_z14, max_bytes_z15).
  meshTileMaxBytes: 12 * 2 ** 20
};

export const MAP_PROFILE: Record<BuildMode, MapProfile> = { live: LIVE, fixture: LIVE };
