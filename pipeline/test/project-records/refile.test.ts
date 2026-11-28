import { describe, expect, it } from 'vitest';
import type { RefileReview } from '../../enrichment/refiles-schema';
import {
  deriveProjects,
  serializeHistories,
  serializeProjects
} from '../../project-records/derive';
import {
  clampStages,
  entitledDay,
  filedEvidenceDay,
  rawStages
} from '../../project-records/stages';
import { pathwayOf } from '../../project-records/classify';
import { isSplitPart, linkProjects } from '../../project-records/link';
import { parseAll } from '../../project-records/parse';
import { resolveParcels } from '../../project-records/parcels';
import {
  currentReviews,
  refileCandidates,
  refileChains,
  refileHash,
  lowConfidenceLine,
  parseUnreviewedLine,
  recordedSizes,
  refileLinks,
  refilesListing,
  unreviewedLine,
  type RefileCandidate,
  type ReportedCandidate
} from '../../project-records/refile';
import type { Prj, RawRow } from '../../project-records/types';
import { miniProjectInput } from '../fixtures/mini/projects-raw';
import { ASOF, baseInput, baseRaw, day, permitRow } from './derive-input';

const ts = (iso: string) => `${iso}T00:00:00.000`;

function bytesOf(r: ReturnType<typeof deriveProjects>): string {
  return (
    serializeProjects(r.file) +
    serializeHistories({ schema: 1, asOf: r.file.asOf, histories: r.histories })
  );
}

function linkedOf(raw: ReturnType<typeof baseRaw>) {
  const b = baseInput(raw);
  return linkProjects(parseAll(raw, ASOF), {
    resolve: (blklots) => resolveParcels(blklots, b).ids,
    filedDay: filedEvidenceDay,
    anchorDay: (p) => entitledDay(p) ?? filedEvidenceDay(p),
    exitDay: () => null
  }).projects;
}

const prj = (id: string, lot: string, open: string, units: number, permits = ''): RawRow => ({
  record_id: id,
  record_status: 'Open',
  project_address: '500 TEST AVE 94110',
  block: '3512',
  lot,
  open_date: ts(open),
  building_permits: permits,
  number_of_units_prop: String(units),
  new_construction: 'CHECKED'
});

const EARLIER = '2019-000101PRJ';
const LATER = '2021-000102PRJ';

function scenario(extra: (raw: ReturnType<typeof baseRaw>) => void = () => {}, lot2 = '008') {
  const raw = baseRaw();
  raw['datasf-planning-projects'].push(
    prj(EARLIER, '008', '2019-03-01', 13),
    prj(LATER, lot2, '2021-05-01', 20)
  );
  extra(raw);
  return linkedOf(raw);
}

const byPrimary = (ps: ReturnType<typeof linkedOf>, id: string) =>
  ps.find((p) => p.primary?.recordId === id)!;

