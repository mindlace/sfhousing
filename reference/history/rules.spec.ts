import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import { HISTORY_RULE_PATHS, UNUSED_REASONS, matches, readHistoryRules } from './rules';

const repoRoot = resolve(import.meta.dirname, '../..');
const temps: string[] = [];

/** A repo root holding copies of the committed tables, each changed by `change` if it names one. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Edit = (json: any) => void;
function tempRepo(change: Partial<Record<keyof typeof HISTORY_RULE_PATHS, Edit>>) {
  const dir = mkdtempSync(join(tmpdir(), 'history-rules-'));
  temps.push(dir);
  mkdirSync(join(dir, 'reference/rules'), { recursive: true });
  for (const [name, path] of Object.entries(HISTORY_RULE_PATHS)) {
    cpSync(join(repoRoot, path), join(dir, path));
    const edit = change[name as keyof typeof HISTORY_RULE_PATHS];
    if (edit) {
      const json = JSON.parse(readFileSync(join(dir, path), 'utf8'));
      edit(json);
      writeFileSync(join(dir, path), JSON.stringify(json));
    }
  }
  return dir;
}
function problemOf(dir: string): string {
  try {
    readHistoryRules(dir);
  } catch (e) {
    expect(e).toBeInstanceOf(CannotRun);
    return (e as Error).message;
  }
  throw new Error('read did not fail');
}

afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('readHistoryRules', () => {
  it('reads the committed tables', () => {
    const r = readHistoryRules(repoRoot);
    expect(r.unused.reasons.map((x) => x.id)).toEqual([...UNUSED_REASONS]);
    const versions: Record<string, number> = {
      notHomes: 2,
      events: 3,
      unused: 2,
      areaWords: 2,
      space: 2
    };
    for (const [name, table] of Object.entries(r)) expect(table.version).toBe(versions[name] ?? 1);
  });

  it('reads a speaker marked as a fallback, only as true, never first and never on a row of one event per claim', () => {
    const authorised = (j: { rows: { kind: string; event: string }[] }) =>
      j.rows.findIndex((x) => x.kind === 'building' && x.event === 'authorised');
    const falseFlag = tempRepo({
      events: (j) => (j.rows[authorised(j)].speaks[5].fallback = false)
    });
    expect(problemOf(falseFlag)).toMatch(/rows\.\d+\.speaks\.5\.fallback/);
    const first = tempRepo({ events: (j) => (j.rows[authorised(j)].speaks[0].fallback = true) });
    expect(problemOf(first)).toContain('a fallback speaker needs a speaker before it');
    const each = tempRepo({
      events: (j) => {
        const i = j.rows.findIndex(
          (x: { kind: string; event: string }) => x.kind === 'building' && x.event === 'certificate'
        );
        j.rows[i].speaks.push({ ...j.rows[i].speaks[0], field: 'other', fallback: true });
      }
    });
    expect(problemOf(each)).toContain('a row of one event per claim or year has no fallback');
  });

  it('counts a speaker and the same speaker marked as a fallback as one match read twice', () => {
    const dir = tempRepo({
      events: (j) => {
        const i = j.rows.findIndex(
          (x: { kind: string; event: string }) => x.kind === 'building' && x.event === 'authorised'
        );
        j.rows[i].speaks.push({ ...j.rows[i].speaks[0], fallback: true });
      }
    });
    expect(problemOf(dir)).toContain('the same source, event, field and values as speaks.0');
  });

  it('names the file and field of a problem', () => {
    const dir = tempRepo({ events: (j) => (j.rows[0].pick = 'latest') });
    const message = problemOf(dir);
    expect(message).toContain('reference/rules/history-events.json');
    expect(message).toContain('rows.0.pick');
  });

  it('names a missing file', () => {
    const dir = tempRepo({});
    rmSync(join(dir, HISTORY_RULE_PATHS.figures));
    expect(problemOf(dir)).toContain('reference/rules/history-figures.json: cannot read');
  });

  it('refuses a field it does not know', () => {
    const dir = tempRepo({ contradictions: (j) => (j.rows[0].extra = 1) });
    expect(problemOf(dir)).toContain('reference/rules/history-contradictions.json');
  });

  it('refuses an unused list that is not the closed list', () => {
    const dir = tempRepo({ unused: (j) => j.reasons.pop() });
    const message = problemOf(dir);
    expect(message).toContain('reference/rules/history-unused.json');
    expect(message).toContain('reasons');
    const other = tempRepo({
      unused: (j) => (j.reasons = [...j.reasons.slice(1), j.reasons[0]])
    });
    expect(problemOf(other)).toContain('reasons');
  });

  it('refuses an event the kind and the history do not hold', () => {
    const dir = tempRepo({ figures: (j) => (j.rows[0].event = 'invented') });
    expect(problemOf(dir)).toContain('rows.0.event');
  });

  it('refuses a claim event the claim form does not hold', () => {
    const dir = tempRepo({ events: (j) => (j.rows[0].speaks[0].event = 'invented') });
    expect(problemOf(dir)).toContain('rows.0.speaks.0.event');
  });

  it('accepts groupBy year and refuses another value or each beside it', () => {
    const edit = (patch: object) =>
      tempRepo({
        events: (j) =>
          Object.assign(
            j.rows.find((r: { event: string }) => r.event === 'reported'),
            patch
          )
      });
    expect(() => readHistoryRules(edit({ groupBy: 'year' }))).not.toThrow();
    expect(problemOf(edit({ groupBy: 'month' }))).toContain('groupBy');
    expect(problemOf(edit({ groupBy: 'year', each: true }))).toContain('each or groupBy');
  });

  it('holds the reported rows to one event per year', () => {
    const reported = readHistoryRules(repoRoot).events.rows.filter((r) => r.event === 'reported');
    expect(reported.length).toBe(5);
    for (const r of reported) {
      expect(r.groupBy).toBe('year');
      expect(r.each).toBeUndefined();
    }
  });

  it('refuses a question of a number with no {number}, or with another placeholder', () => {
    const none = tempRepo({
      areaWords: (j) => (j.questions.side.instructions = 'Which floor is it?')
    });
    expect(problemOf(none)).toContain('questions.side.instructions: no {number}');
    const other = tempRepo({
      areaWords: (j) => (j.questions.use.instructions = 'Is {number} a {use}?')
    });
    expect(problemOf(other)).toContain('{number} is the only placeholder');
    const unquoted = tempRepo({ areaWords: (j) => (j.questions.repeated = 'Only {number}.') });
    expect(problemOf(unquoted)).toContain('questions.repeated: no {words}');
  });

  it('refuses a question of floor area with no uses, and a bar that is set by half', () => {
    const none = tempRepo({
      space: (j) => (j.questions.changes_use.instructions = 'Does the use change?')
    });
    expect(problemOf(none)).toContain('questions.changes_use.instructions: no {uses}');
    const use = tempRepo({ space: (j) => (j.uses.after = 'Is it an office?') });
    expect(problemOf(use)).toContain('uses.after: no {use}');
    const half = tempRepo({
      space: (j) => {
        j.bars.adds_floor_area = 0.6;
        j.unsureFrom.adds_floor_area = null;
      }
    });
    expect(problemOf(half)).toContain('unsureFrom.adds_floor_area: must be set with the bar');
    const above = tempRepo({
      space: (j) => {
        j.bars.adds_floor_area = 0.6;
        j.unsureFrom.adds_floor_area = 0.7;
      }
    });
    expect(problemOf(above)).toContain('unsureFrom.adds_floor_area');
  });

  it('refuses an ending the ended rows do not name', () => {
    const dir = tempRepo({ contradictions: (j) => (j.rows[0].endings[0] = 'widthdrawn') });
    const message = problemOf(dir);
    expect(message).toContain('reference/rules/history-contradictions.json');
    expect(message).toContain('rows.0.endings.0');
  });

  it('refuses two rows of one kind and event, or of one kind, event and figure', () => {
    const events = problemOf(tempRepo({ events: (j) => j.rows.push(j.rows[0]) }));
    expect(events).toContain('reference/rules/history-events.json');
    expect(events).toMatch(/rows\.46: a second row of .+ the same kind and event as rows\.0/);
    const figures = problemOf(tempRepo({ figures: (j) => j.rows.push(j.rows[2]) }));
    expect(figures).toContain('reference/rules/history-figures.json');
    expect(figures).toMatch(
      /rows\.89: a second row of .+ the same kind, event and figure as rows\.2/
    );
  });

  it('refuses a row that reads one claim match twice', () => {
    const message = problemOf(
      tempRepo({ figures: (j) => j.rows[0].speaks.push(j.rows[0].speaks[0]) })
    );
    expect(message).toMatch(
      /history-figures\.json: rows\.0\.speaks\.\d+: the same source, event, field and values as speaks\.0/
    );
  });

  it('refuses a key in both values and absent', () => {
    const dir = tempRepo({
      events: (j) => {
        const entry = j.noEvent.find((n: { absent?: string[] }) => n.absent);
        entry.values = { decision: ['x'] };
      }
    });
    expect(problemOf(dir)).toContain('noEvent.');
    expect(problemOf(dir)).toContain('values or absent');
  });

  it('holds the not-homes question: model, meanings of each homes figure, the template, the bar', () => {
    const r = readHistoryRules(repoRoot);
    expect(r.notHomes.bar).toBe(0.8);
    expect(r.notHomes.model).toBe('jev-1.14.0');
    expect(r.notHomes.homesFigures).toContain('proposedHomes');
    expect(Object.keys(r.notHomes.meanings).sort()).toEqual([...r.notHomes.homesFigures].sort());
    for (const p of ['{source}', '{figure}', '{meaning}', '{value}'])
      expect(r.notHomes.instructions).toContain(p);
    expect(r.notHomes.carries.homes).toContain('lowIncomeDr');
    expect(r.notHomes.carries.proposedHomes).toEqual(['affordableHomes']);
    expect(r.notHomes.carries.existingHomes).toBeUndefined();
  });

  it('refuses a carries entry that is not a homes figure or has an unknown key', () => {
    const bad = tempRepo({ notHomes: (j) => (j.carries.lowIncomeDr = ['homes']) });
    expect(problemOf(bad)).toContain('carries.lowIncomeDr');
    const extra = tempRepo({ notHomes: (j) => (j.headline = ['homes']) });
    expect(problemOf(extra)).toContain('headline');
  });

  it('refuses a not-homes table with no meaning for a homes figure, or no placeholder', () => {
    const noMeaning = tempRepo({ notHomes: (j) => delete j.meanings.demolished });
    expect(problemOf(noMeaning)).toContain('meanings.demolished');
    const noValue = tempRepo({
      notHomes: (j) => (j.instructions = j.instructions.replace('{value}', 'x'))
    });
    expect(problemOf(noValue)).toContain('{value}');
  });

  it(
    'refuses an imagery table whose stop needs fewer than two images ' +
      'or whose source order misses a source',
    () => {
      const path = HISTORY_RULE_PATHS.imagery;
      const r = readHistoryRules(repoRoot);
      expect(r.imagery.stop).toEqual({ minImages: 2, minMonths: 6 });
      expect(r.imagery.agreeDays).toBe(31);
      const oneImage = problemOf(tempRepo({ imagery: (j) => (j.stop.minImages = 1) }));
      expect(oneImage).toContain(path);
      expect(oneImage).toContain('stop.minImages');
      const missing = problemOf(
        tempRepo({ imagery: (j) => (j.sourceOrder = ['naip', 'google-earth', 'street-view']) })
      );
      expect(missing).toContain(path);
      expect(missing).toContain('sourceOrder');
      expect(missing).toContain('sentinel-2');
      const twice = problemOf(
        tempRepo({
          imagery: (j) => (j.sourceOrder = ['naip', 'naip', 'google-earth', 'street-view'])
        })
      );
      expect(twice).toContain('sourceOrder');
      const satellite = problemOf(tempRepo({ imagery: (j) => (j.seesWork['sentinel-2'] = true) }));
      expect(satellite).toContain('seesWork.sentinel-2');
      const permit = problemOf(
        tempRepo({ imagery: (j) => (j.againstPermit[0].permit = 'work-started') })
      );
      expect(permit).toContain('againstPermit.0.permit');
    }
  );
});

describe('matches', () => {
  const claim = {
    source: 'datasf-planning-projects',
    event: 'decided' as const,
    field: 'project_decision_date',
    values: { decision: 'Withdawn' }
  };
  it('matches a claim by source, event, field and value', () => {
    expect(
      matches(
        {
          source: 'datasf-planning-projects',
          event: 'decided',
          field: 'project_decision_date',
          values: { decision: ['Withdrawn', 'Withdawn'] }
        },
        claim
      )
    ).toBe(true);
  });
  it('honours absent: missing or empty matches, present does not', () => {
    const row = {
      source: 'datasf-planning-projects',
      event: 'decided' as const,
      field: 'project_decision_date',
      absent: ['decision']
    };
    expect(matches(row, { ...claim, values: {} })).toBe(true);
    expect(matches(row, { ...claim, values: { decision: '' } })).toBe(true);
    expect(matches(row, claim)).toBe(false);
  });
  it('does not match another source, event, field or value', () => {
    const row = {
      source: 'datasf-planning-projects',
      event: 'decided' as const,
      field: 'project_decision_date',
      values: { decision: ['Withdrawn'] }
    };
    expect(matches(row, claim)).toBe(false);
    expect(matches({ ...row, values: undefined }, claim)).toBe(true);
    expect(matches({ ...row, values: undefined, source: 'other' }, claim)).toBe(false);
    expect(matches({ ...row, values: undefined, event: 'closed' }, claim)).toBe(false);
    expect(matches({ ...row, values: undefined, field: 'other' }, claim)).toBe(false);
    expect(matches({ ...row, values: { missing: ['x'] } }, claim)).toBe(false);
  });
});

describe('the rows the spec decides', () => {
  const r = readHistoryRules(repoRoot);
  const row = (kind: string, event: string) =>
    r.events.rows.find((x) => x.kind === kind && x.event === event)!;
  it('puts the State permit day at authorised, not at permit issued', () => {
    expect(row('building', 'authorised').speaks.map((m) => [m.source, m.field])).toContainEqual([
      'hcd-apr-table-a2',
      'BP_ISSUE_DT1'
    ]);
    expect(row('alteration', 'authorised').speaks.map((m) => m.source)).toContain(
      'hcd-apr-table-a2'
    );
    expect(row('building', 'authorised').speaks[0].field).toBe('first_construction_document_date');
    expect(
      row('building', 'permit-issued').speaks.some((m) => m.source === 'hcd-apr-table-a2')
    ).toBe(false);
  });
  it("lets the City's issued day stand in at authorised, after the first construction document and before the State", () => {
    const desk = [
      'datasf-permits-newcon',
      'datasf-permits-named',
      'datasf-permits-unit-change',
      'datasf-permits-demolition',
      'datasf-permits-cited'
    ];
    for (const kind of ['building', 'alteration'])
      expect(row(kind, 'authorised').speaks).toEqual([
        ...desk.map((source) => ({
          source,
          event: 'first-construction-document',
          field: 'first_construction_document_date'
        })),
        ...desk.map((source) => ({
          source,
          event: 'issued',
          field: 'issued_date',
          fallback: true
        })),
        { source: 'hcd-apr-table-a2', event: 'issued', field: 'BP_ISSUE_DT1' }
      ]);
    expect(r.events.rows.some((x) => x.kind === 'demolition' && x.event === 'authorised')).toBe(
      false
    );
    expect(
      r.events.rows
        .filter((x) => x.event !== 'authorised' && x.event !== 'entitlement-approved')
        .every((x) => x.speaks.every((m) => !('fallback' in m)))
    ).toBe(true);
  });
  it("lets an approved Planning record's close day stand in at entitlement-approved, after every decision day", () => {
    const close = (source: string, status: string[]) => ({
      source,
      event: 'closed',
      field: 'close_date',
      values: { status },
      fallback: true
    });
    expect(row('planning-case', 'entitlement-approved').speaks).toEqual([
      {
        source: 'datasf-planning-projects',
        event: 'decided',
        field: 'project_decision_date',
        values: { decision: ['Approved'] }
      },
      {
        source: 'datasf-planning-review',
        event: 'milestone',
        field: 'end_event_date',
        values: { milestone: ['approval'] }
      },
      { source: 'datasf-dev-pipeline', event: 'entitled', field: 'approved_date_planning' },
      { source: 'hcd-apr-table-a2', event: 'entitled', field: 'ENT_APPROVE_DT1' },
      close('datasf-planning-projects', [
        'Approved',
        'Closed - Approval Ltr Issued',
        'Closed - Approved'
      ]),
      close('datasf-planning-records', [
        'Approved',
        'Closed - Approval Ltr Issued',
        'Closed - Approved',
        'Closed - DR not taken-Approved',
        'Closed - DR taken-Approved',
        'Closed - No DR action-Approved'
      ])
    ]);
    // No status of an ending stands in as an approval.
    const endings = r.events.rows
      .filter((x) => x.kind === 'planning-case' && x.event !== 'entitlement-approved')
      .flatMap((x) => x.speaks.flatMap((m) => m.values?.status ?? []));
    const approvals = row('planning-case', 'entitlement-approved').speaks.flatMap(
      (m) => m.values?.status ?? []
    );
    expect(approvals.filter((s) => endings.includes(s))).toEqual([]);
  });
  it('holds the certificate rows', () => {
    expect(row('building', 'first-certificate')).toMatchObject({ pick: 'earliest' });
    expect(
      row('building', 'first-certificate')
        .speaks.map((m) => m.source)
        .sort()
    ).toEqual(['datasf-housing-production', 'datasf-unit-completions', 'hcd-apr-table-a2']);
    expect(
      row('building', 'permit-completed').speaks.every((m) =>
        m.source.startsWith('datasf-permits-')
      )
    ).toBe(true);
    expect(row('building', 'final-certificate').speaks).toEqual([
      expect.objectContaining({
        source: 'datasf-unit-completions',
        values: { documentType: ['CFC', 'CFc'] }
      })
    ]);
    expect(row('building', 'certificate')).toMatchObject({ each: true });
  });
  it('holds the ended row and the work began row', () => {
    expect(row('building', 'ended').speaks[0].values!.status.sort()).toEqual([
      'cancelled',
      'denied',
      'disapproved',
      'expired',
      'revoked',
      'withdrawn'
    ]);
    expect(row('building', 'ended').how).toBe('status');
    expect(row('building', 'work-began')).toMatchObject({ pick: 'earliest', onSite: true });
    expect(r.inspections.coverageFrom).toBe('2014-10-02');
    expect(r.inspections.visitResults).toEqual(['PASSED', 'FAILED']);
  });
  it('holds the contradiction and the figures', () => {
    expect(r.contradictions.rows).toEqual([
      expect.objectContaining({
        id: 'permit-ending-delivered',
        wins: 'delivered',
        against: ['certificate', 'first-certificate', 'final-certificate', 'permit-completed']
      })
    ]);
    expect(
      r.figures.rows
        .find((x) => x.kind === 'building' && x.figure === 'homesPermitted')!
        .speaks[0].source.startsWith('datasf-permits-')
    ).toBe(true);
  });
  it("gives the State's income levels at application and its density bonus by year", () => {
    const has = (kind: string, event: string, figure: string) =>
      r.figures.rows.some((x) => x.kind === kind && x.event === event && x.figure === figure);
    expect(has('planning-case', 'application-filed', 'lowIncomeDr')).toBe(true);
    expect(has('planning-case', 'application-filed', 'aboveModIncome')).toBe(true);
    for (const kind of ['planning-case', 'building', 'alteration', 'demolition'])
      expect(has(kind, 'reported', 'densityBonusReported')).toBe(true);
  });
  it('marks inspection codes on site or not', () => {
    expect(r.inspections.codes['101'].onSite).toBe(true);
    expect(r.inspections.codes['111'].onSite).toBe(false);
    expect(r.inspections.codes['145'].onSite).toBe(false);
    expect(r.inspections.codes['142'].onSite).toBe(true);
  });
  it("gives a space alteration an alteration's rows, with the extract of uses last of the desk", () => {
    const of = (kind: string) => r.events.rows.filter((x) => x.kind === kind);
    const USES = 'datasf-permits-use';
    const strip = (rows: ReturnType<typeof of>) =>
      rows.map(({ kind: _, ...x }) => ({
        ...x,
        speaks: x.speaks.filter((m) => m.source !== USES)
      }));
    expect(strip(of('space-alteration'))).toEqual(strip(of('alteration')));
    const desk = (x: { source: string }) => x.source.startsWith('datasf-permits-');
    for (const x of of('space-alteration')) {
      // The last of the desk's sources, and again where they stand in as a fallback.
      for (const fallback of [undefined, true]) {
        const sources = x.speaks.filter((m) => desk(m) && m.fallback === fallback);
        if (sources.length > 0) expect(sources.at(-1)?.source).toBe(USES);
      }
    }
    expect(of('alteration').flatMap((x) => x.speaks.map((m) => m.source))).not.toContain(USES);
  });
  it('holds who speaks for floor area, and refuses two rows of one event and side', () => {
    const row = (kind: string, side: string) =>
      r.floorArea.rows.filter((x) => x.kind === kind && x.side === side);
    expect(row('demolition', 'removed')).toEqual([
      {
        kind: 'demolition',
        event: 'permit-completed',
        else: 'permit-issued',
        side: 'removed',
        speaks: [
          { source: 'hand-offices-lost', event: 'completed', field: 'date' },
          { words: true }
        ]
      }
    ]);
    // By the use after the work the words speak, by the use before it the list of offices lost.
    for (const kind of ['alteration', 'space-alteration']) {
      expect(row(kind, 'converted').map((x) => [x.event, x.speaks])).toEqual([
        ['permit-issued', [{ words: true }]]
      ]);
      expect(row(kind, 'converted-from').map((x) => [x.event, x.speaks])).toEqual([
        ['permit-completed', [{ source: 'hand-offices-lost', event: 'completed', field: 'date' }]]
      ]);
    }
    const again = tempRepo({ floorArea: (j) => j.rows.push(j.rows[0]) });
    expect(problemOf(again)).toContain('a second row of planning-case entitlement-approved before');
    const both = tempRepo({ floorArea: (j) => (j.rows[0].figure = 'officeAllocated') });
    expect(problemOf(both)).toContain('a row has a side or a figure, one of them');
  });
});
