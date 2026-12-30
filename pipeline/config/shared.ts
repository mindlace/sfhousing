// Settings the shared tables and both groups use (docs/dev/pipeline.md). A setting that only one
// group uses belongs in simulation.ts or map.ts: an edit here moves both groups' keys.
import path from 'node:path';
import { FTF_M } from '../../src/lib/generator/constants.js';

const PIPELINE_DIR = path.resolve(import.meta.dirname, '..');

/** The DuckDB variables every database gets (`openDuck`). */
export const SHARED_SQL_VARS = {
  min_piece_m2: 2.0,
  iou_min: 0.5,
  // Two drawn outlines may share this much: 35_outlines.sql counts those over it. It is here and
  // not in outlines-config.ts, which imports it, so that no other rule there moves a group's key.
  overlap_max_m2: 5,
  // Storey height: the generator's FTF_M, the one source the codec's existingHeightM also uses.
  floors_m: FTF_M,
  default_height_m: 7.0,
  // 8 m per conductor ruling C2; spec §4.8 says 3 m but 3 m exceeds V11's 150 KB on live data
  nb_simplify_m: 8.0,
  // 45_land.sql (docs/dev/pipeline.md "Land mask"). A lot that loses less land than this keeps its
  // geometry exactly. Tier 4, from the 2026-10-19 spike.
  land_min_removed_m2: 5.0,
  // Simplification of the land mask, so a clipped edge does not follow every coastline vertex.
  // Tier 4, from the 2026-10-19 spike.
  land_simplify_m: 0.5,
  // Buffer out and back by this, to close the seams between tiles. Tier 4, from the 2026-10-19 spike.
  land_seam_m: 0.05,
  // Grid cell the mask is cut into, so a lot is intersected with a few small pieces of it, not the
  // whole city. Tier 4, from the 2026-10-19 spike.
  land_cell_m: 250,
  // 55_road_lots.sql, the road-like lot rule. All tier 4, from the 2026-11-07 investigation of the
  // live parcels.
  // Building cover (pieces over lot area) a road-like lot stays under.
  road_cover_max: 0.25,
  // Cover a lot stays under for the bare-lot rules R1n and R2s.
  road_bare_cover_max: 0.05,
  // R1n: a lot whose largest inscribed circle is under this radius is a strip.
  road_strip_radius_m: 3.5,
  // Tolerance of ST_MaximumInscribedCircle for R1n.
  road_mic_tol_m: 0.05,
  // R2s: half-width of the band about the public street centrelines.
  road_street_band_m: 10,
  // R2s: share of the lot's area within the band, at least.
  road_street_share_min: 0.8,
  // R3: a FREEWAYS centreline nearest the lot under this distance.
  road_freeway_m: 40,
  // R3: how far the nearest centreline is searched for.
  road_nearest_search_m: 300,
  // A City Lands row names a lot when it covers at least this share of the lot's area.
  road_city_share_min: 0.5
} as const;

/** The pinned tools both groups run on. */
export const SHARED_TOOL_VERSIONS = { duckdb: '1.5.6', node: '>=22' } as const;

/** The freeway-land catalog: live, and the mini fixture's. */
export const FREEWAY_LAND_JSON = {
  live: path.join(PIPELINE_DIR, 'enrichment/freeway-land.json'),
  fixture: path.join(PIPELINE_DIR, 'test/fixtures/mini/enrichment/freeway-land.json')
};

/** Mutable run-time settings (set by the CLI before steps run). */
export const config: { renderSource: 'overture' | 'datasf' } = { renderSource: 'overture' };
