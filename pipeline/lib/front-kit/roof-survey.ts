// The LiDAR's roof of each house, as the contest of the two bodies reads it: the survey's raster
// under the building's outline, moved by the shift the building boxes found.
import type { Duck } from '../duck.js';
import type { LidarMosaic } from '../lidar/mosaic.js';
import { tileIndexOf } from '../lidar/tile.js';
import { boundsOf } from '../near-index.js';
import { measuredCells } from '../roofs/roof-error.js';
import type { StreetSide } from '../fronts/sides.js';
import type { HouseRoof } from './contest.js';
import { lowBefore } from './low-before.js';
import type { Ring } from '../../../src/lib/solids/rings.js';

export interface RoofSurvey {
  /** Nothing for a building with no ground or no roof measured. */
  of(bid: string): HouseRoof | undefined;
}

/**
 * Buildings read at a time. Their ids are in no order of place and a survey tile takes a while to
 * open, so one block opens each tile about once; its cells take some 300 MB.
 */
const BLOCK_HOUSES = 10_000;

/**
 * Reads the shifts of the buildings whose ground was measured, from the `bx_roofs` table; their
 * roofs are read a block at a time as they are asked for.
 *
 * @param bids the buildings that will be asked for, in that order
 * @param of.outlinesOf a building's polygons, EPSG:7131, each its outer ring and its holes
 * @param of.mainSideOf its main street side, where it has one
 */
export async function readRoofSurvey(
  db: Duck,
  mosaic: LidarMosaic,
  bids: readonly string[],
  {
    outlinesOf,
    mainSideOf
  }: {
    outlinesOf(bid: string): Ring[][];
    mainSideOf(bid: string): StreetSide | undefined;
  }
): Promise<RoofSurvey> {
  const rows = await db.all<{ bid: string; dx: number; dy: number }>(`
    SELECT bid, coalesce(shift_dx, 0) AS dx, coalesce(shift_dy, 0) AS dy
    FROM bx_roofs WHERE ground_m IS NOT NULL ORDER BY bid`);
  const shifts = new Map(rows.map(({ bid, dx, dy }) => [bid, { dx, dy }]));
  const places = new Map(bids.map((bid, k) => [bid, k]));
  let held = { from: -1, roofs: new Map<string, HouseRoof>() };

  const readBlock = (from: number): Map<string, HouseRoof> => {
    const houses = bids.slice(from, from + BLOCK_HOUSES).flatMap((bid) => {
      const [shift, polygons] = [shifts.get(bid), outlinesOf(bid)];
      if (!shift || !polygons.length) return [];
      const [x, y] = boundsOf(polygons.flat(2));
      const [column, row] = tileIndexOf(x, y);
      return [{ bid, shift, polygons, column, row }];
    });
    houses.sort((a, b) => a.column - b.column || a.row - b.row);
    return new Map(
      houses.flatMap(({ bid, shift, polygons }): [string, HouseRoof][] => {
        const cells = measuredCells(polygons, shift, mosaic);
        if (!cells?.k.length) return [];
        const side = mainSideOf(bid);
        const low = side ? lowBefore(polygons, side, shift, mosaic) : null;
        return [[bid, { footprint: polygons.flat(), cells, low }]];
      })
    );
  };
  return {
    of(bid) {
      const place = places.get(bid);
      if (place === undefined) return undefined;
      const from = place - (place % BLOCK_HOUSES);
      if (from !== held.from) {
        // the last block goes before the next is read
        held = { from: -1, roofs: new Map() };
        held = { from, roofs: readBlock(from) };
      }
      return held.roofs.get(bid);
    }
  };
}
