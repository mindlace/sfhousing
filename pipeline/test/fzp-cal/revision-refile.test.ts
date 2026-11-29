// The resize fit and re-filed projects (refile-links spec §sec-design-resize): a tied history's
// change of size, the fit's figures and the report hook.
import { describe, expect, it } from 'vitest';
import { FIXTURE_CAL, LIVE_CAL } from '../../lib/fzp-cal/config';
import {
  revisionDiagnostics,
  revisionModel,
  revisionPairs,
  revisionReportExtra
} from '../../lib/fzp-cal/revision';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import type { CalProfile, NormHistory } from '../../lib/fzp-cal/types';
import { isoToDay } from '../../project-records/multiphase';
import { PR } from '../../lib/quality-rules/pr';
import type { Day, ProjectHistory, Stage } from '../../../src/lib/timelapse/types';

const d = isoToDay;
const ASOF = d('2026-09-30');

function hist(
  id: string,
  eff: Partial<Record<Stage, Day>>,
  unitsAt: ProjectHistory['unitsAt'],
  opts: {
    complete?: boolean;
    quality?: string[];
    planningProposed?: ProjectHistory['planningProposed'];
  } = {}
): NormHistory {
  const end: ProjectHistory['end'] = opts.complete
    ? { kind: 'complete', day: eff.complete ?? d('2024-01-01') }
    : { kind: 'open', lastObserved: ASOF };
  return {
    id,
    pathway: 'discretionary',
    parcelIds: [],
    eff,
    end,
    purgeCensored: false,
    src: {
      id,
      pathway: 'discretionary',
      parcelIds: [],
      entered: eff,
      end,
      unitsAt,
      existingUnits: 0,
      storiesProposed: null,
      baseStoriesAtFiling: null,
      sources: [],
      quality: opts.quality ?? [],
      planningProposed: opts.planningProposed
    }
  };
}

const TIED = { quality: [PR.historyRefiled] };

/** The 62-then-89 history: first filed 2018, entitled 2020, re-filed at 89 homes, no permit. */
const tied62to89 = (quality: string[] = TIED.quality) =>
  hist(
    'tied',
    { filed: d('2018-01-01'), entitled: d('2020-06-01') },
    { filed: 62 },
    { quality, planningProposed: { units: 89, affordable: null } }
  );

describe('revisionPairs: tied histories', () => {
  it('a tied history of 62 then 89 homes with no permit adds one changed-size pair at permitFiled', () => {
    const { pairs } = revisionPairs([tied62to89()], ASOF);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].at).toBe('permitFiled');
    expect(pairs[0].revised).toBe(true);
    expect(pairs[0].tied).toBe(true);
    expect(pairs[0].id).toBe('tied');
    expect(pairs[0].ratio).toBeCloseTo(1.435, 3);
  });

  it('an untied history with no permit adds none', () => {
    expect(revisionPairs([tied62to89([])], ASOF).pairs).toEqual([]);
  });

  it('a tied history with a permit reads the permit', () => {
    const h = hist(
      'tied',
      { filed: d('2018-01-01'), permitFiled: d('2020-06-01') },
      { filed: 62, permitFiled: 70 },
      { ...TIED, planningProposed: { units: 89, affordable: null } }
    );
    const { pairs } = revisionPairs([h], ASOF);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].ratio).toBeCloseTo(70 / 62, 9);
  });
});

/** revision.test.ts's builders. */
const pf = (id: string, filedUnits: number, permitUnits: number) =>
  hist(
    id,
    { filed: d('2018-01-01'), permitFiled: d('2019-01-01') },
    { filed: filedUnits, permitFiled: permitUnits }
  );
const done = (id: string, permitUnits: number, completeUnits: number) =>
  hist(
    id,
    {
      filed: d('2018-01-01'),
      permitFiled: d('2019-01-01'),
      permitIssued: d('2020-01-01'),
      construction: d('2021-01-01'),
      complete: d('2023-01-01')
    },
    { permitFiled: permitUnits, complete: completeUnits },
    { complete: true }
  );
const carriedQ = (h: NormHistory, rule = 'pr.units.split-filed'): NormHistory => ({
  ...h,
  src: { ...h.src, quality: [rule] }
});
const REV3: CalProfile = { ...FIXTURE_CAL, revMinN: 3 };

describe('revisionPairs: pr.units.site-part', () => {
  it('a history carrying pr.units.site-part adds no first pair', () => {
    // Precondition: without the rule the history's filed-to-permit pair counts.
    expect(revisionPairs([pf('site', 1100, 241)], ASOF).pairs).toHaveLength(1);
    expect(
      revisionPairs([carriedQ(pf('site', 1100, 241), 'pr.units.site-part')], ASOF).pairs
    ).toEqual([]);
  });
});

