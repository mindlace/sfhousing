// Re-file links through deriveProjects (refile-links spec, Tying and Counts): a reviewed `refile`
// pair is one history under the later's id from the first filing; a `not-a-project` later record
// writes nothing; an unreviewed or `unrelated` pair changes nothing and is counted and listed.
import { describe, expect, it } from 'vitest';
import { STAGE_ORDER } from '../../../src/lib/timelapse/types';
import {
  RefilesFormatError,
  type RefileLabel,
  type RefileReview
} from '../../enrichment/refiles-schema';
import { deriveProjects, type DeriveResult } from '../../project-records/derive';
import { checkV23 } from '../../project-records/invariants';
import { parseAll } from '../../project-records/parse';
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

  it('a not-a-project record gives no history and no in-flight project', () => {
    const raw = rawOf();
    const r = run(raw, [review(raw, EARLIER, LATER, 'not-a-project')]);
    const alone = run(rawOf({ later: false }));
    expect(historyOf(r, L)).toBeUndefined();
    expect(projectOf(r, L)).toBeUndefined();
    expect(historyOf(r, E)).toEqual(historyOf(alone, E));
    expect(projectOf(r, E)).toEqual(projectOf(alone, E));
    expect(projectOf(r, E)).toBeDefined();
    expect(r.counts['refiles.notProjects']).toBe(1);
    expect(r.counts['projects.status.notAProject']).toBe(1);
    expect(r.counts['refiles.tied']).toBe(0);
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

  it('a refile whose later writes no history is not applied', () => {
    const raw = rawOf({
      edit: (x) => {
        rowOf(x, LATER).number_of_units_prop = '0';
        const pipeline = x['datasf-dev-pipeline'];
        pipeline.splice(
          pipeline.findIndex((p) => p.case_no === LATER),
          1
        );
      }
    });
    const plain = run(raw);
    // Precondition: the later is a candidate but writes no history of its own.
    expect(plain.counts['refiles.candidates']).toBe(1);
    expect(historyOf(plain, L)).toBeUndefined();
    const r = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(historyOf(r, E)).toEqual(historyOf(plain, E));
    expect(r.counts['refiles.tied']).toBe(0);
    const warned = r.warnings.filter((w) => w.includes(E) && w.includes(L));
    expect(warned).toHaveLength(1);
  });

  it('tallies', () => {
    const raw = rawOf();
    const tied = run(raw, [review(raw, EARLIER, LATER, 'refile')]);
    expect(tied.counts['quality.pr.history.refiled.fired']).toBe(1);
    expect(tied.counts['quality.pr.history.refiled.of']).toBe(tied.counts['histories.total']);
    const dropped = run(raw, [review(raw, EARLIER, LATER, 'not-a-project')]);
    expect(dropped.counts['quality.pr.projects.not-a-project.fired']).toBe(1);
    expect(dropped.counts['quality.pr.projects.not-a-project.of']).toBe(
      dropped.counts['refiles.candidates']
    );
  });
});