describe('refileCandidates', () => {
  it('two projects sharing a parcel in order are one candidate', () => {
    const ps = scenario();
    const e = byPrimary(ps, EARLIER).primary as Prj;
    const l = byPrimary(ps, LATER).primary as Prj;
    const got = refileCandidates(ps);
    expect(got).toEqual([
      { earlier: `PRJ:${EARLIER}`, later: `PRJ:${LATER}`, inputHash: refileHash(e, l) }
    ]);
    expect(got[0].inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('split parts of one record are none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj('2020-000201PRJ', '008', '2020-01-01', 10, '202001010001,202201010002')
    );
    raw['datasf-permits-newcon'].push(
      permitRow({
        number: '202001010001',
        lot: '008',
        status: 'filed',
        filed: '2020-01-01',
        units: 5
      }),
      permitRow({
        number: '202201010002',
        lot: '008',
        status: 'filed',
        filed: '2022-01-01',
        units: 5
      })
    );
    raw['datasf-dev-pipeline'].push(
      {
        blklot: '3512008',
        current_status: 'BP Filed',
        current_status_date: ts('2020-02-01'),
        bpa_no: '202001010001',
        new_pipeline_units: '5'
      },
      {
        blklot: '3512008',
        current_status: 'BP Filed',
        current_status_date: ts('2022-02-01'),
        bpa_no: '202201010002',
        new_pipeline_units: '5'
      }
    );
    const ps = linkedOf(raw).filter((p) => p.primary?.recordId === '2020-000201PRJ');
    expect(ps.map((p) => p.id).filter(isSplitPart)).toHaveLength(2);
    expect(refileCandidates(ps)).toEqual([]);
  });

  it('a completed earlier project is none', () => {
    const ps = scenario((raw) => {
      raw['datasf-planning-projects'][raw['datasf-planning-projects'].length - 2].building_permits =
        '202001010010';
      raw['datasf-permits-newcon'].push(
        permitRow({
          number: '202001010010',
          lot: '008',
          status: 'complete',
          filed: '2019-04-01',
          issued: '2019-09-01',
          completed: '2020-09-01',
          units: 13,
          site: true
        })
      );
      raw['datasf-unit-completions'].push({
        building_permit_application: '202001010010',
        date_issued: ts('2020-09-01'),
        document_type: 'Initial TCO',
        number_of_units_certified: '13'
      });
    });
    // Precondition: the earlier project is complete, so only the completion check can exclude it.
    const earlier = byPrimary(ps, EARLIER);
    expect(clampStages(rawStages(earlier, pathwayOf(earlier))).entered.complete).toBeDefined();
    expect(refileCandidates(ps)).toEqual([]);
  });

  it('an earlier project that reached construction is none', () => {
    const ps = scenario((raw) => {
      raw['datasf-planning-projects'][raw['datasf-planning-projects'].length - 2].building_permits =
        '202001010009';
      raw['datasf-permits-newcon'].push(
        permitRow({
          number: '202001010009',
          lot: '008',
          status: 'issued',
          filed: '2019-04-01',
          issued: '2019-09-01',
          fcd: '2019-10-01',
          units: 13,
          site: true
        })
      );
    });
    expect(refileCandidates(ps)).toEqual([]);
  });

  it('same first day is none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 13),
      prj(LATER, '008', '2019-03-01', 20)
    );
    expect(refileCandidates(linkedOf(raw))).toEqual([]);
  });

  it('different parcels is none', () => {
    expect(refileCandidates(scenario(() => {}, '009'))).toEqual([]);
  });

  it('candidates are sorted by earlier id then later id', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj('2022-000303PRJ', '008', '2022-01-01', 3),
      prj('2018-000301PRJ', '008', '2018-01-01', 1),
      prj('2020-000302PRJ', '008', '2020-01-01', 2)
    );
    const a = 'PRJ:2018-000301PRJ';
    const b = 'PRJ:2020-000302PRJ';
    const c = 'PRJ:2022-000303PRJ';
    expect(refileCandidates(linkedOf(raw)).map((x) => [x.earlier, x.later])).toEqual([
      [a, b],
      [a, c],
      [b, c]
    ]);
  });

  it('the hash changes with either description', () => {
    const ps = scenario();
    const e = byPrimary(ps, EARLIER).primary as Prj;
    const l = byPrimary(ps, LATER).primary as Prj;
    expect(refileHash(e, l)).not.toBe(refileHash({ ...e, description: 'x' }, l));
    expect(refileHash(e, l)).not.toBe(refileHash(e, { ...l, description: 'x' }));
    expect(refileHash(e, l)).not.toBe(refileHash(l, e));
  });

  it('is stable for the same records', () => {
    const ps = scenario();
    expect(refileCandidates(ps)).toEqual(refileCandidates(scenario()));
  });

  it('a pair where only the earlier proposes a home is none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 13),
      prj(LATER, '008', '2021-05-01', 0)
    );
    expect(refileCandidates(linkedOf(raw))).toEqual([]);
  });

  it('a pair where only the later proposes a home is none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 0),
      prj(LATER, '008', '2021-05-01', 20)
    );
    expect(refileCandidates(linkedOf(raw))).toEqual([]);
  });

  it('a pair that proposes no housing is none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 0),
      prj(LATER, '008', '2021-05-01', 0)
    );
    expect(refileCandidates(linkedOf(raw))).toEqual([]);
  });

  it('a count above 0 on a permit only counts as proposing', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 0, '201904010021'),
      prj(LATER, '008', '2021-05-01', 20)
    );
    raw['datasf-permits-newcon'].push(
      permitRow({
        number: '201904010021',
        lot: '008',
        status: 'filed',
        filed: '2019-04-01',
        units: 6
      })
    );
    const ps = linkedOf(raw);
    expect(byPrimary(ps, EARLIER).primary?.unitsProp).toBe(0);
    expect(refileCandidates(ps).map((x) => [x.earlier, x.later])).toEqual([
      [`PRJ:${EARLIER}`, `PRJ:${LATER}`]
    ]);
  });

  it('an earlier project first recorded before 2015-01-01 is none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj('2014-000401PRJ', '008', '2014-06-01', 13),
      prj(LATER, '008', '2021-05-01', 20)
    );
    expect(refileCandidates(linkedOf(raw))).toEqual([]);
  });

  it('a project first recorded on 2015-01-01 is in the window', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj('2015-000402PRJ', '008', '2015-01-01', 13),
      prj(LATER, '008', '2021-05-01', 20)
    );
    expect(refileCandidates(linkedOf(raw)).map((x) => [x.earlier, x.later])).toEqual([
      ['PRJ:2015-000402PRJ', `PRJ:${LATER}`]
    ]);
  });

  it('the first recorded day is the earliest day of any record, not of a stage', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj('2016-000403PRJ', '008', '2016-02-01', 13),
      prj(LATER, '008', '2021-05-01', 20)
    );
    // A child record whose type is no filing evidence, opened before the window.
    raw['datasf-planning-records'].push({
      record_id: '2014-000403SHD',
      record_type: 'SHD',
      record_status: 'Closed',
      block: '3512',
      lot: '008',
      parent_id: '2016-000403PRJ',
      open_date: ts('2014-06-01')
    });
    const ps = linkedOf(raw);
    const earlier = byPrimary(ps, '2016-000403PRJ');
    // Precondition: no stage of the earlier project falls before the window.
    const entered = clampStages(rawStages(earlier, pathwayOf(earlier))).entered;
    expect(Math.min(...(Object.values(entered) as number[]))).toBeGreaterThanOrEqual(
      day('2015-01-01')
    );
    expect(earlier.children.map((c) => c.recordId)).toContain('2014-000403SHD');
    expect(refileCandidates(ps)).toEqual([]);
  });

  it('a day on a non-stage record can make the later project the earlier', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 13),
      prj(LATER, '008', '2021-05-01', 20)
    );
    raw['datasf-planning-records'].push({
      record_id: '2018-000102SHD',
      record_type: 'SHD',
      record_status: 'Closed',
      block: '3512',
      lot: '008',
      parent_id: LATER,
      open_date: ts('2018-06-01')
    });
    const ps = linkedOf(raw);
    // Precondition: by stage days the later project is still the later.
    const later = byPrimary(ps, LATER);
    expect(clampStages(rawStages(later, pathwayOf(later))).entered.filed).toBe(day('2021-05-01'));
    expect(refileCandidates(ps).map((x) => [x.earlier, x.later])).toEqual([
      [`PRJ:${LATER}`, `PRJ:${EARLIER}`]
    ]);
  });

  it('a day on a non-stage record that ties the first days drops the pair', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 13),
      prj(LATER, '008', '2021-05-01', 20)
    );
    raw['datasf-planning-records'].push({
      record_id: '2019-000102SHD',
      record_type: 'SHD',
      record_status: 'Closed',
      block: '3512',
      lot: '008',
      parent_id: LATER,
      open_date: ts('2019-03-01')
    });
    expect(refileCandidates(linkedOf(raw))).toEqual([]);
  });

  it('a day before 2015 on a development-pipeline row does not count', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 13),
      prj(LATER, '008', '2021-05-01', 20)
    );
    raw['datasf-dev-pipeline'].push({
      blklot: '3512008',
      current_status: 'PL Filed',
      current_status_date: ts('2014-06-01'),
      case_no: EARLIER,
      new_pipeline_units: '13'
    });
    const ps = linkedOf(raw);
    // Precondition: the row is the earlier project's.
    expect(byPrimary(ps, EARLIER).pipelineRows.map((r) => r.statusDay)).toEqual([
      day('2014-06-01')
    ]);
    expect(refileCandidates(ps).map((x) => [x.earlier, x.later])).toEqual([
      [`PRJ:${EARLIER}`, `PRJ:${LATER}`]
    ]);
  });

  it('a day before 2015 on a completion row does not count', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 13),
      prj(LATER, '008', '2021-05-01', 20, '202106010051')
    );
    raw['datasf-permits-newcon'].push(
      permitRow({
        number: '202106010051',
        lot: '008',
        status: 'filed',
        filed: '2021-06-01',
        units: 20
      })
    );
    raw['datasf-unit-completions'].push({
      building_permit_application: '202106010051',
      date_issued: ts('2014-06-01'),
      document_type: 'Initial TCO',
      number_of_units_certified: '20'
    });
    const ps = linkedOf(raw);
    // Precondition: the completion row is the later project's.
    expect(byPrimary(ps, LATER).completions.map((c) => c.day)).toEqual([day('2014-06-01')]);
    expect(refileCandidates(ps).map((x) => [x.earlier, x.later])).toEqual([
      [`PRJ:${EARLIER}`, `PRJ:${LATER}`]
    ]);
  });

  it('a day before 2015 on a Planning review-time row does not count', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      prj(EARLIER, '008', '2019-03-01', 13),
      prj(LATER, '008', '2021-05-01', 20)
    );
    raw['datasf-planning-review'].push({
      b1_alt_id: EARLIER,
      start_event_type: 'accepted',
      start_event_date: ts('2014-06-01')
    });
    const ps = linkedOf(raw);
    // Precondition: the d4jk row is the earlier project's.
    expect(byPrimary(ps, EARLIER).reviews.map((r) => r.startDay)).toEqual([day('2014-06-01')]);
    expect(refileCandidates(ps).map((x) => [x.earlier, x.later])).toEqual([
      [`PRJ:${EARLIER}`, `PRJ:${LATER}`]
    ]);
  });

  it('a pair whose earlier proposes exactly its existing units is none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      { ...prj(EARLIER, '008', '2019-03-01', 13), number_of_units_exist: '13' },
      prj(LATER, '008', '2021-05-01', 20)
    );
    expect(refileCandidates(linkedOf(raw))).toEqual([]);
  });

  it('a pair whose later proposes exactly its existing units is none', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(prj(EARLIER, '008', '2019-03-01', 13), {
      ...prj(LATER, '008', '2021-05-01', 20, '202106010061'),
      number_of_units_exist: '20'
    });
    raw['datasf-permits-newcon'].push({
      ...permitRow({
        number: '202106010061',
        lot: '008',
        status: 'filed',
        filed: '2021-06-01',
        units: 20
      }),
      existing_units: '20'
    });
    const ps = linkedOf(raw);
    // Precondition: the later's permit states 20 proposed and 20 existing.
    const permit = byPrimary(ps, LATER).permits[0];
    expect([permit.proposedUnits, permit.existingUnits]).toEqual([20, 20]);
    expect(refileCandidates(ps)).toEqual([]);
  });

  it('added homes stated on a permit only make one candidate', () => {
    const raw = baseRaw();
    raw['datasf-planning-projects'].push(
      { ...prj(EARLIER, '008', '2019-03-01', 4, '201904010071'), number_of_units_exist: '4' },
      prj(LATER, '008', '2021-05-01', 20)
    );
    raw['datasf-permits-newcon'].push({
      ...permitRow({
        number: '201904010071',
        lot: '008',
        status: 'filed',
        filed: '2019-04-01',
        units: 13
      }),
      existing_units: '4'
    });
    const ps = linkedOf(raw);
    expect(byPrimary(ps, EARLIER).primary?.unitsExist).toBe(4);
    expect(refileCandidates(ps).map((x) => [x.earlier, x.later])).toEqual([
      [`PRJ:${EARLIER}`, `PRJ:${LATER}`]
    ]);
  });

  it('a record with proposed units and no existing count proposes a home', () => {
    const ps = scenario();
    // Precondition: neither record states an existing count, and neither has a permit.
    for (const id of [EARLIER, LATER]) {
      expect(byPrimary(ps, id).primary?.unitsExist).toBeNull();
      expect(byPrimary(ps, id).permits).toEqual([]);
    }
    expect(refileCandidates(ps)).toHaveLength(1);
  });

  it('pathway and stages are read as the derivation reads them', () => {
    const ps = scenario();
    for (const p of ps) expect(clampStages(rawStages(p, pathwayOf(p))).entered).toBeDefined();
  });
});