/** revision.test.ts's cases; their outputs were recorded before revisionPairs existed. */
const CASES: Record<string, { norm: NormHistory[]; cal: CalProfile }> = {
  permitFiled: {
    norm: [pf('a', 10, 10), pf('b', 10, 12), pf('c', 20, 20), pf('d', 8, 4)],
    cal: FIXTURE_CAL
  },
  permitIssued: {
    norm: [
      done('a', 10, 10),
      done('b', 10, 15),
      hist(
        'open',
        { filed: d('2018-01-01'), permitFiled: d('2019-01-01'), complete: d('2023-01-01') },
        { permitFiled: 10, complete: 20 }
      )
    ],
    cal: FIXTURE_CAL
  },
  window: {
    norm: [
      hist(
        'early',
        { filed: d('2013-01-01'), permitFiled: d('2014-12-31') },
        { filed: 4, permitFiled: 8 }
      ),
      hist('late', { filed: d('2025-01-01'), permitFiled: ASOF + 1 }, { filed: 4, permitFiled: 8 }),
      hist(
        'edge',
        { filed: d('2014-01-01'), permitFiled: d('2015-01-01') },
        { filed: 4, permitFiled: 8 }
      ),
      hist('first', { permitFiled: d('2019-01-01') }, { filed: 4, permitFiled: 8 })
    ],
    cal: FIXTURE_CAL
  },
  clamp: {
    norm: [pf('z', 10, 1), done('b', 1, 5), pf('c', 10, 10), done('a', 10, 1)],
    cal: FIXTURE_CAL
  },
  carried: {
    norm: [
      carriedQ(pf('z', 6, 6)),
      pf('a', 10, 12),
      carriedQ(pf('m', 3, 3), 'pr.units.filed-zero'),
      carriedQ(
        hist(
          'c',
          {
            filed: d('2018-01-01'),
            permitFiled: d('2019-01-01'),
            permitIssued: d('2020-01-01'),
            construction: d('2021-01-01'),
            complete: d('2023-01-01')
          },
          { filed: 8, permitFiled: 8, complete: 12 },
          { complete: true }
        )
      ),
      done('d', 10, 10)
    ],
    cal: FIXTURE_CAL
  },
  pooled: {
    norm: [pf('a', 10, 10), pf('b', 10, 10), pf('c', 10, 5), done('d', 10, 20), done('e', 10, 20)],
    cal: REV3
  },
  noEvidence: { norm: [pf('a', 10, 20), done('b', 10, 20)], cal: REV3 },
  empty: { norm: [], cal: LIVE_CAL }
};

