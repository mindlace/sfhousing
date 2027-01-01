-- 35_outlines: each building takes its chosen outline. Reads src_outlines (its columns are in
-- pipeline/lib/outlines/mapped.ts), b_base, buildings_mapped. Writes b_base again, with
-- city_height_m, and the outlines.* counts. Source none takes the building off; city-only and piece
-- add one, when it stands in the city (stands_in_city, 30_buildings.sql); unanswered is only
-- counted. A row to draw that is not drawn is counted as not_drawn: a building only the City has
-- outside the city, or an id that is no building's. A part split from a building of the city is
-- never one of them: that stops the run.

CREATE OR REPLACE TEMP TABLE o_drawn AS
SELECT bid, source, split_from, city_height_m, ST_GeomFromWKB(geom) AS geom
FROM src_outlines WHERE source NOT IN ('none', 'unanswered');

-- Buildings of the city with no row of their own, and rows to draw with nothing in them.
CREATE OR REPLACE TEMP TABLE o_missing AS
SELECT bid FROM b_base
WHERE bid NOT IN (
  SELECT bid FROM src_outlines WHERE source NOT IN ('city-only', 'piece', 'unanswered')
)
UNION
SELECT bid FROM o_drawn WHERE geom IS NULL OR ST_IsEmpty(geom);

SELECT CASE WHEN count(*) > 0 THEN error('no outline for ' || min(bid)) END FROM o_missing;
SELECT CASE WHEN count(*) > 0 THEN error('an invalid outline for ' || min(bid)) END
FROM o_drawn WHERE NOT ST_IsValid(geom);
SELECT CASE WHEN count(*) > 0 THEN error('two outlines for ' || min(bid)) END
FROM (SELECT bid FROM src_outlines GROUP BY bid HAVING count(*) > 1);

CREATE OR REPLACE TEMP TABLE o_added AS
SELECT bid AS id, split_from, geom FROM o_drawn WHERE source IN ('city-only', 'piece');

-- A building only the City has comes from no Overture dataset, so its list is empty:
-- 70_export.sql credits every dataset in it to Overture.
CREATE OR REPLACE TEMP TABLE b_base AS
SELECT * FROM (
  SELECT b.bid, b.height, b.num_floors, b.min_height, b.datasets, o.city_height_m, o.geom
  FROM b_base b JOIN o_drawn o USING (bid)
  UNION ALL
  SELECT o.bid, NULL, NULL, NULL, []::VARCHAR[], o.city_height_m, o.geom
  FROM o_drawn o JOIN stands_in_city('o_added') s ON s.id = o.bid
) ORDER BY bid;

SELECT CASE WHEN count(*) > 0
  THEN error(min(id || ' is not drawn, and its building ' || split_from || ' is')) END
FROM o_added
WHERE split_from IN (SELECT bid FROM buildings_mapped) AND id NOT IN (SELECT bid FROM b_base);

-- Every pair with ground in common. Their areas are compared in the next step: a condition on them
-- here makes DuckDB measure every pair of the city.
CREATE OR REPLACE TEMP TABLE o_pairs AS
SELECT a.bid AS a, b.bid AS b, ST_Area(ST_Intersection(a.geom, b.geom)) AS m2
FROM b_base a JOIN b_base b ON ST_Intersects(a.geom, b.geom)
WHERE a.bid < b.bid;

-- Two Overture outlines over the limit as mapped may stay so, however much they share now: the
-- rule of pipeline/lib/outlines/overlaps.ts, which leaves such a pair alone.
CREATE OR REPLACE TEMP TABLE o_overlaps AS
SELECT p.a, p.b
FROM o_pairs p
JOIN o_drawn a ON a.bid = p.a
JOIN o_drawn b ON b.bid = p.b
LEFT JOIN buildings_mapped ma ON ma.bid = p.a
LEFT JOIN buildings_mapped mb ON mb.bid = p.b
WHERE p.m2 > getvariable('overlap_max_m2')
  AND NOT (a.source = 'overture' AND b.source = 'overture'
           AND ST_Area(ST_Intersection(ma.geom, mb.geom)) > getvariable('overlap_max_m2'));

INSERT INTO report_counts
SELECT 'outlines.source.' || k.source, count(o.bid)
FROM (SELECT unnest(['city', 'city-joined', 'overture', 'city-only', 'none', 'piece', 'unanswered'])
        AS source) k
LEFT JOIN src_outlines o ON o.source = k.source
GROUP BY k.source;
INSERT INTO report_counts SELECT 'outlines.missing', count(*) FROM o_missing;
INSERT INTO report_counts
SELECT 'outlines.not_drawn', count(*) FROM o_drawn WHERE bid NOT IN (SELECT bid FROM b_base);
INSERT INTO report_counts
SELECT 'outlines.split', count(*) FROM src_outlines WHERE split_from IS NOT NULL;
INSERT INTO report_counts SELECT 'outlines.cut', count(*) FROM src_outlines WHERE cut_m2 > 0;
INSERT INTO report_counts
SELECT 'outlines.roofs_unanswered', count(*) FROM src_outlines WHERE source = 'unanswered';
INSERT INTO report_counts SELECT 'outlines.overlaps', count(*) FROM o_overlaps;
