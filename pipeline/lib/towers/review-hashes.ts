// What a review of a hand-made model is held to: the review is old when one of these moves.
import { LIDAR_ID } from '../../sources/lidar.js';
import { entryHash } from '../lidar/artifact.js';
import { outsideHash, pointsHash } from './review.js';
import { shapeHash, type ShapeFile } from './shape.js';
import { surveyLock, type RawFiles, type TowerSite } from './site.js';

export interface ReviewHashes {
  /**
   * Of the file without its review, its comparison and `outside`; of version 3 not the names of its
   * items either.
   */
  shape: string;
  /** Of the parts it says stand outside, which move no wall and are for a person to weigh. */
  outside: string;
  /** Of what decides the points: the survey, where the building stands in it, the ground about it. */
  points: string;
}

export function reviewHashes(
  o: Pick<RawFiles, 'byName' | 'lidarLockPath'>,
  file: ShapeFile,
  site: TowerSite
): ReviewHashes {
  const survey = surveyLock(o)?.sources.find((source) => source.id === LIDAR_ID);
  if (!survey) throw new Error(`the survey's lock has no ${LIDAR_ID}`);
  return {
    shape: shapeHash(file),
    outside: outsideHash(file),
    points: pointsHash({ lidar: entryHash(survey), ...site })
  };
}
