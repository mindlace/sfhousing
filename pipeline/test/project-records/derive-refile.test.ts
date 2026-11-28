// Re-file links through deriveProjects (refile-links spec, Tying and Counts): a reviewed `refile`
// pair is one history under the later's id from the first filing; an unreviewed or `unrelated` pair
// changes nothing and is counted and listed. No label removes a record (owner's ruling 18).
import { describe, expect, it } from 'vitest';
import { STAGE_ORDER } from '../../../src/lib/timelapse/types';
import {
  RefilesFormatError,
  type RefileLabel,
  type RefileReview
} from '../../enrichment/refiles-schema';
import { deriveProjects, serializeProjects, type DeriveResult } from '../../project-records/derive';
import { checkV23 } from '../../project-records/invariants';
import { revisionPairs } from '../../lib/fzp-cal/revision';
import { normalise } from '../../lib/fzp-cal/spells';
import { isoOf, parseAll } from '../../project-records/parse';
import { lowConfidenceLine, parseUnreviewedLine, refileHash } from '../../project-records/refile';
import type { Prj, ProjectSourceId, RawRow } from '../../project-records/types';
import { ASOF, baseInput, baseRaw, day, permitRow } from './derive-input';

const ts = (iso: string) => `${iso}T00:00:00.000`;

const EARLIER = '2019-000101PRJ';
const LATER = '2021-000102PRJ';
const THIRD = '2023-000103PRJ';
const E = `PRJ:${EARLIER}`;
const L = `PRJ:${LATER}`;
const T = `PRJ:${THIRD}`;
const OURS = [E, L, T];

type Raw = Record<ProjectSourceId, RawRow[]>;

const prjRow = (
  id: string,
  open: string,
  units: number,
  address: string,
  description: string
): RawRow => ({
  record_id: id,
  record_status: 'Open',
  project_address: address,
  block: '3512',
  lot: '008',
  open_date: ts(open),
  building_permits: '',
  number_of_units_prop: String(units),
  new_construction: 'CHECKED',
  description
});

const pipelineRow = (id: string, units: number): RawRow => ({
  blklot: '3512008',
  current_status: 'PL Filed',
  current_status_date: ts('2026-07-01'),
  case_no: id,
  new_pipeline_units: String(units)
});

/** Two (or three) Planning projects on lot 008, each in flight alone through its pipeline row. */
function rawOf(o: { later?: boolean; third?: boolean; edit?: (raw: Raw) => void } = {}): Raw {
  const raw = baseRaw();
  const planning = raw['datasf-planning-projects'];
  const pipeline = raw['datasf-dev-pipeline'];
  planning.push(prjRow(EARLIER, '2019-03-01', 13, '100 TEST AVE', 'Thirteen homes'));
  pipeline.push(pipelineRow(EARLIER, 13));
  if (o.later !== false) {
    planning.push(prjRow(LATER, '2021-05-01', 20, '102 TEST AVE', 'Twenty "new" homes\nrevised'));
    pipeline.push(pipelineRow(LATER, 20));
  }
  if (o.third) {
    planning.push(prjRow(THIRD, '2023-02-01', 26, '104 TEST AVE', 'Twenty-six homes'));
    pipeline.push(pipelineRow(THIRD, 26));
  }
  o.edit?.(raw);
  return raw;
}

const rowOf = (raw: Raw, id: string) =>
  raw['datasf-planning-projects'].find((r) => r.record_id === id) as RawRow;

function prjsOf(raw: Raw): Map<string, Prj> {
  return parseAll(raw, ASOF).prjs;
}

/** A current review of (earlier, later): its hash from the records as parsed. */
function review(
  raw: Raw,
  earlier: string,
  later: string,
  label: RefileLabel,
  confidence: 'high' | 'low' = 'high'
): RefileReview {
  const prjs = prjsOf(raw);
  return {
    earlier: `PRJ:${earlier}`,
    later: `PRJ:${later}`,
    label,
    confidence,
    reason: 'Same site.',
    inputHash: refileHash(prjs.get(earlier) as Prj, prjs.get(later) as Prj)
  };
}

function run(raw: Raw, refileReviews?: RefileReview[]): DeriveResult {
  return deriveProjects(baseInput(raw), { counts: {}, refileReviews });
}

const historyOf = (r: DeriveResult, id: string) => r.histories.find((h) => h.id === id);
const projectOf = (r: DeriveResult, id: string) => r.file.projects.find((p) => p.id === id);
const ours = (r: DeriveResult) => r.histories.filter((h) => OURS.includes(h.id)).map((h) => h.id);

/** Review Focus 1: the earlier holds a permit issued before the later's first day; the later is
 * entitled after it, so the merged map needs a forward clamp. */
function mergedRaw(): Raw {
  return rawOf({
    edit: (x) => {
      rowOf(x, EARLIER).building_permits = '202006010001';
      x['datasf-permits-newcon'].push(
        permitRow({
          number: '202006010001',
          lot: '008',
          status: 'issued',
          filed: '2020-06-01',
          issued: '2020-08-01',
          units: 13,
          site: true
        })
      );
      rowOf(x, LATER).project_decision = 'Approved';
      rowOf(x, LATER).project_decision_date = ts('2022-01-01');
    }
  });
}

