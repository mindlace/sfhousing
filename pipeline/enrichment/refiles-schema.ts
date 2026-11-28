// Re-file reviews (`refiles.json`): a reviewer's label for each pair of Planning projects that
// might be one project filed twice. Pipeline only (zod).
import { z } from 'zod';

export type RefileLabel = 'refile' | 'addition' | 'unrelated';

export interface RefileReview {
  earlier: string;
  later: string;
  label: RefileLabel;
  confidence: 'high' | 'low';
  reason: string;
  inputHash: string;
}

export const REFILES_JSON = 'pipeline/enrichment/refiles.json';

export class RefilesFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RefilesFormatError';
  }
}

const id = z.string().min(1);

const review = z
  .strictObject({
    earlier: id,
    later: id,
    label: z.enum(['refile', 'addition', 'unrelated']),
    confidence: z.enum(['high', 'low']),
    reason: z.string().trim().min(1),
    inputHash: z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lower-case hex digits')
  })
  .refine((r) => r.earlier !== r.later, {
    path: ['earlier'],
    message: 'earlier must differ from later'
  });

const ReviewsSchema = z.array(review);

function fail(index: number, rule: string): never {
  throw new RefilesFormatError(`${REFILES_JSON}: review ${index}: ${rule}`);
}

/** Validates a parsed `refiles.json`; throws RefilesFormatError at the first review that breaks a rule. */
export function parseRefiles(json: unknown): RefileReview[] {
  const r = ReviewsSchema.safeParse(json);
  if (!r.success) {
    const issue = r.error.issues[0];
    const [i, ...rest] = issue.path;
    if (typeof i !== 'number') {
      throw new RefilesFormatError(`${REFILES_JSON}: ${issue.message}`);
    }
    const field = rest.map(String).join('.');
    return fail(i, field === '' ? issue.message : `${field}: ${issue.message}`);
  }
  const reviews = r.data as RefileReview[];
  const earlier = new Set<string>();
  const later = new Set<string>();
  const additionLater = new Set<string>();
  reviews.forEach((v, i) => {
    if (v.label === 'addition') {
      if (additionLater.has(v.later)) {
        fail(i, `later ${v.later} is already the later of an addition`);
      }
      // An addition sits in no re-file chain (ruling refile-links-16).
      if (earlier.has(v.later) || later.has(v.later)) {
        fail(i, `later ${v.later} of an addition is in a refile review`);
      }
      additionLater.add(v.later);
      return;
    }
    if (v.label !== 'refile') return;
    if (earlier.has(v.earlier)) fail(i, `earlier ${v.earlier} is already the earlier of a refile`);
    if (later.has(v.later)) fail(i, `later ${v.later} is already the later of a refile`);
    for (const id of [v.earlier, v.later]) {
      if (additionLater.has(id)) fail(i, `${id} of a refile is the later of an addition`);
    }
    earlier.add(v.earlier);
    later.add(v.later);
  });
  return reviews;
}
