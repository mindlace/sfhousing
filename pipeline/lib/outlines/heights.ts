// The height the City measured for a building.

/**
 * A query for (bid, city_height_m) of every building that a City outline matches: the one with the
 * most ground in common over their united ground, `iou_min` or more; of two alike the smaller
 * sf16_bldgid, then mblr. Right-of-way outlines (no `SF` mblr) and those without a height match
 * nothing. `buildings` is a table (bid, geom), `footprints` one with the columns of src_footprints,
 * both with their geometry in EPSG:7131.
 */
export function cityHeightsSql(buildings: string, footprints: string): string {
  return `
    SELECT bid, hgt_median_m AS city_height_m FROM (
      SELECT b.bid, f.mblr, f.sf16_bldgid, f.hgt_median_m,
             ST_Area(ST_Intersection(b.geom, f.geom)) / ST_Area(ST_Union(b.geom, f.geom)) AS share
      FROM ${buildings} b
      JOIN (SELECT * FROM ${footprints} WHERE mblr LIKE 'SF%' AND hgt_median_m > 0) f
        ON ST_Intersects(b.geom, f.geom)
    ) WHERE share >= getvariable('iou_min')
    QUALIFY row_number() OVER (PARTITION BY bid ORDER BY share DESC, sf16_bldgid, mblr) = 1`;
}