describe('re-file links in deriveProjects', () => {
  it('a refile pair gives one history under the later id', () => {
    const raw = rawOf();
    const plain = run(raw);
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(ours(r)).toEqual([L]);
    const h = historyOf(r, L)!;
    expect(h.entered.filed).toBe(day('2019-03-01'));
    expect(h.unitsAt.filed).toBe(13);
    expect(h.end).toEqual(historyOf(plain, L)!.end);
    expect(h.quality).toContain('pr.history.refiled');
    // Each filing's own sources in chain order, the earlier's first (its pipeline row sorts before
    // its Planning record within it, as `sourcesOf` sorts by dataset).
    expect(h.sources).toEqual([...historyOf(plain, E)!.sources, ...historyOf(plain, L)!.sources]);
    expect(h.sources.slice(0, 2)).toEqual([
      { dataset: '6jgi-cpb4', id: EARLIER, key: 'case_no' },
      { dataset: 'qvu5-m3a2', id: EARLIER }
    ]);
    expect(r.counts['refiles.tied']).toBe(1);
  });

  it("the earlier's exit is in no history", () => {
    const raw = rawOf({
      edit: (x) => {
        rowOf(x, EARLIER).record_status = 'Withdrawn';
        rowOf(x, EARLIER).close_date = ts('2020-06-01');
      }
    });
    // Precondition: without the review, the earlier's history exits.
    expect(historyOf(run(raw), E)?.end.kind).toBe('exit');
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(r.histories.filter((h) => h.id === E)).toEqual([]);
    expect(historyOf(r, L)!.end.kind).not.toBe('exit');
    expect(historyOf(r, L)!.entered.filed).toBe(day('2019-03-01'));
  });

  it('a chain of three gives one history from the first filing to the last', () => {
    const raw = rawOf({ third: true });
    const r = run(raw, [
      review(raw, EARLIER, LATER, 'refile'),
      review(raw, LATER, THIRD, 'refile')
    ]);
    expect(ours(r)).toEqual([T]);
    const h = historyOf(r, T)!;
    expect(h.entered.filed).toBe(day('2019-03-01'));
    expect(h.unitsAt.filed).toBe(13);
    const planning = h.sources.filter((x) => x.dataset === 'qvu5-m3a2').map((x) => x.id);
    expect(planning).toEqual([EARLIER, LATER, THIRD]);
    expect(r.counts['refiles.tied']).toBe(2);
    expect(r.counts['refiles.unreviewed']).toBe(0);
  });

  it('a not-a-project review fails the schema: no label removes a record', () => {
    const raw = rawOf();
    const bad = { ...review(raw, EARLIER, LATER, 'refile'), label: 'not-a-project' as RefileLabel };
    expect(() => run(raw, [bad])).toThrow(RefilesFormatError);
    expect(() => run(raw, [bad])).toThrow('review 0');
    // Nor does the build count anything for the label.
    const r = run(raw);
    expect(r.counts['refiles.notProjects']).toBeUndefined();
    expect(r.counts['projects.status.notAProject']).toBeUndefined();
    expect(r.counts['quality.pr.projects.not-a-project.of']).toBeUndefined();
  });

  it('an unreviewed candidate changes nothing and is counted and listed', () => {
    const raw = rawOf();
    const r = run(raw, []);
    const none = run(raw);
    expect(r.histories).toEqual(none.histories);
    expect(r.file).toEqual(none.file);
    expect(ours(r)).toEqual([E, L]);
    expect(projectOf(r, E)).toBeDefined();
    expect(projectOf(r, L)).toBeDefined();
    expect(r.counts['refiles.candidates']).toBe(1);
    expect(r.counts['refiles.unreviewed']).toBe(1);
    const listed = r.warnings.map(parseUnreviewedLine).filter((c) => c !== null);
    const prjs = prjsOf(raw);
    expect(listed).toEqual([
      {
        earlier: {
          project: E,
          record: EARLIER,
          address: '100 TEST AVE',
          openDay: '2019-03-01',
          status: 'Open',
          units: 13,
          description: 'Thirteen homes'
        },
        later: {
          project: L,
          record: LATER,
          address: '102 TEST AVE',
          openDay: '2021-05-01',
          status: 'Open',
          units: 20,
          description: 'Twenty "new" homes\nrevised'
        },
        inputHash: refileHash(prjs.get(EARLIER) as Prj, prjs.get(LATER) as Prj)
      }
    ]);
  });

  it('counts the labels', () => {
    const raw = rawOf({ third: true });
    const low = review(raw, LATER, THIRD, 'refile', 'low');
    const r = run(raw, [review(raw, EARLIER, LATER, 'unrelated'), low]);
    expect(r.counts['refiles.candidates']).toBe(3);
    expect(r.counts['refiles.unrelated']).toBe(1);
    expect(r.counts['refiles.lowConfidence']).toBe(1);
    expect(r.counts['refiles.tied']).toBe(1);
    expect(r.counts['refiles.unreviewed']).toBe(1);
    const line = lowConfidenceLine(low, '102 TEST AVE', '104 TEST AVE');
    expect(r.warnings).toContain(line);
    for (const part of [L, T, '102 TEST AVE', '104 TEST AVE']) expect(line).toContain(part);
    // The unrelated pair keeps both projects; the low-confidence refile still applies.
    expect(ours(r)).toEqual([E, T]);
  });

  it('a bad reviews file stops the derivation', () => {
    const raw = rawOf();
    const valid = review(raw, EARLIER, LATER, 'refile');
    const go = () => run(raw, [valid, { ...valid, inputHash: 'x' }]);
    expect(go).toThrow(RefilesFormatError);
    expect(go).toThrow('pipeline/enrichment/refiles.json');
    expect(go).toThrow('review 1');
    expect(go).toThrow('inputHash');
  });

  it("the split is at the later's first recorded day, not its first stage day", () => {
    const raw = rawOf({
      edit: (x) => {
        rowOf(x, EARLIER).project_decision = 'Approved';
        rowOf(x, EARLIER).project_decision_date = ts('2020-06-01');
        // A child record of no filing type: a recorded day of the later, before any of its stages.
        x['datasf-planning-records'].push({
          record_id: '2020-000102SHD',
          record_type: 'SHD',
          record_status: 'Closed',
          block: '3512',
          lot: '008',
          parent_id: LATER,
          open_date: ts('2020-01-01')
        });
      }
    });
    const plain = run(raw);
    // Preconditions: the earlier was entitled after the later's first record, before its first stage.
    expect(historyOf(plain, E)!.entered.entitled).toBe(day('2020-06-01'));
    expect(historyOf(plain, L)!.entered.filed).toBe(day('2021-05-01'));
    expect(historyOf(plain, L)!.entered.entitled).toBeUndefined();
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(r.counts['refiles.tied']).toBe(1);
    const h = historyOf(r, L)!;
    expect(h.entered.filed).toBe(day('2019-03-01'));
    expect(h.entered.entitled).toBeUndefined();
  });

  it('merged stages stay in order', () => {
    const raw = mergedRaw();
    // Precondition: the earlier entered permitFiled before the later's first day.
    expect(historyOf(run(raw), E)?.entered.permitFiled).toBe(day('2020-06-01'));
    expect(run(raw).counts['refiles.candidates']).toBe(1);
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    const h = historyOf(r, L)!;
    const days = STAGE_ORDER.flatMap((s) => (h.entered[s] === undefined ? [] : [h.entered[s]]));
    expect(days).toEqual([...days].sort((a, b) => a - b));
    expect(h.entered.filed).toBe(day('2019-03-01'));
    expect(h.entered.entitled).toBe(day('2022-01-01'));
    expect(h.entered.permitFiled).toBe(day('2022-01-01'));
    expect(h.entered.permitIssued).toBe(day('2022-01-01'));
    expect(checkV23(r.checks, true).ok).toBe(true);
    expect(h.quality).toContain('pr.stages.forward-clamp');
  });

  it("the merge's clamp stays on the history, not the later's T3 project", () => {
    const raw = mergedRaw();
    const plain = run(raw);
    // Precondition: the later's own stages are not clamped, and it is in flight.
    expect(historyOf(plain, L)!.quality).not.toContain('pr.stages.forward-clamp');
    expect(projectOf(plain, L)).toBeDefined();
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(historyOf(r, L)!.quality).toContain('pr.stages.forward-clamp');
    expect(projectOf(r, L)!.quality).not.toContain('pr.stages.forward-clamp');
    expect(projectOf(r, L)!.history).toEqual(projectOf(plain, L)!.history);
  });

  it('a refile review of a later that writes no history applies to nothing', () => {
    const raw = rawOf({
      edit: (x) => {
        // Twenty homes proposed, but not new construction: the later is outside the population.
        rowOf(x, LATER).new_construction = '';
        const pipeline = x['datasf-dev-pipeline'];
        pipeline.splice(
          pipeline.findIndex((p) => p.case_no === LATER),
          1
        );
      }
    });
    const plain = run(raw);
    // Precondition: the later writes no history, so the pair is no candidate (refile-links-10).
    expect(historyOf(plain, L)).toBeUndefined();
    expect(plain.counts['refiles.candidates']).toBe(0);
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    // The earlier stands, nothing is tied, and no line names the pair.
    expect(historyOf(r, E)).toEqual(historyOf(plain, E));
    expect(r.counts['refiles.tied']).toBe(0);
    expect(r.warnings.filter((w) => w.includes(E) && w.includes(L))).toEqual([]);
    expect(serializeProjects(r.file)).toBe(serializeProjects(plain.file));
    expect(r.histories).toEqual(plain.histories);
  });

  it('tallies', () => {
    const raw = rawOf();
    const tied = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(tied.counts['quality.pr.history.refiled.fired']).toBe(1);
    expect(tied.counts['quality.pr.history.refiled.of']).toBe(tied.counts['histories.total']);
  });
});

