import { layoutVolume } from './layout';
import { partsGrowth } from './parts-growth';
import { pieces } from './pieces';
import { refit } from './refit';
import { today } from './today';
import type { Strategy } from './types';

/** Every strategy the judge scores, in the report's order. */
export const STRATEGIES: readonly Strategy[] = [today, refit, pieces, partsGrowth, layoutVolume];