/** revisionModel on CASES, recorded before the refactor that added revisionPairs. */
const EXPECTED: Record<string, unknown> = {
  permitFiled: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0.5,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0.5, 0, 0, 0, 0.5, 0, 0, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 0.5,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0.5, 0, 0, 0, 0.5, 0, 0, 0]
          }
        }
      ],
      provenance: {
        tier: 2,
        label: 'SF Planning & permit records 2015–2026: resizing before construction (tier 2)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "pairs: permitFiled 4 pairs, own; permitIssued 0 pairs, fewer than REV_MIN_N = 2, so all 4 pairs pooled; permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 0 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 0 of 2 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 4,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 0, of: 2, sample: [] },
    carried: { fired: 0, of: 4, sample: [] }
  },
  permitIssued: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0.5,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 0, 0, 0, 1, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 0.5,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 0, 0, 0, 1, 0]
          }
        }
      ],
      provenance: {
        tier: 2,
        label: 'SF Planning & permit records 2015–2026: resizing before construction (tier 2)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "pairs: permitFiled 0 pairs, fewer than REV_MIN_N = 2, so all 2 pairs pooled; permitIssued 2 pairs, own; permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 0 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 0 of 1 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 2,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 0, of: 1, sample: [] },
    carried: { fired: 0, of: 2, sample: [] }
  },
  window: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 1, 0, 0, 0, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 0,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 1, 0, 0, 0, 0]
          }
        }
      ],
      provenance: {
        tier: 4,
        label: 'Resizing before construction: no revision evidence (tier 4)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "no revision evidence: pairs: permitFiled 1 pairs and 1 pooled, fewer than REV_MIN_N = 2: no revision evidence, probability 0 (tier 4); permitIssued 0 pairs and 1 pooled, fewer than REV_MIN_N = 2: no revision evidence, probability 0 (tier 4); permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 0 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 0 of 1 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 1,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 0, of: 1, sample: [] },
    carried: { fired: 0, of: 1, sample: [] }
  },
  clamp: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0.5,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [1, 0, 0, 0, 0, 0, 0, 0, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 1,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0.5, 0, 0, 0, 0, 0, 0, 0, 0.5]
          }
        }
      ],
      provenance: {
        tier: 2,
        label: 'SF Planning & permit records 2015–2026: resizing before construction (tier 2)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "pairs: permitFiled 2 pairs, own; permitIssued 2 pairs, own; permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 0 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 3 of 3 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 4,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 3, of: 3, sample: ['a:permitIssued', 'b:permitIssued', 'z:permitFiled'] },
    carried: { fired: 0, of: 4, sample: [] }
  },
  carried: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0.666667,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 0, 0.5, 0, 0.5, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 0.5,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 0, 0, 0, 1, 0]
          }
        }
      ],
      provenance: {
        tier: 2,
        label: 'SF Planning & permit records 2015–2026: resizing before construction (tier 2)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "pairs: permitFiled 1 pairs, fewer than REV_MIN_N = 2, so all 3 pairs pooled; permitIssued 2 pairs, own; permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 3 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 0 of 2 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 3,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 0, of: 2, sample: [] },
    carried: { fired: 3, of: 6, sample: ['c:permitFiled', 'm:permitFiled', 'z:permitFiled'] }
  },
  pooled: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0.333333,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 1, 0, 0, 0, 0, 0, 0, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 0.6,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0.333333, 0, 0, 0, 0, 0, 0, 0.666667]
          }
        }
      ],
      provenance: {
        tier: 2,
        label: 'SF Planning & permit records 2015–2026: resizing before construction (tier 2)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "pairs: permitFiled 3 pairs, own; permitIssued 2 pairs, fewer than REV_MIN_N = 3, so all 5 pairs pooled; permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 0 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 0 of 3 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 5,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 0, of: 3, sample: [] },
    carried: { fired: 0, of: 5, sample: [] }
  },
  noEvidence: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 1, 0, 0, 0, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 0,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 1, 0, 0, 0, 0]
          }
        }
      ],
      provenance: {
        tier: 4,
        label: 'Resizing before construction: no revision evidence (tier 4)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "no revision evidence: pairs: permitFiled 1 pairs and 2 pooled, fewer than REV_MIN_N = 3: no revision evidence, probability 0 (tier 4); permitIssued 1 pairs and 2 pooled, fewer than REV_MIN_N = 3: no revision evidence, probability 0 (tier 4); permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 0 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 0 of 2 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 2,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 0, of: 2, sample: [] },
    carried: { fired: 0, of: 2, sample: [] }
  },
  empty: {
    revision: {
      at: [
        {
          stage: 'permitFiled',
          probability: 0,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 1, 0, 0, 0, 0]
          }
        },
        {
          stage: 'permitIssued',
          probability: 0,
          ratio: {
            edges: [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3],
            probs: [0, 0, 0, 0, 1, 0, 0, 0, 0]
          }
        }
      ],
      provenance: {
        tier: 4,
        label: 'Resizing before construction: no revision evidence (tier 4)',
        sources: [
          {
            label: 'SF Planning projects (DataSF qvu5-m3a2)',
            url: 'https://data.sf.gov/d/qvu5-m3a2'
          },
          {
            label: 'SF building permits (DataSF i98e-djp9)',
            url: 'https://data.sf.gov/d/i98e-djp9'
          },
          {
            label: 'SF housing unit completions (DataSF j67f-aayr)',
            url: 'https://data.sf.gov/d/j67f-aayr'
          }
        ],
        method:
          "no revision evidence: pairs: permitFiled 0 pairs and 0 pooled, fewer than REV_MIN_N = 30: no revision evidence, probability 0 (tier 4); permitIssued 0 pairs and 0 pooled, fewer than REV_MIN_N = 30: no revision evidence, probability 0 (tier 4); permitFiled compares the PRJ units with the permit's units; permitIssued compares the permit's units with the completed units, completed projects only, and T4c allows no revision on or after construction, so that permit-to-completion change is placed on entering permitIssued (tier 2 attribution); a pair counts when both counts are at least 1 and the later stage was entered in 2015-01-01 to 2026-09-30; a project's first stage is never revised; 0 pairs with a carried-back earlier home count excluded (partner ruling; rule sc.revision.carried-excluded); revised means the counts differ; ratio bins 0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3 (tier 4), a ratio of exactly 3 in the last bin; 0 of 0 revised pairs clamped to 0.25x to 3x (sc.revision.ratio-clamp, tier 4); probs rounded to 6 decimals, the residual to the largest; units are cross-record (T4d)",
        n: 0,
        window: ['2015-01-01', '2026-09-30']
      }
    },
    clamp: { fired: 0, of: 0, sample: [] },
    carried: { fired: 0, of: 0, sample: [] }
  }
};

