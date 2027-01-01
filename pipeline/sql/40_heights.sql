-- 40_heights: height fill, first match wins (spec §4.6). Reads b_base.
-- Writes buildings and buildings.kept/hs0..hs3, height.max_m counts.
-- hs 0 overture height; 1 the City height matched to the outline (city_height_m; cityHeightsSql in
-- pipeline/lib/outlines/heights.ts); 2 num_floors * floors_m; 3 default. base_m is rounded to 0.1
-- like height_m.

CREATE OR REPLACE TEMP TABLE h_raw AS
SELECT b.bid, b.geom, b.datasets, coalesce(b.min_height, 0) AS base_m,
       CASE WHEN b.height > 0 THEN b.height
            WHEN b.city_height_m > 0 THEN b.city_height_m
            WHEN b.num_floors > 0 THEN b.num_floors * getvariable('floors_m')
            ELSE getvariable('default_height_m') END AS raw_m,
       CASE WHEN b.height > 0 THEN 0
            WHEN b.city_height_m > 0 THEN 1
            WHEN b.num_floors > 0 THEN 2
            ELSE 3 END AS hs
FROM b_base b;

CREATE OR REPLACE TABLE buildings AS
SELECT bid, geom,
       round(least(340.0, greatest(2.5, raw_m)), 1)::DOUBLE AS height_m,
       round(base_m, 1)::DOUBLE AS base_m,
       hs::INTEGER AS hs,
       datasets
FROM h_raw
ORDER BY bid;

INSERT INTO report_counts SELECT 'buildings.kept', count(*) FROM buildings;
INSERT INTO report_counts
SELECT 'buildings.hs' || k.hs, count(b.bid)
FROM (SELECT unnest(range(4)) AS hs) k LEFT JOIN buildings b ON b.hs = k.hs
GROUP BY k.hs;
INSERT INTO report_counts SELECT 'height.max_m', coalesce(max(height_m), 0) FROM buildings;
