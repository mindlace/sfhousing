// The map's SQL variables, apart from its other settings: they shape the building solids, so the
// solids' code hash covers this file (SOLIDS_CODE_PATHS, pipeline/lib/version.ts).

/** The DuckDB variables of the map's SQL, beside the shared ones. */
export const MAP_SQL_VARS = {
  // 76_render_boxes.sql, the render-only clip of the building boxes (never the model's pieces):
  // 2 m² would drop the 0.5 m-deep false-front strips on short faces (plan Decisions).
  render_min_piece_m2: 0.25
} as const;
