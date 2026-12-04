// The record's projects of one height band by kind (ruling closing-26): the permits the line
// `homes per project ≤ 12 stories` takes its target from, split into 100% affordable projects and
// the others, held to a hand count.
import { describe, expect, it } from 'vitest';
import type { PermitRow } from '../pipeline/lib/fzp-cal/types';
import type { ProjectHistory } from '../src/lib/timelapse/types';
import { bandProjects, parseArgs } from './band-projects';

const WINDOW: [number, number] = [1000, 2000];

function permit(o: Partial<PermitRow> & { permit_number: string }): PermitRow {
  return {
    project_id: null,
    prj_record_id: null,
    dva_record_id: null,
    prx_case_no: null,
    da: null,
    parcel_ids: [],
    proposed_units: 50,
    site_permit: true,
    status: 'issued',
    live: true,
    superseded: false,
    filed_day: 900,
    issued_day: 1500,
    construction_day: null,
    complete_day: null,
    status_day: null,
    proposed_stories: 9,
    valuation: null,
    construction_type: 'I',
    ...o
  };
}

function history(id: string, units: number | null, affordable: number | null): ProjectHistory {
  return {
    id,
    pathway: null,
    parcelIds: [],
    entered: {},
    end: { kind: 'open', lastObserved: 1900 },
    unitsAt: {},
    existingUnits: 0,
    storiesProposed: null,
    baseStoriesAtFiling: null,
    sources: [],
    quality: [],
    planningProposed: { units, affordable }
  };
}

describe('bandProjects', () => {
  // Hand count. In the band (8 to 12 stories, 10 or more homes, issued in the window, not
  // superseded): A1 (Planning 100/100), A2 (Planning 96 of 100: the pipeline's 95% cohort),
  // A3 (Planning 0 of 112, its lot on the City's list), O1 (Planning 10 of 90), O2 (no Planning
  // record), O3 (Planning 0 of 0). Left out: X1 7 stories, X2 13 stories, X3 9 homes, X4 issued
  // after the window, X5 superseded, X6 never issued.
  // Affordable homes 100, 120, 127: n 3, median 120. Other homes 40, 60, 90: n 3, median 60.
  const permits = [
    permit({ permit_number: 'A1', project_id: 'P1', proposed_units: 100 }),
    permit({ permit_number: 'A2', project_id: 'P2', proposed_units: 120, proposed_stories: 12 }),
    permit({ permit_number: 'A3', project_id: 'P3', proposed_units: 127, parcel_ids: ['L3'] }),
    permit({ permit_number: 'O1', project_id: 'P4', proposed_units: 90, proposed_stories: 8 }),
    permit({ permit_number: 'O2', project_id: 'BP:O2', proposed_units: 60 }),
    permit({ permit_number: 'O3', project_id: 'P6', proposed_units: 40 }),
    permit({ permit_number: 'X1', project_id: 'P1', proposed_stories: 7 }),
    permit({ permit_number: 'X2', project_id: 'P1', proposed_stories: 13 }),
    permit({ permit_number: 'X3', project_id: 'P1', proposed_units: 9 }),
    permit({ permit_number: 'X4', project_id: 'P1', issued_day: 2001 }),
    permit({ permit_number: 'X5', project_id: 'P1', superseded: true }),
    permit({ permit_number: 'X6', project_id: 'P1', issued_day: null })
  ];
  const histories = [
    history('P1', 100, 100),
    history('P2', 100, 96),
    history('P3', 112, 0),
    history('P4', 90, 10),
    history('P6', 0, 0)
  ];

  it('counts each kind and its median homes', () => {
    const b = bandProjects(permits, histories, new Set(['L3']), WINDOW, 12);
    expect(b.stories).toEqual([8, 12]);
    expect(b.all).toEqual({ n: 6, median: 95 });
    expect(b.affordable).toEqual({ n: 3, median: 120 });
    expect(b.other).toEqual({ n: 3, median: 60 });
  });

  it('says how each row was classed', () => {
    const b = bandProjects(permits, histories, new Set(['L3']), WINDOW, 12);
    expect(b.rows.map((r) => [r.permit, r.kind, r.by])).toEqual([
      ['A1', 'affordable', 'planning'],
      ['A2', 'affordable', 'planning'],
      ['A3', 'affordable', 'list'],
      ['O1', 'other', 'planning'],
      ['O2', 'other', 'no count'],
      ['O3', 'other', 'no count']
    ]);
  });

  it('a lot on the list and a Planning count both: both', () => {
    const b = bandProjects(permits, histories, new Set(['L1']), WINDOW, 12);
    const a1 = permit({ permit_number: 'A1', project_id: 'P1', parcel_ids: ['L1'] });
    const one = bandProjects([a1], histories, new Set(['L1']), WINDOW, 12);
    expect(one.rows[0].by).toBe('both');
    expect(b.affordable.n).toBe(2);
  });

  it('takes the lower edge from the band below', () => {
    expect(bandProjects([], [], new Set(), WINDOW, 7).stories).toEqual([5, 7]);
    expect(bandProjects([], [], new Set(), WINDOW, 4).stories).toEqual([1, 4]);
    expect(bandProjects([], [], new Set(), WINDOW, 4).all).toEqual({ n: 0, median: null });
  });
});

describe('parseArgs', () => {
  it('reads the dataset, the band and --json', () => {
    expect(parseArgs(['d'])).toEqual({ dir: 'd', upTo: 12, json: false });
    expect(parseArgs(['d', '--stories', '7', '--json'])).toEqual({
      dir: 'd',
      upTo: 7,
      json: true
    });
  });

  it('refuses a band that is no edge, and a missing dataset', () => {
    expect(parseArgs(['d', '--stories', '9'])).toBeNull();
    expect(parseArgs([])).toBeNull();
    expect(parseArgs(['d', '--other'])).toBeNull();
  });
});
