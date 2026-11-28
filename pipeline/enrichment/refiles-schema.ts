// Re-file reviews (`refiles.json`): the types only. The parser and the review step come later.
export type RefileLabel = 'refile' | 'not-a-project' | 'unrelated';

export interface RefileReview {
  earlier: string;
  later: string;
  label: RefileLabel;
  confidence: 'high' | 'low';
  reason: string;
  inputHash: string;
}