const refiled = (units: number, until: string, id: string) => ({
  units,
  stories: null,
  until: day(until),
  change: 'refiled',
  source: { dataset: 'qvu5-m3a2', id }
});

/** Approves Planning record `id` the day before its permit `number`: filed `filed`, `units` homes. */
function withPermit(x: Raw, id: string, number: string, filed: string, units: number): void {
  rowOf(x, id).project_decision = 'Approved';
  rowOf(x, id).project_decision_date = ts(isoOf(day(filed) - 1));
  rowOf(x, id).building_permits = number;
  x['datasf-permits-newcon'].push(
    permitRow({ number, lot: '008', status: 'filed', filed, units, site: true })
  );
}

/** Both rows at one address with `earlier` then `later` homes (within 25% when close). */
function sameAddressRaw(earlier: number, later: number): Raw {
  return rawOf({
    edit: (x) => {
      rowOf(x, EARLIER).number_of_units_prop = String(earlier);
      rowOf(x, LATER).number_of_units_prop = String(later);
      rowOf(x, LATER).project_address = '100 TEST AVE';
      for (const p of x['datasf-dev-pipeline']) {
        if (p.case_no === EARLIER) p.new_pipeline_units = String(earlier);
        if (p.case_no === LATER) p.new_pipeline_units = String(later);
      }
    }
  });
}

describe('a pair where either project writes no history is no candidate', () => {
  const pairLines = (r: DeriveResult) =>
    r.warnings.filter((w) => {
      const c = parseUnreviewedLine(w);
      return c !== null && OURS.includes(c.earlier.project) && OURS.includes(c.later.project);
    });
  /** The lot-008 assessor count: `from` homes on and after roll year `year`, else none. */
  const runWithExisting = (raw: Raw, existing: number, year: number) =>
    deriveProjects(
      {
        ...baseInput(raw),
        assessorUnits: (id, rollYear) =>
          id === '3512008' && rollYear >= year ? existing : id === '3512002' ? 1 : null
      },
      { counts: {} }
    );

  it('control: the pair is a candidate and both write a history', () => {
    const r = run(rawOf());
    expect(r.counts['refiles.candidates']).toBe(1);
    expect(pairLines(r)).toHaveLength(1);
    expect(historyOf(r, E)).toBeDefined();
    expect(historyOf(r, L)).toBeDefined();
  });

  for (const [side, id, key] of [
    ['earlier', EARLIER, E],
    ['later', LATER, L]
  ] as const) {
    it(`the ${side} is an alteration, not new construction`, () => {
      const r = run(rawOf({ edit: (x) => void (rowOf(x, id).new_construction = '') }));
      // Precondition: that project still proposes homes but writes no history.
      expect(historyOf(r, key)).toBeUndefined();
      expect(r.counts['refiles.candidates']).toBe(0);
      expect(pairLines(r)).toEqual([]);
    });
  }

  it('the earlier is new construction adding no home at filing', () => {
    // 13 homes on the lot from 2019: the earlier's 13 add none, the later's 20 add 7.
    const r = runWithExisting(rawOf(), 13, 2019);
    expect(historyOf(r, E)).toBeUndefined();
    expect(historyOf(r, L)).toBeDefined();
    expect(r.counts['refiles.candidates']).toBe(0);
    expect(pairLines(r)).toEqual([]);
  });

  it('the later is new construction adding no home at filing', () => {
    // 20 homes on the lot from 2021 only: the earlier (2019) adds 13, the later's 20 add none.
    const r = runWithExisting(rawOf(), 20, 2021);
    expect(historyOf(r, E)).toBeDefined();
    expect(historyOf(r, L)).toBeUndefined();
    expect(r.counts['refiles.candidates']).toBe(0);
    expect(pairLines(r)).toEqual([]);
  });
});

describe('re-file links in flight', () => {
  it('a refile pair of 13 then 20 homes leaves one project in flight', () => {
    const raw = rawOf();
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(projectOf(r, L)).toBeDefined();
    expect(projectOf(r, E)).toBeUndefined();
    expect(projectOf(r, L)!.sizes).toEqual([refiled(13, '2021-05-01', EARLIER)]);
    expect(r.counts['projects.excludedSuperseded']).toBe(1);
    expect(r.counts['projects.excludedSupersededUnits']).toBe(13);
    expect(projectOf(r, L)!.history.filed).toBe(day('2021-05-01'));
    expect(r.warnings).toContain(`${E}: re-filed as ${L} (refiles.json); left flight`);
  });

  it('a chain of three gives two entries, oldest first', () => {
    const raw = rawOf({ third: true });
    const r = run(raw, [
      review(raw, EARLIER, LATER, 'refile'),
      review(raw, LATER, THIRD, 'refile')
    ]);
    const sizes = projectOf(r, T)!.sizes!;
    expect(sizes.map((s) => [s.units, s.until])).toEqual([
      [13, day('2021-05-01')],
      [20, day('2023-02-01')]
    ]);
    expect(sizes.every((s) => s.change === 'refiled')).toBe(true);
    expect(projectOf(r, E)).toBeUndefined();
    expect(projectOf(r, L)).toBeUndefined();
    expect(r.counts['projects.excludedSuperseded']).toBe(2);
  });

  it('an unreviewed pair within 25% is still superseded by the existing rule', () => {
    const r = run(sameAddressRaw(10, 12), []);
    expect(projectOf(r, E)).toBeUndefined();
    expect(projectOf(r, L)).toBeDefined();
    expect(r.counts['quality.pr.projects.superseded.fired']).toBe(1);
    expect('sizes' in projectOf(r, L)!).toBe(false);
  });

  it('a project filed at 24 homes with a permit filed at 30 has one resized entry of 24 homes', () => {
    const raw = rawOf({
      later: false,
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = '24';
        withPermit(x, EARLIER, '202403010009', '2024-03-01', 30);
      }
    });
    const p = projectOf(run(raw), E)!;
    expect(p.history.permitFiled).toBe(day('2024-03-01'));
    expect(p.sizes).toEqual([
      {
        units: 24,
        stories: null,
        until: day('2024-03-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: EARLIER }
      }
    ]);
  });

  it('one with equal counts has no sizes key', () => {
    const raw = rawOf({
      later: false,
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = '24';
        withPermit(x, EARLIER, '202403010009', '2024-03-01', 24);
      }
    });
    const p = projectOf(run(raw), E)!;
    expect(p.history.permitFiled).toBe(day('2024-03-01'));
    expect('sizes' in p).toBe(false);
  });

  it('a refile pair of 13 then 20 homes with a permit filed at 30 has a refiled entry of 13 and a resized entry of 20', () => {
    const raw = rawOf({
      edit: (x) => withPermit(x, LATER, '202203010011', '2022-03-01', 30)
    });
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(projectOf(r, L)!.sizes).toEqual([
      refiled(13, '2021-05-01', EARLIER),
      {
        units: 20,
        stories: null,
        until: day('2022-03-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: LATER }
      }
    ]);
  });

  it('a replaced filing with no units gives no entry', () => {
    const raw = rawOf({
      edit: (x) => {
        // The Planning record states no count; a permit's count keeps the earlier a candidate.
        delete rowOf(x, EARLIER).number_of_units_prop;
        rowOf(x, EARLIER).building_permits = '202004010041';
        x['datasf-permits-newcon'].push(
          permitRow({
            number: '202004010041',
            lot: '008',
            status: 'filed',
            filed: '2020-04-01',
            units: 13
          })
        );
      }
    });
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(r.counts['refiles.tied']).toBe(1);
    expect(historyOf(r, L)!.unitsAt.filed).toBe(20);
    expect(projectOf(r, L)).toBeDefined();
    expect('sizes' in projectOf(r, L)!).toBe(false);
  });

  it('order: the refile exit runs before the 25% rule', () => {
    const raw = sameAddressRaw(10, 12);
    // Precondition: without the review the 25% rule takes the earlier.
    expect(run(raw).counts['quality.pr.projects.superseded.fired']).toBe(1);
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(r.counts['refiles.tied']).toBe(1);
    expect(r.counts['projects.excludedSuperseded']).toBe(1);
    expect(r.counts['quality.pr.projects.superseded.fired']).toBe(0);
    expect(projectOf(r, E)).toBeUndefined();
    expect(projectOf(r, L)!.sizes).toEqual([refiled(10, '2021-05-01', EARLIER)]);
  });

  it("a refiled entry's until is the next filing's first recorded day", () => {
    const raw = rawOf({
      edit: (x) => {
        // A child record of no filing type: a recorded day of the later, before any of its stages.
        x['datasf-planning-records'].push({
          record_id: '2020-000102SHD',
          record_type: 'SHD',
          record_status: 'Closed',
          block: '3512',
          lot: '008',
          parent_id: LATER,
          open_date: ts('2020-01-01')
        });
      }
    });
    // Precondition: the later's first stage day is its own filing.
    expect(historyOf(run(raw), L)!.entered.filed).toBe(day('2021-05-01'));
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(r.counts['refiles.tied']).toBe(1);
    expect(projectOf(r, L)!.sizes).toEqual([refiled(13, '2020-01-01', EARLIER)]);
  });

  it('sizes survive serialization', () => {
    const raw = rawOf();
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    const back = JSON.parse(serializeProjects(r.file)) as typeof r.file;
    expect(back.projects.find((p) => p.id === L)!.sizes).toEqual([
      refiled(13, '2021-05-01', EARLIER)
    ]);
  });
});

