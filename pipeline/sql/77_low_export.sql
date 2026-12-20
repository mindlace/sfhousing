-- 77_low_export: the z12-13 buildings tiles' input (docs/dev/pipeline.md, Building boxes in
-- build). Not in SQL_FILES: pipeline/steps/render-boxes.ts runs it after 76_render_boxes.sql, in
-- build only (it reads buildings_export, which the solids command never makes). Reads
-- buildings_export, render_boxes, render_export. Writes low_export.

-- Parts buildings at z12-13 are their render boxes; every other building is today's export.
CREATE OR REPLACE TABLE low_export AS
SELECT parcel_id, bid, 0 AS k, height_m, base_m, hs, geojson4326 FROM buildings_export
WHERE bid NOT IN (SELECT bid FROM render_boxes WHERE src = 'part')
UNION ALL
SELECT parcel_id, bid, k, height_m, base_m, hs, geojson4326 FROM render_export
WHERE bid IN (SELECT bid FROM render_boxes WHERE src = 'part')
ORDER BY parcel_id NULLS LAST, bid, k;
