import { describe, expect, it } from 'vitest';
import type { RefileReview } from '../../enrichment/refiles-schema';
import {
  deriveProjects,
  serializeHistories,
  serializeProjects
} from '../../project-records/derive';
import { refileCandidates, refileLinks } from '../../project-records/refile';
import { miniProjectInput } from '../fixtures/mini/projects-raw';

const REVIEW: RefileReview = {
  earlier: 'PRJ:2019-000001PRJ',
  later: 'PRJ:2016-000006PRJ',
  label: 'refile',
  confidence: 'high',
  reason: 'same site, same sponsor',
  inputHash: 'abc'
};

function bytesOf(r: ReturnType<typeof deriveProjects>): string {
  return (
    serializeProjects(r.file) +
    serializeHistories({ schema: 1, asOf: r.file.asOf, histories: r.histories })
  );
}

describe('re-file links (stubs)', () => {
  it('finds no candidate and ties nothing', () => {
    expect(refileCandidates([])).toEqual([]);
    expect(refileLinks([], [])).toEqual({
      tied: new Map(),
      notProjects: new Set(),
      unreviewed: []
    });
  });

  it('deriveProjects with refile reviews gives what it gives without', () => {
    expect(bytesOf(deriveProjects(miniProjectInput(), { refileReviews: [REVIEW] }))).toBe(
      bytesOf(deriveProjects(miniProjectInput()))
    );
  });
});
