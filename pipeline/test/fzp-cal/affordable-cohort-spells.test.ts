// cohortSpells holds the spells of exactly the histories fundedStages puts in its affordable group.
import { describe, expect, it } from 'vitest';
import { cohortSpells, fundedStages } from '../../lib/fzp-cal/affordable';
import type { NormHistory, Spell } from '../../lib/fzp-cal/types';
import { isoToDay } from '../../project-records/multiphase';
import type { Day, Pathway, ProjectHistory, Stage } from '../../../src/lib/timelapse/types';

const d = isoToDay;
const ASOF = d('2026-09-30');

type Pair = ProjectHistory['planningProposed'];

function hist(
  id: string,
  pair: Pair,
  opts: { pathway?: Pathway | null; entered?: Partial<Record<Stage, Day>> } = {}
): NormHistory {
  const pathway = opts.pathway === undefined ? 'discretionary' : opts.pathway;
  const entered = opts.entered ?? { filed: d('2016-03-10') };
  const end: ProjectHistory['end'] = { kind: 'open', lastObserved: d('2026-09-30') };
  const src: ProjectHistory = {
    id,
    pathway,
    parcelIds: ['A'],
    entered,
    end,
    unitsAt: { filed: 10 },
    existingUnits: 0,
    storiesProposed: null,
    baseStoriesAtFiling: null,
    sources: [],
    quality: []
  };
  if (pair !== undefined) src.planningProposed = pair;
  return { id, pathway, parcelIds: ['A'], eff: { ...entered }, end, purgeCensored: false, src };
}

describe('cohortSpells', () => {
  const flagged = { units: 50, affordable: 50 };
  const spell = (projectId: string, outcome: Spell['outcome']): Spell => ({
    pathway: 'discretionary',
    stage: 'filed',
    a: 0,
    e: d('2016-03-10'),
    x: 60,
    outcome,
    projectId
  });
  const norm = [
    hist('c1', flagged),
    hist('c2', flagged, { pathway: 'streamlined' }),
    hist('c3', flagged, { pathway: null }),
    hist('late', flagged, { entered: { filed: d('2026-10-01') } }),
    hist('s1', { units: 50, affordable: 10 }),
    hist('n1', { units: 50, affordable: 0 }),
    hist('small', { units: 9, affordable: 9 }),
    hist('np', null)
  ];
  const spells = ['c1', 'c2', 'c3', 'late', 's1', 'n1', 'small', 'np', 'unknown'].map((id) =>
    spell(id, 'advance')
  );

  it('holds the spells whose history fundedStages puts in the affordable group', () => {
    const got = cohortSpells(norm, spells, ASOF).map((s) => s.projectId);
    expect(got).toEqual(['c1', 'c2', 'c3']);
    const funded = fundedStages(norm, spells, ASOF).rows.find(
      (r) => r.stage === 'filed' && r.group === 'affordable'
    )!;
    expect(funded.spells).toBe(got.length);
  });
});