const hex = (c: string) => c.repeat(64);
const cand = (earlier: string, later: string): RefileCandidate => ({
  earlier,
  later,
  inputHash: hex('b')
});
const rev = (c: RefileCandidate, label: RefileReview['label']): RefileReview => ({
  earlier: c.earlier,
  later: c.later,
  label,
  confidence: 'high',
  reason: 'r',
  inputHash: c.inputHash
});

describe('refileLinks', () => {
  it('a review with the old hash does not apply', () => {
    const ps = scenario();
    const e = byPrimary(ps, EARLIER).primary as Prj;
    const l = byPrimary(ps, LATER).primary as Prj;
    const old = refileHash(e, l);
    const changed = scenario((raw) => {
      const row = raw['datasf-planning-projects'].find((r) => r.record_id === EARLIER)!;
      row.description = 'new description';
    });
    const cands = refileCandidates(changed);
    expect(cands).toHaveLength(1);
    expect(cands[0].inputHash).not.toBe(old);
    const stale: RefileReview = { ...rev(cands[0], 'refile'), inputHash: old };
    expect(currentReviews(cands, [stale])).toEqual([]);
    const links = refileLinks(cands, [stale]);
    expect(links.tied.size).toBe(0);
    expect(links.unreviewed).toEqual(cands);
  });

  it('labels sort into links', () => {
    const [ab, cd, ef] = [cand('A', 'B'), cand('C', 'D'), cand('E', 'F')];
    const all = [ab, cd, ef];
    const got = refileLinks(all, [
      rev(ab, 'refile'),
      rev(cd, 'not-a-project'),
      rev(ef, 'unrelated')
    ]);
    expect(got.tied).toEqual(new Map([['A', 'B']]));
    expect(got.notProjects).toEqual(new Set(['D']));
    expect(got.unreviewed).toEqual([]);
    expect(got.dropped).toEqual([]);
    const none = refileLinks(all, []);
    expect(none.unreviewed).toEqual(all);
    expect(none.tied.size).toBe(0);
  });

  it('refileChains', () => {
    expect(
      refileChains(
        new Map([
          ['A', 'B'],
          ['B', 'C']
        ])
      )
    ).toEqual([['A', 'B', 'C']]);
    expect(
      refileChains(
        new Map([
          ['A', 'B'],
          ['D', 'E']
        ])
      )
    ).toEqual([
      ['A', 'B'],
      ['D', 'E']
    ]);
  });

  it('a pair inside a tied chain is covered', () => {
    const [ab, ac, bc] = [cand('A', 'B'), cand('A', 'C'), cand('B', 'C')];
    const got = refileLinks([ab, ac, bc], [rev(ab, 'refile'), rev(bc, 'refile')]);
    expect(got.tied).toEqual(
      new Map([
        ['A', 'B'],
        ['B', 'C']
      ])
    );
    expect(got.unreviewed).toEqual([]);
  });

  it('not-a-project wins over refile', () => {
    const [ab, bc] = [cand('A', 'B'), cand('B', 'C')];
    const first = refileLinks([ab, bc], [rev(ab, 'refile'), rev(bc, 'not-a-project')]);
    expect(first.tied).toEqual(new Map([['A', 'B']]));
    expect(first.notProjects).toEqual(new Set(['C']));

    const xb = cand('X', 'B');
    const second = refileLinks([ab, xb], [rev(ab, 'refile'), rev(xb, 'not-a-project')]);
    expect(second.tied.size).toBe(0);
    expect(second.notProjects).toEqual(new Set(['B']));
    expect(second.dropped).toHaveLength(1);
    expect(second.dropped[0]).toContain('A');
    expect(second.dropped[0]).toContain('B');
  });
});