describe('revisionModel: unchanged on untied histories', () => {
  it.each(Object.keys(CASES))('the model is unchanged on untied histories: %s', (name) => {
    const { norm, cal } = CASES[name];
    expect(JSON.parse(JSON.stringify(revisionModel(norm, ASOF, cal)))).toEqual(EXPECTED[name]);
  });
});

describe('revisionDiagnostics and revisionReportExtra', () => {
  /** Untied histories first recorded in 2016 with permits filed in 2019. */
  const early = (id: string, filedUnits: number, permitUnits: number) =>
    hist(
      id,
      { filed: d('2016-03-01'), permitFiled: d('2019-03-01') },
      { filed: filedUnits, permitFiled: permitUnits }
    );
  const norm = [tied62to89(), early('same', 10, 10), early('grew', 10, 12)];

  it('the hook prints the fit’s figures', () => {
    const m = revisionModel(norm, ASOF, FIXTURE_CAL);
    const diag = revisionDiagnostics(m.revision);
    expect(diag).toBeDefined();
    const row = diag!.pairs.find((p) => p.at === 'permitFiled');
    expect(row).toEqual({ at: 'permitFiled', all: 3, allChanged: 2, untied: 2, untiedChanged: 1 });
    expect(diag!.pairs.find((p) => p.at === 'permitIssued')).toEqual({
      at: 'permitIssued',
      all: 0,
      allChanged: 0,
      untied: 0,
      untiedChanged: 0
    });
    expect(diag!.bands.map((b) => b.from)).toEqual([2015]);
    const band = diag!.bands[0];
    expect(band.all.projects).toBe(3);
    expect(band.all.changedShare).toBeCloseTo(2 / 3, 9);
    expect(band.untied.projects).toBe(2);
    expect(band.untied.changedShare).toBe(0.5);
    expect(band.untied.medianChange).toBeCloseTo(1.2, 9);

    const lines = revisionReportExtra({ calibration: { revision: m.revision } } as CalOutput);
    const text = lines.join('\n');
    expect(text).toContain('| pairs | all histories | without tied histories |');
    expect(lines.find((l) => l.startsWith('| permitFiled pairs |'))).toBe(
      '| permitFiled pairs | 3 | 2 |'
    );
    expect(lines.find((l) => l.startsWith('| permitFiled changed size |'))).toBe(
      '| permitFiled changed size | 2 | 1 |'
    );
    expect(lines.find((l) => l.startsWith('| permitIssued pairs |'))).toBe(
      '| permitIssued pairs | 0 | 0 |'
    );
    const bandLine = lines.find((l) => l.startsWith('| 2015–2019 |'));
    expect(bandLine).toBeDefined();
    expect(bandLine).toContain('| 3 |');
    expect(bandLine).toContain('0.667');
    expect(bandLine).toContain('0.500');
  });

  it('a model built by hand has no figures', () => {
    const m = revisionModel(norm, ASOF, FIXTURE_CAL);
    const copy = structuredClone(m.revision);
    expect(revisionDiagnostics(copy)).toBeUndefined();
    expect(revisionReportExtra({ calibration: { revision: copy } } as CalOutput)).toEqual([
      'Resize figures by re-filing and by band are not available for this model.'
    ]);
  });

  it('an output with no model to report on gives no line', () => {
    expect(revisionReportExtra({} as CalOutput)).toEqual([]);
    expect(revisionReportExtra({ calibration: {} } as CalOutput)).toEqual([]);
  });

  it('a tied history does not change the untied figures', () => {
    const withTied = revisionDiagnostics(revisionModel(norm, ASOF, FIXTURE_CAL).revision)!;
    const without = revisionDiagnostics(revisionModel(norm.slice(1), ASOF, FIXTURE_CAL).revision)!;
    expect(
      withTied.pairs.map(({ at, untied, untiedChanged }) => [at, untied, untiedChanged])
    ).toEqual(without.pairs.map(({ at, untied, untiedChanged }) => [at, untied, untiedChanged]));
    expect(withTied.bands.map((b) => b.untied)).toEqual(without.bands.map((b) => b.untied));
  });
});
