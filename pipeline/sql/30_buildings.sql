-- 30_buildings: Overture buildings in EPSG:7131, minus underground and out-of-city. Spec §4.6.
-- Reads src_overture, nb7131. Writes b_base (temp), buildings_mapped (the same outlines, to stay as
-- they are: 35_outlines.sql puts the chosen ones in b_base) and the counts
-- buildings.input/underground_dropped/outside_nb_dropped. Also defines stands_in_city.
-- Note: renderSource 'datasf' would swap in 30_buildings_datasf.sql; not built in M1 (runSql throws).

CREATE OR REPLACE TEMP TABLE b_nb_union AS
SELECT ST_Union_Agg(geom ORDER BY nhood) AS geom FROM nb7131;

CREATE OR REPLACE TEMP TABLE b_all AS
SELECT id AS bid, height, num_floors, min_height, datasets, coalesce(is_underground, FALSE) AS is_underground,
       ST_CollectionExtract(
         ST_MakeValid(ST_Transform(geom::GEOMETRY, 'EPSG:4326', 'EPSG:7131', always_xy := true)), 3
       ) AS geom
FROM src_overture;

CREATE OR REPLACE TEMP TABLE b_flagged AS
SELECT a.*,
       (NOT a.is_underground AND NOT ST_IsEmpty(a.geom)
        AND ST_Within(ST_PointOnSurface(a.geom), u.geom)) AS inside_nb
FROM b_all a, b_nb_union u;

CREATE OR REPLACE TEMP TABLE b_base AS
SELECT bid, height, num_floors, min_height, datasets, geom
FROM b_flagged WHERE inside_nb
ORDER BY bid;

CREATE OR REPLACE TABLE buildings_mapped AS SELECT bid, geom FROM b_base ORDER BY bid;

-- The ids of `src` that stand in the city: the one rule for an outline that b_base does not have, for
-- 35_outlines.sql and lib/outlines/report.ts. `src` (the name of a table) has id, split_from and
-- geom in EPSG:7131. A part split from one of the buildings above stands wherever that one does; any
-- other outline when a point on it is in a neighborhood or on a City lot. The neighborhoods end some
-- metres short of the county line, across lots and houses. The buildings above go by the
-- neighborhoods alone: Overture's outline of such a house stays out, and the City's is added.
CREATE OR REPLACE TEMP MACRO stands_in_city(src) AS TABLE
WITH points AS (SELECT id, split_from, ST_PointOnSurface(geom) AS pt FROM query_table(src))
SELECT id FROM points WHERE split_from IN (SELECT bid FROM buildings_mapped)
UNION
SELECT a.id FROM points a, b_nb_union u WHERE ST_Within(a.pt, u.geom)
UNION
SELECT a.id FROM points a JOIN parcels p ON ST_Within(a.pt, p.geom);

INSERT INTO report_counts SELECT 'buildings.input', count(*) FROM src_overture;
INSERT INTO report_counts
SELECT 'buildings.underground_dropped', count(*) FROM b_flagged WHERE is_underground;
INSERT INTO report_counts
SELECT 'buildings.outside_nb_dropped', count(*) FROM b_flagged WHERE NOT is_underground AND NOT inside_nb;