describe('re-file links before derive is wired', () => {
  it('deriveProjects with refile reviews gives what it gives without', () => {
    const review: RefileReview = {
      earlier: 'PRJ:2019-000001PRJ',
      later: 'PRJ:2016-000006PRJ',
      label: 'refile',
      confidence: 'high',
      reason: 'same site, same sponsor',
      inputHash: hex('a')
    };
    expect(bytesOf(deriveProjects(miniProjectInput(), { refileReviews: [review] }))).toBe(
      bytesOf(deriveProjects(miniProjectInput()))
    );
  });
});

describe('report lines', () => {
  const c: ReportedCandidate = {
    earlier: {
      project: 'PRJ:2019-000101PRJ',
      record: '2019-000101PRJ',
      address: '100 "TEST" AVE',
      openDay: '2019-03-01',
      status: 'Open',
      units: 13,
      description: 'Thirteen "new" homes\nover a garage'
    },
    later: {
      project: 'PRJ:2021-000102PRJ',
      record: '2021-000102PRJ',
      address: null,
      openDay: null,
      status: null,
      units: null,
      description: null
    },
    inputHash: hex('c')
  };

  it('an unreviewed line parses back to its candidate', () => {
    const line = unreviewedLine(c);
    expect(line.startsWith('refiles: unreviewed ')).toBe(true);
    expect(line).not.toContain('\n');
    expect(parseUnreviewedLine(line)).toEqual(c);
  });

  it('any other warning is not an unreviewed line', () => {
    const low: RefileReview = {
      earlier: 'PRJ:a',
      later: 'PRJ:b',
      label: 'refile',
      confidence: 'low',
      reason: 'r',
      inputHash: hex('d')
    };
    for (const w of [
      lowConfidenceLine(low, '100 TEST AVE', '102 TEST AVE'),
      'pipeline has no valid current_status_date; cutoff = asOf',
      'refiles: unreviewed not json',
      'refiles: unreviewed {"earlier":1}',
      'refiles: unreviewed null'
    ]) {
      expect(parseUnreviewedLine(w), w).toBeNull();
    }
  });

  it('a low-confidence line names both ids and addresses', () => {
    const low: RefileReview = {
      earlier: 'PRJ:a',
      later: 'PRJ:b',
      label: 'refile',
      confidence: 'low',
      reason: 'r',
      inputHash: hex('d')
    };
    expect(lowConfidenceLine(low, '100 TEST AVE', '102 TEST AVE')).toBe(
      'refiles: low confidence refile PRJ:a (100 TEST AVE) -> PRJ:b (102 TEST AVE)'
    );
  });
});

