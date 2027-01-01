// The work of the `outlines` step that takes its time, each on one object: a group's place in the
// survey, the match of two outlines, and the ground that a group's outlines get wrong. Each reads
// nothing but its object and the LiDAR tiles that it names, so that its result can be kept
// (kept.ts of pipeline/lib). The answers and the readers' moves are in none of them.
import type { Bbox7131, MultiPoly } from '../../geom.js';
import type { Keeper } from '../kept.js';
import type { NamedLidar, NamedTile } from '../lidar-named.js';
import type { RasterWindow } from '../lidar/mosaic.js';
import {
  registerCluster,
  registrationBbox,
  type Footprint,
  type Shift
} from '../lidar/register.js';
import { groundOfGroup, type GroupGround, type Sides } from './ground.js';
import { matchOutlines } from './offset.js';
import { extentOf } from './sources.js';

/** What `keptCodeHash` starts from: this file takes only the type of the module that reads tiles. */
export const OUTLINES_WORK_CODE = ['pipeline/lib/outlines/kept.ts', 'pipeline/lib/lidar-named.ts'];

/** The laser survey, and where the results of the three works are kept. */
export interface Survey {
  /** null: there is none. */
  lidar: NamedLidar | null;
  keeper: Keeper;
  /** `keptCodeHash` of OUTLINES_WORK_CODE. */
  code: string;
}

/** The survey in a box, for what is read anew in every run; null where there is none. */
export const windowAt = (lidar: NamedLidar | null, box: Bbox7131): RasterWindow | null =>
  lidar && lidar.only(lidar.touched(box)).window(box);

export interface FitInput {
  /** One group of touching buildings, in the order of their ids. */
  members: Footprint[];
  tiles: NamedTile[];
}

export const fitInput = (lidar: NamedLidar | null, members: Footprint[]): FitInput => ({
  members,
  tiles: lidar?.touched(registrationBbox(members)) ?? []
});

export const fitWork =
  (lidar: NamedLidar | null) =>
  ({ members, tiles }: FitInput): { shift: Shift | null } => {
    const w = lidar && lidar.only(tiles).window(registrationBbox(members));
    return { shift: registerCluster(w, members) };
  };

/** Two outlines as mapped. */
export interface MatchInput {
  overture: MultiPoly;
  city: MultiPoly;
}

export const matchWork = ({
  overture,
  city
}: MatchInput): { match: ReturnType<typeof matchOutlines> } => ({
  match: matchOutlines(overture, city)
});

export interface GroundInput {
  /** The group's outlines, at the survey. */
  own: Sides;
  /** Those of other groups that share its ground. */
  others: Sides;
  tiles: NamedTile[];
}

const groundBox = (own: Sides): Bbox7131 => extentOf([...own.city, ...own.overture]);

export const groundInput = (lidar: NamedLidar | null, own: Sides, others: Sides): GroundInput => ({
  own,
  others,
  tiles: lidar?.touched(groundBox(own)) ?? []
});

export const groundWork =
  (lidar: NamedLidar | null) =>
  ({ own, others, tiles }: GroundInput): GroupGround =>
    groundOfGroup(lidar && lidar.only(tiles).window(groundBox(own)), own, others);
