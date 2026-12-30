// What a review of a hand-made model is held to: the review is old when one of these moves.
import { createHash } from 'node:crypto';
import { LIDAR_ID } from '../../sources/lidar.js';
import { entryHash } from '../lidar/artifact.js';
import { canonicalJson } from '../lock.js';
import { pointsHash } from './scores.js';
import { shapeHash, type ShapeFile } from './shape.js';
import { surveyLock, type RawFiles, type TowerSite } from './site.js';

export interface ReviewHashes {
  /** Of the file without its scores and `outside`; of version 3 not the names of its items either. */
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
    outside: createHash('sha256')
      .update(canonicalJson(file.outside ?? []))
      .digest('hex'),
    points: pointsHash({ lidar: entryHash(survey), ...site })
  };
}