describe('recordedSizes', () => {
  it('one replaced filing gives one refiled entry', () => {
    const sizes = recordedSizes({
      replaced: [
        { units: 13, stories: null, until: day('2021-05-01'), recordId: '2019-000101PRJ' }
      ],
      resized: null
    });
    expect(sizes).toEqual([
      {
        units: 13,
        stories: null,
        until: day('2021-05-01'),
        change: 'refiled',
        source: { dataset: 'qvu5-m3a2', id: '2019-000101PRJ' }
      }
    ]);
  });

  it('empty input gives undefined', () => {
    expect(recordedSizes({ replaced: [], resized: null })).toBeUndefined();
  });

  it('a filing with no units gives no entry', () => {
    const replaced = [{ units: null, stories: 4, until: day('2021-05-01'), recordId: 'a' }];
    expect(recordedSizes({ replaced, resized: null })).toBeUndefined();
  });

  it('entries come out in order of until', () => {
    const sizes = recordedSizes({
      replaced: [
        { units: 20, stories: 5, until: day('2023-02-01'), recordId: 'b' },
        { units: 13, stories: null, until: day('2021-05-01'), recordId: 'a' }
      ],
      resized: { units: 26, until: day('2022-03-01'), recordId: 'c' }
    });
    expect(sizes?.map((s) => [s.units, s.until, s.change, s.stories])).toEqual([
      [13, day('2021-05-01'), 'refiled', null],
      [26, day('2022-03-01'), 'resized', null],
      [20, day('2023-02-01'), 'refiled', 5]
    ]);
  });
});

