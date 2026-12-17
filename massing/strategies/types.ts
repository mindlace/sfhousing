import type { Solid } from '../geom/massing';
import type { Library } from '../judge/library';
import type { Lot } from '../population/types';

export type StrategyId = 'today' | 'refit' | 'pieces' | 'parts';

/**
 * What a strategy is given. `lot.neighbours` is context for fitting in place, never a shape
 * source; shapes come from `library` alone.
 */
export interface StrategyInput {
  lot: Lot;
  homes: number;
  seed: number;
  library: Library;
}

export interface StrategyOutput {
  solids: Solid[];
  /** Library ids it drew on; any outside `library.ids` makes the lot invalid. */
  sources: string[];
}

export interface Strategy {
  id: StrategyId | string;
  name: string;
  /** Null when it cannot fit the homes. */
  run(input: StrategyInput): StrategyOutput | null;
}
