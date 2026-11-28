import { NEUTRAL_COST_PARTS, type CostParts } from '../../../src/lib/sim/choice/types';
import type { CalOutput } from './calibrate';

/**
 * K1: the cost parts of a home. Reads the parsed `pipeline/enrichment/cost-parts.json`; an absent
 * file reads as one part, `soft-costs`, with share 1 for every prototype. This stub reads nothing.
 */
export function fitCostParts(_raw: unknown): CostParts {
  return NEUTRAL_COST_PARTS;
}

export function costPartsReport(_out: CalOutput): string[] {
  return [];
}

export function costPartsProblems(_out: CalOutput): string[] {
  return [];
}
