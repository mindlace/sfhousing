// Re-file links: two filings of one project tied into one. Stubs here: nothing is tied.
import type { RefileReview } from '../enrichment/refiles-schema';
import type { LinkedProject } from './types';

export interface RefileCandidate {
  earlier: string;
  later: string;
  inputHash: string;
}

export interface RefileLinks {
  tied: Map<string, string>;
  notProjects: Set<string>;
  unreviewed: RefileCandidate[];
}

export function refileCandidates(_projects: readonly LinkedProject[]): RefileCandidate[] {
  return [];
}

export function refileLinks(
  _candidates: readonly RefileCandidate[],
  _reviews: readonly RefileReview[]
): RefileLinks {
  return { tied: new Map(), notProjects: new Set(), unreviewed: [] };
}