describe('refilesListing', () => {
  const rec = (project: string, record: string, address: string | null, units: number | null) => ({
    project,
    record,
    address,
    openDay: '2020-01-02',
    status: 'Filed',
    units,
    description: `Build ${record}`
  });
  const candidate: ReportedCandidate = {
    earlier: rec('101', '2020-000101PRJ', '1 Main St', 12),
    later: rec('102', '2021-000102PRJ', '1 Main St', 20),
    inputHash: 'a'.repeat(64)
  };
  const review = (inputHash: string): RefileReview => ({
    earlier: '101',
    later: '102',
    label: 'refile',
    confidence: 'high',
    reason: 'same project',
    inputHash
  });

  it('lists an unreviewed candidate with both records and the hash', () => {
    const text = refilesListing({ warnings: [unreviewedLine(candidate)], reviews: [] }).join('\n');
    for (const part of [
      '101',
      '102',
      '2020-000101PRJ',
      '2021-000102PRJ',
      '1 Main St',
      '2020-01-02',
      'Filed',
      '12',
      '20',
      'Build 2020-000101PRJ',
      'Build 2021-000102PRJ',
      `hash ${'a'.repeat(64)}`
    ]) {
      expect(text).toContain(part);
    }
  });

  it('leaves out a candidate whose hash a review now carries', () => {
    const out = refilesListing({
      warnings: [unreviewedLine(candidate)],
      reviews: [review('a'.repeat(64))]
    });
    expect(out.join('\n')).not.toContain('2020-000101PRJ');
    expect(out[out.length - 1]).toContain('0');
  });

  it("lists it when the review's hash differs", () => {
    const out = refilesListing({
      warnings: [unreviewedLine(candidate)],
      reviews: [review('b'.repeat(64))]
    });
    expect(out.join('\n')).toContain('2020-000101PRJ');
  });

  it('ignores other warnings', () => {
    const out = refilesListing({
      warnings: [
        'pipeline has no valid current_status_date; cutoff = asOf',
        lowConfidenceLine(review('a'.repeat(64)), '1 Main St', null)
      ],
      reviews: []
    });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('0');
  });
});
