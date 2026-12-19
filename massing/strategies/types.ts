import type { Solid } from '../geom/massing';
import type { Library } from '../judge/library';
import type { Lot } from '../population/types';

export type StrategyId =
  'today' | 'refit' | 'pieces' | 'parts' | 'layout-volume' | 'layout' | 'layout-mixed';

/**
 * What a strategy is given. `lot.neighbours` is context for fitting in place, never a shape
 * source: neighbours may be hidden real buildings, and so may the neighbours on a library
 * building's own lot, so neither is ever a source of shapes. Shapes come from `library` alone.
 * Library buildings are frozen: copy before changing.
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
  /** Raised whenever the output on the committed sample changes (versions.spec.ts). */
  version: number;
  /** Null when it cannot fit the homes. */
  run(input: StrategyInput): StrategyOutput | null;
}
