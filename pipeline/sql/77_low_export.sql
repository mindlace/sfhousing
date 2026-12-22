-- 77_low_export: the z12-13 buildings tiles' input (docs/dev/pipeline.md, Building boxes in
-- build). Not in SQL_FILES: pipeline/steps/render-boxes.ts runs it after 76_render_boxes.sql, in
-- build only (it reads buildings_export, which the solids command never makes). Reads
-- buildings_export, render_boxes, render_export, bx_roofs. Writes low_export.

-- Parts buildings at z12-13 are their render boxes; every other building is today's export.
-- Both carry the ground values to 0.1 m (null where the LiDAR has none).
CREATE OR REPLACE TABLE low_export AS
SELECT parcel_id, bid, 0 AS k, height_m, base_m, hs,
       round(r.ground_m, 1) AS ground_m, round(r.ground_min_m, 1) AS ground_min_m, geojson4326
FROM buildings_export LEFT JOIN bx_roofs r USING (bid)
WHERE bid NOT IN (SELECT bid FROM render_boxes WHERE src = 'part')
UNION ALL
SELECT parcel_id, bid, k, height_m, base_m, hs,
       round(ground_m, 1), round(ground_min_m, 1), geojson4326
FROM render_export
WHERE bid IN (SELECT bid FROM render_boxes WHERE src = 'part')
ORDER BY parcel_id NULLS LAST, bid, k;
