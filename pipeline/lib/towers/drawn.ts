// What the map's tiles read of the hand-made towers. It is in the map group's key, so it imports
// nothing of the code that makes and scores them: scores.ts, shape.ts and solids-config.ts import
// this file.
import type { ModelFallback } from './pieces.js';

/**
 * The two reasons that the LiDAR's points decide: today's shape is then the better one, and the
 * dataset may be published with it. Any other is a fault in the file or the code: V43 fails on it.
 */
export const POINTS_FALLBACKS: readonly ModelFallback[] = ['score', 'support'];

/** An Overture id's first 8 characters; an id made from the City's numbers, or a piece's, whole. */
export const shortBid = (bid: string): string =>
  /^(city|piece)-/.test(bid) ? bid : bid.slice(0, 8);

/** The first of its lots and its id, so two towers on one lot have two files. */
export const shapeFileName = (f: { lots: readonly string[]; bid: string }): string =>
  `${f.lots[0]}_${f.bid}.json`;

/** The most triangles a shape may have once it is cleaned. */
export const TOWER_TRIANGLES = 25_000;
