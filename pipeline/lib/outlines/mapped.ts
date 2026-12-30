// Every outline as Overture has it, in the table of chosen outlines that 35_outlines.sql reads.
import type { Duck } from '../duck.js';
import { cityHeightsSql } from './heights.js';

/**
 * The columns of src_outlines. `dx, dy`: the move of the Overture outline and of its parts.
 * `shift_source`: 'fit', 'city-match', 'guess' or, by a row of outlines/moves.tsv, 'answer'. All
 * three are NULL for a building only the City has and for a piece. `geom`: valid WKB in EPSG:7131,
 * placed; NULL for source 'none'. The SQL stops at an invalid one.
 */
export const OUTLINES_COLUMNS = `
  bid VARCHAR, source VARCHAR, why VARCHAR, city_ids VARCHAR[], split_from VARCHAR, cut_m2 DOUBLE,
  dx DOUBLE, dy DOUBLE, shift_source VARCHAR, city_height_m DOUBLE, geom BLOB`;

/**
 * Fills src_outlines from buildings_mapped (30_buildings.sql) and src_footprints: no outline is
 * moved, so `shift_source` is NULL, and heights are matched where the outlines stand.
 */
export async function writeMappedOutlines(db: Duck): Promise<void> {
  await db.run(`
    CREATE OR REPLACE TEMP TABLE m_footprints AS
      SELECT mblr, sf16_bldgid, hgt_median_m,
             ST_CollectionExtract(ST_MakeValid(
               ST_Transform(geom::GEOMETRY, 'EPSG:4326', 'EPSG:7131', always_xy := true)), 3
             ) AS geom
      FROM src_footprints;
    CREATE OR REPLACE TABLE src_outlines(${OUTLINES_COLUMNS});
    INSERT INTO src_outlines
      SELECT b.bid, 'overture', 'overture-kept', [], NULL, 0, 0, 0, NULL, h.city_height_m,
             ST_AsWKB(b.geom)::BLOB
      FROM buildings_mapped b
      LEFT JOIN (${cityHeightsSql('buildings_mapped', 'm_footprints')}) h USING (bid)
      ORDER BY b.bid;
    DROP TABLE m_footprints`);
}