const OLD_RECORD = '2018-000201PRJ';
const NEW_RECORD = '2020-000202PRJ';
const SHARED_PERMIT = '202005010010';
const P = `PRJ:${NEW_RECORD}`;

/**
 * One project of two Planning records naming permit 202005010010 (22 homes, filed 2020-05-01):
 * the permit goes to the later record, which becomes the primary. `current: null` blanks the
 * primary's count; `extra` adds Planning records naming the same permit.
 */
function severalRaw(
  o: {
    old?: number | null;
    current?: number | null;
    permit?: number;
    inFlight?: boolean;
    extra?: { id: string; open: string | null; units: number }[];
  } = {}
): Raw {
  const raw = baseRaw();
  const planning = raw['datasf-planning-projects'];
  if (o.old !== null) {
    const old = prjRow(OLD_RECORD, '2018-02-01', o.old ?? 18, '108 TEST AVE', 'Eighteen homes');
    old.building_permits = SHARED_PERMIT;
    planning.push(old);
  }
  for (const e of o.extra ?? []) {
    const row = prjRow(e.id, e.open ?? '2018-01-01', e.units, '108 TEST AVE', 'Homes');
    if (e.open === null) delete row.open_date;
    row.building_permits = SHARED_PERMIT;
    planning.push(row);
  }
  const current = prjRow(NEW_RECORD, '2020-04-01', o.current ?? 22, '108 TEST AVE', 'Homes');
  if (o.current === null) delete current.number_of_units_prop;
  current.building_permits = SHARED_PERMIT;
  planning.push(current);
  raw['datasf-permits-newcon'].push(
    permitRow({
      number: SHARED_PERMIT,
      lot: '008',
      status: 'filed',
      filed: '2020-05-01',
      units: o.permit ?? 22,
      site: true
    })
  );
  if (o.inFlight) raw['datasf-dev-pipeline'].push(pipelineRow(NEW_RECORD, o.permit ?? 22));
  return raw;
}

