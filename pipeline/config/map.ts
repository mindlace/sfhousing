// Settings only the map group uses (docs/dev/pipeline.md).
import type { BuildMode } from '../lib/build-mode.js';

export const BBOX = { w: -122.53, s: 37.69, e: -122.34, n: 37.84 } as const;
export const TOOL_VERSIONS = {
  tippecanoe: '2.79.0',
  pmtiles: '1.31.2',
  duckdb: '1.5.6',
  node: '>=22'
} as const;
export const FONT_STACKS = {
  'Noto Sans Regular': 'NotoSans-Regular',
  'Noto Sans Medium': 'NotoSans-Medium',
  'Noto Sans Italic': 'NotoSans-Italic'
} as const;
export const FONTS_COMMIT = '028c18f713baecad011301ff7a69acc39bcc2ae7';
export const BASEMAP_BUILD = '20261009';

/** The DuckDB variables of the map's SQL, beside the shared ones. */
export const MAP_SQL_VARS = {
  // 76_render_boxes.sql, the render-only clip of the building boxes (never the model's pieces):
  // 2 m² would drop the 0.5 m-deep false-front strips on short faces (plan Decisions).
  render_min_piece_m2: 0.25
} as const;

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
