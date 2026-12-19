import type { HeightGrid } from '../geom/grid';
import type { MeasuredLot } from '../population/types';
import { finish } from './finish';
import { cutGround } from './ground';
import { cutLevels } from './levels';
import { cutPlan } from './plan';
import { cutState } from './state';
import type { PartCut } from './types';

export type { Part, PartCut, PartKind } from './types';
export { CHANGE_BY_KIND, isBuilt, PART_RULES } from './rules';
export { MAX_PARTS } from './state';

/**
 * Cuts a building's raster into parts by what they do, in floor voxels (a cell's stories), so the
 * built parts partition `gridFloorAreaM2` exactly. In order: the base, towers and stepped tops
 * (levels.ts), then deep blocks, street bars, rear bars and side wings by plan (plan.ts); what is
 * left is `other`. Open ground is a court or a rear yard (ground.ts). `homes` only fills
 * `homesHeld`, by share of floor area. See PART_RULES (rules.ts).
 */
export function cutParts(g: HeightGrid, lot: MeasuredLot, homes = 0): PartCut {
  const st = cutState(g, lot);
  const levels = cutLevels(st);
  const { ragged } = cutPlan(st, levels);
  const courtOf = cutGround(st);
  return finish(st, courtOf, ragged, homes);
}