describe('several Planning records in one project', () => {
  it('units at first filing come from the earliest record with a count', () => {
    const r = run(severalRaw());
    const h = historyOf(r, P)!;
    expect(h.unitsAt.filed).toBe(18);
    expect(h.quality).toContain('pr.units.filed-earliest');
    expect(r.counts['quality.pr.units.filed-earliest.fired']).toBe(1);
  });

  it('a record stating 0 is passed over', () => {
    const r = run(severalRaw({ old: 0 }));
    const h = historyOf(r, P)!;
    expect(h.unitsAt.filed).toBe(22);
    expect(h.quality ?? []).not.toContain('pr.units.filed-earliest');
  });

  it("a carried count keeps today's handling", () => {
    const r = run(severalRaw({ current: 0 }));
    const h = historyOf(r, P)!;
    expect(h.quality).toContain('pr.units.filed-zero');
    expect(h.quality).not.toContain('pr.units.filed-earliest');
    expect(h.unitsAt.filed).toBe(22);
  });

  it('one record changes nothing', () => {
    const h = historyOf(run(severalRaw({ old: null })), P)!;
    expect(h).toMatchInlineSnapshot(`
      {
        "baseStoriesAtFiling": 4,
        "end": {
          "kind": "open",
          "lastObserved": 18383,
        },
        "entered": {
          "permitFiled": 18383,
        },
        "existingUnits": 0,
        "id": "PRJ:2020-000202PRJ",
        "parcelIds": [
          "3512008",
        ],
        "pathway": "permitOnly",
        "planningProposed": {
          "affordable": null,
          "units": 22,
        },
        "quality": [],
        "sources": [
          {
            "dataset": "i98e-djp9",
            "id": "202005010010",
            "key": "permit_number",
          },
          {
            "dataset": "qvu5-m3a2",
            "id": "2020-000202PRJ",
          },
        ],
        "storiesProposed": null,
        "unitsAt": {
          "filed": 22,
          "permitFiled": 22,
        },
      }
    `);
  });

  it('in flight it reads as a resize', () => {
    const p = projectOf(run(severalRaw({ inFlight: true })), P)!;
    expect(p.sizes).toEqual([
      {
        units: 18,
        stories: null,
        until: day('2020-05-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: OLD_RECORD }
      }
    ]);
  });
});

describe('several Planning records: the primary and the opening order', () => {
  it('a primary with no count takes the earliest record that states one', () => {
    const r = run(severalRaw({ current: null }));
    const h = historyOf(r, P)!;
    expect(h.unitsAt.filed).toBe(18);
    expect(h.quality).toContain('pr.units.filed-earliest');
    expect(r.counts['quality.pr.units.filed-earliest.fired']).toBe(1);
    // Its history counts in `of`: a Planning record in the project states a count above 0.
    expect(r.counts['quality.pr.units.filed-earliest.of']).toBeGreaterThanOrEqual(1);
  });

  it("an earliest count equal to the primary's is no change", () => {
    const r = run(severalRaw({ old: 22, permit: 30, inFlight: true }));
    const h = historyOf(r, P)!;
    expect(h.unitsAt.filed).toBe(22);
    expect(h.quality ?? []).not.toContain('pr.units.filed-earliest');
    expect(projectOf(r, P)!.sizes).toEqual([
      {
        units: 22,
        stories: null,
        until: day('2020-05-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: NEW_RECORD }
      }
    ]);
  });

  it('records opened the same day go to the lower record id', () => {
    const r = run(severalRaw({ extra: [{ id: '2018-000199PRJ', open: '2018-02-01', units: 15 }] }));
    expect(historyOf(r, P)!.unitsAt.filed).toBe(15);
  });

  it('a record with no opening day comes last', () => {
    const r = run(severalRaw({ extra: [{ id: '2017-000198PRJ', open: null, units: 12 }] }));
    expect(historyOf(r, P)!.unitsAt.filed).toBe(18);
  });
});

describe('several Planning records in a tied history', () => {
  /** The later of a refile pair also holds a satellite opened 2020-06-01 stating 17 homes. */
  function tiedSeveralRaw(): Raw {
    return rawOf({
      edit: (x) => {
        withPermit(x, LATER, '202203010011', '2022-03-01', 30);
        const satellite = prjRow('2020-000105PRJ', '2020-06-01', 17, '102 TEST AVE', 'Homes');
        satellite.building_permits = '202203010011';
        x['datasf-planning-projects'].push(satellite);
      }
    });
  }

  it("the later's own count is from its earliest record", () => {
    const h = historyOf(run(tiedSeveralRaw()), L)!;
    expect(h.unitsAt.filed).toBe(17);
    expect(h.quality).toContain('pr.units.filed-earliest');
  });

  it("a tied history takes the first filing's rules in place of the later's", () => {
    const raw = tiedSeveralRaw();
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    const h = historyOf(r, L)!;
    expect(h.unitsAt.filed).toBe(13);
    expect(h.quality).not.toContain('pr.units.filed-earliest');
    // The later was first recorded on its satellite's opening day, before its own filing.
    expect(projectOf(r, L)!.sizes).toEqual([
      refiled(13, '2020-06-01', EARLIER),
      {
        units: 17,
        stories: null,
        until: day('2022-03-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: '2020-000105PRJ' }
      }
    ]);
  });
});

describe('resized entries: exclusions, count and report line', () => {
  it('the 24 to 30 case is counted and listed with both counts', () => {
    const raw = rawOf({
      later: false,
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = '24';
        withPermit(x, EARLIER, '202403010009', '2024-03-01', 30);
      }
    });
    const r = run(raw);
    expect(r.counts['sizes.resized']).toBe(1);
    const lines = r.warnings.filter((w) => w.startsWith('sizes: '));
    expect(lines).toEqual([`sizes: ${E} resized: 24 homes at filing, 30 at permit filing`]);
  });

  it('a project with no resized entry is not counted', () => {
    const raw = rawOf();
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(projectOf(r, L)!.sizes).toEqual([refiled(13, '2021-05-01', EARLIER)]);
    expect(r.counts['sizes.resized']).toBe(0);
  });

  it('a split part whose Planning count differs from its permit has no resized entry', () => {
    const raw = baseRaw();
    const split = prjRow('2020-000301PRJ', '2020-03-01', 40, '110 TEST AVE', 'Two buildings');
    split.building_permits = '202005010011,202005010012';
    split.project_decision = 'Approved';
    split.project_decision_date = ts('2020-04-30');
    raw['datasf-planning-projects'].push(split);
    for (const [number, lot, units] of [
      ['202005010011', '008', 22],
      ['202005010012', '009', 18]
    ] as const) {
      raw['datasf-permits-newcon'].push(
        permitRow({ number, lot, status: 'filed', filed: '2020-05-01', units, site: true })
      );
      raw['datasf-dev-pipeline'].push({
        ...pipelineRow('2020-000301PRJ', units),
        blklot: `3512${lot}`,
        bpa_no: number
      });
    }
    const r = run(raw);
    const id = 'PRJ:2020-000301PRJ:BP:202005010011';
    expect(historyOf(r, id)!.quality).toContain('pr.units.split-filed');
    const p = projectOf(r, id)!;
    expect(p.history.permitFiled).toBe(day('2020-05-01'));
    expect('sizes' in p).toBe(false);
  });

  it('a multi-phase project has no sizes', () => {
    const p = projectOf(run(baseRaw()), 'CASE:2010.0002PRX')!;
    expect(p.multiPhase).toBe(true);
    expect('sizes' in p).toBe(false);
  });

  it('a tied history carrying pr.units.filed-zero keeps its refiled entry and has no resized one', () => {
    const raw = rawOf({
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = '0';
        rowOf(x, EARLIER).building_permits = '202006010001';
        x['datasf-permits-newcon'].push(
          permitRow({
            number: '202006010001',
            lot: '008',
            status: 'filed',
            filed: '2020-06-01',
            units: 13,
            site: true
          })
        );
        withPermit(x, LATER, '202203010011', '2022-03-01', 30);
      }
    });
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(r.counts['refiles.tied']).toBe(1);
    expect(historyOf(r, L)!.quality).toContain('pr.units.filed-zero');
    expect(projectOf(r, L)!.sizes).toEqual([refiled(13, '2021-05-01', EARLIER)]);
    expect(r.counts['sizes.resized']).toBe(0);
  });
});

describe('pr.units.site-part: a new-construction permit at another address', () => {
  const SITE = 'quality.pr.units.site-part';
  /**
   * One project filed at 1,100 homes at `address` on lot 008 (`recordLot`; null for none), a
   * 241-home permit at `street` on `permitLot`.
   */
  const siteRaw = (
    street: [string, string, string] | null,
    address = '700 TEST AVE 94110',
    lots: { permitLot?: string; recordLot?: string | null } = {}
  ) =>
    rawOf({
      later: false,
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = '1100';
        rowOf(x, EARLIER).project_address = address;
        if (lots.recordLot === null) delete rowOf(x, EARLIER).lot;
        else if (lots.recordLot !== undefined) rowOf(x, EARLIER).lot = lots.recordLot;
        if (street === null) return;
        withPermit(x, EARLIER, '202403010019', '2024-03-01', 241);
        const permit = x['datasf-permits-newcon'].at(-1)!;
        [permit.street_number, permit.street_name, permit.street_suffix] = street;
        if (lots.permitLot !== undefined) permit.lot = lots.permitLot;
      }
    });

  it('another address on another block-lot: no resized entry, the rule, tallied', () => {
    const r = run(siteRaw(['720', 'TEST', 'AVE'], undefined, { permitLot: '009' }));
    const p = projectOf(r, E)!;
    // Precondition: in flight with a permit whose count differs from the Planning count.
    expect(p.history.permitFiled).toBe(day('2024-03-01'));
    expect('sizes' in p).toBe(false);
    expect(historyOf(r, E)!.quality).toContain('pr.units.site-part');
    expect(r.counts['sizes.resized']).toBe(0);
    expect(r.counts[`${SITE}.fired`]).toBe(1);
  });

  it('a permit at the Planning record address keeps its resized entry', () => {
    const r = run(siteRaw(['700', 'Test', 'Ave']));
    expect(projectOf(r, E)!.sizes).toEqual([
      {
        units: 1100,
        stories: null,
        until: day('2024-03-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: EARLIER }
      }
    ]);
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(r.counts[`${SITE}.fired`]).toBe(0);
  });

  /** The site key finds the permit at the record's address: no rule, the resized entry kept. */
  function sameSite(street: [string, string, string], address: string) {
    // On another block-lot, so only the site key keeps the permit on the record's site.
    const r = run(siteRaw(street, address, { permitLot: '009' }));
    expect(historyOf(r, E)!.quality ?? [], `${street.join(' ')} / ${address}`).not.toContain(
      'pr.units.site-part'
    );
    expect(projectOf(r, E)!.sizes?.map((x) => x.change)).toEqual(['resized']);
    expect(r.counts[`${SITE}.fired`]).toBe(0);
  }

  it('unit text after the street type is dropped', () => {
    sameSite(['1220', 'FOLSOM', 'ST 0001'], '1220 FOLSOM ST');
    sameSite(['1220', 'FOLSOM', 'ST'], '1220 FOLSOM ST 0001');
  });

  it('a recorded number range matches any number inside it', () => {
    sameSite(['2146 - 2148', '03RD', 'ST'], '2147 03RD ST');
    sameSite(['2147', '03RD', 'ST'], '2146 - 2148 03RD ST');
  });

  it('street-type spellings map to one', () => {
    sameSite(['700', 'TEST', 'AV'], '700 TEST AVE');
    sameSite(['700', 'TEST', 'BL'], '700 TEST BLVD, SAN FRANCISCO, CA 94110');
    sameSite(['700', 'TEST', 'STREET'], '700 TEST ST');
  });

  it('a Planning street number of 0 is no address and never differs', () => {
    const r = run(siteRaw(['720', 'TEST', 'AVE'], '0 TEST AVE', { permitLot: '009' }));
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(projectOf(r, E)!.sizes?.map((x) => x.change)).toEqual(['resized']);
  });

  it("another street number on the record's block-lot keeps its resized entry", () => {
    const r = run(siteRaw(['720', 'TEST', 'AVE']));
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(projectOf(r, E)!.sizes?.map((x) => x.change)).toEqual(['resized']);
    expect(r.counts[`${SITE}.fired`]).toBe(0);
  });

  it('another address beside a record with no block-lot keeps its resized entry', () => {
    const raw = siteRaw(['720', 'TEST', 'AVE'], undefined, { permitLot: '009', recordLot: null });
    // Precondition: the record has no block-lot.
    expect(prjsOf(raw).get(EARLIER)!.blklot).toBeNull();
    const r = run(raw);
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(projectOf(r, E)!.sizes?.map((x) => x.change)).toEqual(['resized']);
    expect(r.counts[`${SITE}.fired`]).toBe(0);
  });

  it('every listed street type maps its spellings, spelled-out names included', () => {
    for (const [permit, record] of [
      ['AV', 'AVENUE'],
      ['AVE', 'AV'],
      ['BL', 'BOULEVARD'],
      ['BLVD', 'BL'],
      ['TR', 'TERRACE'],
      ['TER', 'TR'],
      ['WY', 'WAY'],
      ['ST', 'STREET'],
      ['DR', 'DRIVE'],
      ['CT', 'COURT'],
      ['PL', 'PLACE'],
      ['LN', 'LANE'],
      ['RD', 'ROAD'],
      ['CIR', 'CIRCLE'],
      ['HWY', 'HIGHWAY'],
      ['PLZ', 'PLAZA'],
      ['ALY', 'ALLEY'],
      ['PKWY', 'PARKWAY']
    ] as const) {
      sameSite(['700', 'TEST', permit], `700 TEST ${record}`);
    }
  });

  it("DBI's two-letter forms match the Planning spellings", () => {
    for (const [permit, record] of [
      ['CR', 'CIR'],
      ['HY', 'HWY'],
      ['PZ', 'PLZ'],
      ['AL', 'ALY'],
      ['PK', 'PKWY']
    ] as const) {
      sameSite(['100', 'EXAMPLE', permit], `100 EXAMPLE ${record}`);
    }
    // The Planning record writes DBI's form too, with unit text after it.
    sameSite(['758', 'GREAT', 'HWY'], '758 GREAT HY 0001, SAN FRANCISCO, CA 94121');
  });

  it('a street whose name starts with a type spelling keeps that word in its key', () => {
    // Names from datasf-streets whose first word is a type spelling.
    sameSite(['100', 'AL SCOMA', 'WY'], '100 AL SCOMA WAY');
    sameSite(['100', 'PLAZA', 'ST'], '100 PLAZA ST');
    sameSite(['100', 'DR MAYA ANGELOU', 'LN'], '100 DR MAYA ANGELOU LN');
    sameSite(['100', 'PARK', 'ST'], '100 PARK ST');
    // AL is the name, not a type: Al Scoma Way is not Scoma Way.
    const r = run(siteRaw(['100', 'AL SCOMA', 'WY'], '100 SCOMA WAY', { permitLot: '009' }));
    expect(historyOf(r, E)!.quality).toContain('pr.units.site-part');
  });

  it("a permit with a row on the record's block-lot stands on the record's site", () => {
    const raw = siteRaw(['720', 'TEST', 'AVE']);
    // A second address row of the same permit, on another lot at another address.
    raw['datasf-permits-newcon'].push({
      ...permitRow({
        number: '202403010019',
        lot: '009',
        status: 'filed',
        filed: '2024-03-01',
        units: 241,
        site: true,
        primary: false,
        street: ['730', 'TEST', 'AVE']
      })
    });
    const r = run(raw);
    // Precondition: one permit, rows on lots 008 (the record's) and 009, both at other numbers.
    const rows = raw['datasf-permits-newcon'];
    expect(rows.filter((x) => x.permit_number === '202403010019').map((x) => x.lot)).toEqual([
      '008',
      '009'
    ]);
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(projectOf(r, E)!.sizes?.map((x) => x.change)).toEqual(['resized']);
  });

  it('a placeholder with no street number is no address and never differs', () => {
    sameSite(['', 'SITUS TO BE ASSIGNED', ''], '700 TEST AVE');
    sameSite(['700', 'TEST', 'AVE'], 'SITUS TO BE ASSIGNED');
  });

  it('street names are compared with their spaces removed', () => {
    sameSite(['700', 'BAYSHORE', 'BL'], '700 BAY SHORE BLVD');
    sameSite(['700', 'BAY SHORE', 'BL'], '700 BAYSHORE BLVD');
  });

  it('a key with no street type matches the same number and name with any type', () => {
    sameSite(['241', 'ARLETA', 'AV'], '241 ARLETA');
    sameSite(['241', 'ARLETA', ''], '241 ARLETA AVE');
  });

  it('two known, different types still differ', () => {
    const r = run(siteRaw(['700', 'TEST', 'ST'], '700 TEST AVE', { permitLot: '009' }));
    expect(historyOf(r, E)!.quality).toContain('pr.units.site-part');
  });

  it('a permit on another block at another address is tested as linked and fires', () => {
    const raw = siteRaw(['720', 'TEST', 'AVE']);
    const permit = raw['datasf-permits-newcon'].find((x) => x.permit_number === '202403010019')!;
    permit.block = '3600';
    permit.lot = '001';
    const r = run(raw);
    expect(historyOf(r, E)!.quality).toContain('pr.units.site-part');
  });

  it('a "TO BE ASSIGNED" placeholder is no address whatever its number', () => {
    // The record's address is the placeholder: no comparison, no rule.
    const r = run(
      siteRaw(['720', 'TEST', 'AVE'], '149 SITUS TO BE ASSIGNED ST', { permitLot: '009' })
    );
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(projectOf(r, E)!.sizes?.map((x) => x.change)).toEqual(['resized']);
    // The denominator counts it as a project with a new-construction permit of its own.
    expect(r.counts[`${SITE}.of`]).toBe(run(siteRaw(null)).counts[`${SITE}.of`] + 1);
    // A name that merely contains ASSIGNED is a street name.
    const named = run(siteRaw(['720', 'ASSIGNED', 'AV'], '700 ASSIGNED AVE', { permitLot: '009' }));
    expect(historyOf(named, E)!.quality).toContain('pr.units.site-part');
  });

  it('a permit with a placeholder row and a row at another address on another lot does not fire', () => {
    // A placeholder row beside a real row: a row with no address never differs, so the permit
    // does not differ on every row and stands on the record's site, wherever its real row is.
    const beside = (real: [string, string, string]) => {
      const raw = siteRaw(['355-375', 'SITUS TO BE ASSIGNED', ''], '700 TEST AVE', {
        permitLot: '009'
      });
      raw['datasf-permits-newcon'].push(
        permitRow({
          number: '202403010019',
          lot: '009',
          status: 'filed',
          filed: '2024-03-01',
          units: 241,
          site: true,
          primary: false,
          street: real
        })
      );
      return historyOf(run(raw), E)!.quality ?? [];
    };
    expect(beside(['720', 'TEST', 'AVE'])).not.toContain('pr.units.site-part');
    expect(beside(['700', 'TEST', 'AV'])).not.toContain('pr.units.site-part');
  });

  it('a permit with no block-lot on any row is not compared', () => {
    const lotless = run(siteRaw(['720', 'TEST', 'AVE'], undefined, { permitLot: '' }));
    expect(historyOf(lotless, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(projectOf(lotless, E)!.sizes?.map((x) => x.change)).toEqual(['resized']);
    // The first site test leaves it out, but the denominator counts it as a project with a
    // new-construction permit of its own, as the same permit on another lot is.
    const onOtherLot = run(siteRaw(['720', 'TEST', 'AVE'], undefined, { permitLot: '009' }));
    expect(lotless.counts[`${SITE}.of`]).toBe(onOtherLot.counts[`${SITE}.of`]);
    expect(lotless.counts[`${SITE}.of`]).toBe(run(siteRaw(null)).counts[`${SITE}.of`] + 1);
  });

  it('a project with no permit is unchanged', () => {
    const r = run(siteRaw(null));
    expect(projectOf(r, E)!.history.permitFiled).toBeUndefined();
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(r.counts[`${SITE}.fired`]).toBe(0);
  });
});

describe("pr.units.site-part: another project's new-construction permit on the project's parcel", () => {
  const SITE = 'quality.pr.units.site-part';
  /**
   * A campus (owner's ruling 18, as at 3700 California): the earlier project filed at `filed`
   * homes (273) at 700 TEST AVE on lot 008 with a `permit`-home permit (214) at that address on
   * that lot; the later project, filed at 20, holds an `other`-home (36) new-construction permit
   * on lot 008 filed on `otherFiled`.
   */
  const campusRaw = (
    otherFiled: string,
    o: { filed?: number; permit?: number; other?: number } = {}
  ) =>
    rawOf({
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = String(o.filed ?? 273);
        rowOf(x, EARLIER).project_address = '700 TEST AVE';
        withPermit(x, EARLIER, '202403010019', '2024-03-01', o.permit ?? 214);
        const own = x['datasf-permits-newcon'].at(-1)!;
        [own.street_number, own.street_name, own.street_suffix] = ['700', 'TEST', 'AVE'];
        withPermit(x, LATER, '202501020001', otherFiled, o.other ?? 36);
        const other = x['datasf-permits-newcon'].at(-1)!;
        [other.street_number, other.street_name, other.street_suffix] = ['102', 'TEST', 'AVE'];
      }
    });
  /** The resize fit's pairs for one history of a run. */
  const pairsOf = (r: DeriveResult, id: string) =>
    revisionPairs(normalise(r.histories, ASOF).norm, ASOF).pairs.filter((p) => p.id === id);

  it('filed after the first recorded day: no resized entry, the rule, no first pair', () => {
    const r = run(campusRaw('2025-01-02'));
    const p = projectOf(r, E)!;
    // Precondition: in flight with its own permit at its own address on its own lot, whose
    // count differs from the Planning count, so the first site test alone keeps the entry.
    expect(p.history.permitFiled).toBe(day('2024-03-01'));
    expect(historyOf(r, E)!.unitsAt.permitFiled).toBe(214);
    expect(historyOf(r, E)!.unitsAt.filed).toBe(273);
    expect('sizes' in p).toBe(false);
    expect(historyOf(r, E)!.quality).toContain('pr.units.site-part');
    expect(pairsOf(r, E)).toEqual([]);
    expect(r.counts[`${SITE}.fired`]).toBeGreaterThanOrEqual(1);
  });

  it('filed before the first recorded day: the resized entry is kept', () => {
    const r = run(campusRaw('2018-06-01'));
    expect(projectOf(r, E)!.sizes).toEqual([
      {
        units: 273,
        stories: null,
        until: day('2024-03-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: EARLIER }
      }
    ]);
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(pairsOf(r, E)).toHaveLength(1);
  });

  it('a permit held by a project tied by refile is not another project', () => {
    // The later, filed at 20, permitted at 15: fewer homes, so only the tie keeps its entry.
    const raw = campusRaw('2025-01-02', { other: 15 });
    const untied = run(raw);
    // Precondition: untied, the earlier's permit on lot 008, filed after the later's first
    // recorded day, takes the later's resized entry away.
    expect(historyOf(untied, L)!.quality).toContain('pr.units.site-part');
    expect('sizes' in projectOf(untied, L)!).toBe(false);
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(r.counts['refiles.tied']).toBe(1);
    expect(historyOf(r, L)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(projectOf(r, L)!.sizes?.map((x) => x.change)).toEqual(['refiled', 'resized']);
  });

  it('the tally counts the histories of projects with a new-construction permit of their own', () => {
    const none = run(rawOf());
    const campus = run(campusRaw('2025-01-02'));
    // Both projects hold a permit of their own in the campus, neither in the bare pair; only the
    // earlier (273 to 214) has fewer homes at permit filing, the later grew (20 to 36).
    expect(campus.counts[`${SITE}.of`]).toBe(none.counts[`${SITE}.of`] + 2);
    expect(campus.counts[`${SITE}.fired`]).toBe(none.counts[`${SITE}.fired`] + 1);
  });
});

describe("The second site test's direction (ruling refile-links-15)", () => {
  const SITE = 'quality.pr.units.site-part';
  /** The earlier project filed at `filed` with a `permit`-home permit at its own address on lot
   * 008; the later holds a 36-home new-construction permit on lot 008 filed after both. */
  const beside = (filed: number, permit: number) =>
    rawOf({
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = String(filed);
        rowOf(x, EARLIER).project_address = '700 TEST AVE';
        withPermit(x, EARLIER, '202403010019', '2024-03-01', permit);
        const own = x['datasf-permits-newcon'].at(-1)!;
        [own.street_number, own.street_name, own.street_suffix] = ['700', 'TEST', 'AVE'];
        withPermit(x, LATER, '202501020001', '2025-01-02', 36);
        const other = x['datasf-permits-newcon'].at(-1)!;
        [other.street_number, other.street_name, other.street_suffix] = ['102', 'TEST', 'AVE'];
      }
    });
  const pairsOf = (r: DeriveResult, id: string) =>
    revisionPairs(normalise(r.histories, ASOF).norm, ASOF).pairs.filter((p) => p.id === id);

  it('filed at 222 with a permit at 303 beside a later permit keeps its resized entry', () => {
    const r = run(beside(222, 303));
    expect(historyOf(r, E)!.unitsAt.permitFiled).toBe(303);
    expect(projectOf(r, E)!.sizes).toEqual([
      {
        units: 222,
        stories: null,
        until: day('2024-03-01'),
        change: 'resized',
        source: { dataset: 'qvu5-m3a2', id: EARLIER }
      }
    ]);
    expect(historyOf(r, E)!.quality ?? []).not.toContain('pr.units.site-part');
    expect(pairsOf(r, E)).toHaveLength(1);
  });

  it('filed at 273 with a permit at 215 beside such a permit has no entry and the rule', () => {
    const r = run(beside(273, 215));
    expect(historyOf(r, E)!.unitsAt.permitFiled).toBe(215);
    expect('sizes' in projectOf(r, E)!).toBe(false);
    expect(historyOf(r, E)!.quality).toContain('pr.units.site-part');
    expect(pairsOf(r, E)).toEqual([]);
  });

  it('a project whose only permit has no block-lot is in the denominator', () => {
    const lotless = run(
      rawOf({
        later: false,
        edit: (x) => {
          rowOf(x, EARLIER).number_of_units_prop = '222';
          withPermit(x, EARLIER, '202403010019', '2024-03-01', 303);
          x['datasf-permits-newcon'].at(-1)!.lot = '';
        }
      })
    );
    const bare = run(rawOf({ later: false }));
    // Precondition: the permit has no block-lot, so the first site test gives no comparison.
    expect(historyOf(lotless, E)!.unitsAt.permitFiled).toBe(303);
    expect(lotless.counts[`${SITE}.of`]).toBe(bare.counts[`${SITE}.of`] + 1);
  });
});

describe('Additions (ruling refile-links-16)', () => {
  const FOURTH = '2024-000104PRJ';
  const F = `PRJ:${FOURTH}`;
  /** The earlier at `earlier` homes and the later at `later`, each in flight by its pipeline row. */
  const pairRaw = (earlier: number, later: number, edit?: (x: Raw) => void) =>
    rawOf({
      edit: (x) => {
        rowOf(x, EARLIER).number_of_units_prop = String(earlier);
        rowOf(x, LATER).number_of_units_prop = String(later);
        for (const p of x['datasf-dev-pipeline']) {
          if (p.case_no === EARLIER) p.new_pipeline_units = String(earlier);
          if (p.case_no === LATER) p.new_pipeline_units = String(later);
        }
        edit?.(x);
      }
    });
  const addition = (raw: Raw, later = LATER) => review(raw, EARLIER, later, 'addition');
  const pairsOf = (r: DeriveResult, id: string) =>
    revisionPairs(normalise(r.histories, ASOF).norm, ASOF).pairs.filter((p) => p.id === id);

  it('a later of 8 homes added to an in-flight earlier of 7 is in flight with 7 existing homes', () => {
    const raw = pairRaw(7, 8);
    const plain = run(raw);
    // Precondition: both in flight, the later with no existing homes of its own.
    expect(projectOf(plain, E)!.units).toBe(7);
    expect(projectOf(plain, L)!.existingUnits).toBe(0);
    const r = run(raw, [addition(raw)]);
    expect(r.counts['refiles.additions']).toBe(1);
    expect(projectOf(r, L)!.units).toBe(8);
    expect(projectOf(r, L)!.existingUnits).toBe(7);
    expect(projectOf(r, L)!.quality).toContain('pr.units.addition');
    expect(projectOf(r, E)).toEqual(projectOf(plain, E));
  });

  it('with the earlier out of flight, the later is unchanged at 8 homes', () => {
    const raw = pairRaw(7, 8, (x) => {
      rowOf(x, EARLIER).record_status = 'Withdrawn';
      rowOf(x, EARLIER).close_date = ts('2020-06-01');
    });
    const plain = run(raw);
    // Precondition: the earlier has left flight, and the pair is still a candidate.
    expect(projectOf(plain, E)).toBeUndefined();
    expect(plain.counts['refiles.candidates']).toBe(1);
    const r = run(raw, [addition(raw)]);
    expect(r.counts['refiles.additions']).toBe(1);
    expect(projectOf(r, L)!.units).toBe(8);
    expect(projectOf(r, L)!.existingUnits).toBe(projectOf(plain, L)!.existingUnits);
  });

  it('a later of 1 home added to an in-flight earlier of 4 is unchanged', () => {
    const raw = pairRaw(4, 1);
    const plain = run(raw);
    const r = run(raw, [addition(raw)]);
    expect(r.counts['refiles.additions']).toBe(1);
    expect(projectOf(r, L)!.units).toBe(1);
    expect(projectOf(r, L)!.existingUnits).toBe(projectOf(plain, L)!.existingUnits);
  });

  it('three additions to one earlier project each keep their own count', () => {
    const raw = pairRaw(4, 1, (x) => {
      x['datasf-planning-projects'].push(
        prjRow(THIRD, '2023-02-01', 1, '104 TEST AVE', 'One added home'),
        prjRow(FOURTH, '2024-02-01', 1, '106 TEST AVE', 'One added home')
      );
      x['datasf-dev-pipeline'].push(pipelineRow(THIRD, 1), pipelineRow(FOURTH, 1));
    });
    const plain = run(raw);
    const r = run(raw, [addition(raw), addition(raw, THIRD), addition(raw, FOURTH)]);
    expect(r.counts['refiles.additions']).toBe(3);
    for (const id of [L, T, F]) {
      expect(projectOf(r, id)!.units, id).toBe(1);
      expect(projectOf(r, id)!.existingUnits, id).toBe(projectOf(plain, id)!.existingUnits);
      expect(historyOf(r, id)!.quality, id).toContain('pr.units.addition');
    }
  });

  it('an addition filed at 4 with a permit at 5 has no resized entry and no first pair', () => {
    const raw = pairRaw(13, 4, (x) => withPermit(x, LATER, '202203010011', '2022-03-01', 5));
    const plain = run(raw);
    // Precondition: without the review the later has a resized entry and a first pair.
    expect(projectOf(plain, L)!.sizes?.map((x) => x.change)).toEqual(['resized']);
    expect(pairsOf(plain, L)).toHaveLength(1);
    const r = run(raw, [addition(raw)]);
    expect('sizes' in projectOf(r, L)!).toBe(false);
    expect(historyOf(r, L)!.quality).toContain('pr.units.addition');
    expect(pairsOf(r, L)).toEqual([]);
  });

  it('both histories are as a run with no review writes them, but for the rule on the later', () => {
    const raw = pairRaw(7, 8);
    const plain = run(raw);
    const r = run(raw, [addition(raw)]);
    expect(historyOf(r, E)).toEqual(historyOf(plain, E));
    const { quality, ...rest } = historyOf(r, L)!;
    const { quality: before, ...plainRest } = historyOf(plain, L)!;
    expect(rest).toEqual(plainRest);
    expect(quality).toEqual([...(before ?? []), 'pr.units.addition'].sort());
  });

  it('the rule is tallied over the histories', () => {
    const raw = pairRaw(7, 8);
    const r = run(raw, [addition(raw)]);
    expect(r.counts['quality.pr.units.addition.fired']).toBe(1);
    expect(r.counts['quality.pr.units.addition.of']).toBe(r.counts['histories.total']);
  });

  it('an addition review whose later is in a refile review fails the schema', () => {
    const raw = rawOf({ third: true });
    const bad = [review(raw, EARLIER, LATER, 'refile'), review(raw, THIRD, LATER, 'addition')];
    expect(() => run(raw, bad)).toThrow(RefilesFormatError);
  });
});
