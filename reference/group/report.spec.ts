import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { assemble } from './assemble';
import { checkItem, writeChecks, type Finding } from './findings';
import { permit } from './fixture';
import { groupRepo } from './group-repo';
import { answersFor, DAY, newPermit } from './grouping-fixture';
import { judgmentItem, writeJudgments } from './judgments';
import type { KnownRow } from './known';
import { readQuestions } from './questions';
import { formatReport, pairsByRule, reportInput, type ReportInput } from './report';
import { load } from './run';
import { pairState, stateHash } from './state';
import { stated } from './stated';
import { buildIndex } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'group-report-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const row = (o: Partial<KnownRow> & { set: string; label: string }): KnownRow => ({
  pairs: 0,
  joined: 0,
  tied: 0,
  turnedDown: 0,
  unsettled: 0,
  notAsked: 0,
  agree: 0,
  disagree: 0,
  ...o
});

/** A report's input by hand. */
function input(o: Partial<ReportInput> = {}): ReportInput {
  return {
    counts: {
      things: 9,
      notAsked: 3,
      projects: { settled: 4, unsettled: 2, contradicted: 1 },
      homes: { settled: 120, unsettled: 45, contradicted: 6 },
      links: {
        'policy - unsettled': 2,
        'policy same joined': 1,
        'stated/parent same joined': 4,
        'stated/permit unrelated turned-down': 1
      },
      dangling: 2,
      wouldUnite: 5,
      list: {
        unsettled: 2,
        contradiction: 1,
        'not-told-apart': 0,
        'pair-limit': 0,
        'no-planning-project': 1
      },
      newAlone: {
        projects: { settled: 30, unsettled: 11, contradicted: 12 },
        list: {
          unsettled: 11,
          contradiction: 12,
          'not-told-apart': 13,
          'pair-limit': 0,
          'no-planning-project': 0
        }
      }
    },
    sizes: [1, 1, 2, 3, 7, 25, 1],
    known: [
      row({ set: 'stated-hidden', label: 'stated', pairs: 10, joined: 8, unsettled: 2, agree: 8 }),
      row({
        set: 'refiles',
        label: 'refile',
        pairs: 4,
        tied: 1,
        notAsked: 2,
        agree: 1,
        disagree: 0
      })
    ],
    byRule: {
      'site/unnamed': { joined: 5, tied: 1, 'turned-down': 2, unsettled: 3 },
      'stated/contested': { joined: 0, tied: 0, 'turned-down': 0, unsettled: 0 },
      'stated/projects': { joined: 7, tied: 0, 'turned-down': 1, unsettled: 0 },
      'site/groups': { joined: 11, tied: 2, 'turned-down': 4, unsettled: 6 },
      'site/unattached': { joined: 0, tied: 0, 'turned-down': 0, unsettled: 1 },
      'site/demolition': { joined: 1, tied: 0, 'turned-down': 0, unsettled: 2 },
      'site/space': { joined: 9, tied: 0, 'turned-down': 8, unsettled: 0 },
      'site/space-held': { joined: 3, tied: 0, 'turned-down': 2, unsettled: 1 }
    },
    bars: [
      { bar: 0.8, joined: 40, falseJoins: 9, rightJoins: 31 },
      { bar: 0.85, joined: 30, falseJoins: 5, rightJoins: 25 },
      { bar: 0.9, joined: 20, falseJoins: 2, rightJoins: 18 },
      { bar: 0.95, joined: 10, falseJoins: 0, rightJoins: 10 }
    ],
    repeats: null,
    lots: { lots: 50, unmatched: 4 },
    findings: { counts: 2, 'text-not-found': 1 },
    marks: null,
    ...o
  };
}

const HEADINGS = [
  'not asked',
  'Projects',
  'Links',
  'Candidate pairs by rule and verdict',
  'Hand-read pairs: joins at each bar',
  'Homes',
  'Dangling',
  'Known answers',
  'Findings',
  'The list'
];

describe('formatReport', () => {
  it('prints not asked first, then each section in order', () => {
    const text = formatReport(input());
    expect(text.split('\n')[0]).toBe('not asked 3');
    const at = HEADINGS.map((h) => text.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    // Projects by size (1, 2, 3 to 5, 6 to 20, 21 and more) and by mark.
    expect(text).toMatch(/1 thing\s+3\b/);
    expect(text).toMatch(/2 things\s+1\b/);
    expect(text).toMatch(/3 to 5 things\s+1\b/);
    expect(text).toMatch(/6 to 20 things\s+1\b/);
    expect(text).toMatch(/21 and more things\s+1\b/);
    expect(text).toMatch(/contradicted\s+1\b/);
    // Links by rule, relation and verdict, a stated link turned down under its own rule.
    expect(text).toContain('stated/permit unrelated turned-down 1');
    // Homes in each mark, the dangling links and unmatched lots, the list by reason.
    expect(text).toMatch(/unsettled\s+45\b/);
    expect(text).toMatch(/dangling links\s+2\b/);
    expect(text).toMatch(/unmatched lots\s+4 of 50\b/);
    expect(text).toMatch(/no-planning-project\s+1\b/);
    expect(text).toMatch(/text-not-found\s+1\b/);
    expect(text).not.toContain("Against the build's projects");

    const against = formatReport(
      input({
        against: {
          histories: 10,
          matched: 8,
          agree: 6,
          splitHere: 2,
          joinedHere: 1,
          examples: ['h1 split here: case:A, permit:B']
        }
      })
    );
    expect(against).toContain(
      "Against the build's projects: histories 10 matched 8 agree 6 split here 2 joined here 1"
    );
    expect(against.indexOf("Against the build's")).toBeGreaterThan(against.indexOf('The list'));
    expect(against).toContain('h1 split here: case:A, permit:B');
  });

  it('prints each set of known answers with its shares, and says when the repeat check was not run', () => {
    const text = formatReport(input());
    const lines = text.split('\n');
    const stated = lines.find((l) => /stated-hidden\s+stated/.test(l))!;
    expect(stated).toMatch(/\b10\s+80\.0%\s+0\.0%\s+0\.0%\s+20\.0%\s+0\s+8\s+0$/);
    const refile = lines.find((l) => /refiles\s+refile/.test(l))!;
    expect(refile).toMatch(/\b4\s+0\.0%\s+50\.0%\s+0\.0%\s+0\.0%\s+2\s+1\s+0$/);
    expect(text).toContain('repeat check not run');

    const ran = formatReport(input({ repeats: { pairs: 500, differ: 12 } }));
    expect(ran).toContain('repeat check 500 pairs, 12 differ (2.4%)');
    expect(ran).not.toContain('repeat check not run');
  });

  it('counts projects of new permits alone on lines of their own', () => {
    const lines = formatReport(input()).split('\n');
    expect(lines).toContain('  of new permits alone: settled 30 unsettled 11 contradicted 12');
    const list = lines.slice(lines.indexOf('The list by reason'));
    expect(list).toContain(
      '  of new permits alone: unsettled 11 contradiction 12 not-told-apart 13 pair-limit 0 no-planning-project 0'
    );
    // The lines of the others are as they were.
    expect(lines.filter((l) => /^ {2}contradicted\s+1$/.test(l))).toHaveLength(1);
    const md = formatReport(input(), { markdown: true });
    expect(md).toContain('| Projects of new permits alone | Projects |');
    expect(md).toContain('| Reason, projects of new permits alone | Entries |');
    expect(md).toContain('| contradicted | 1 |');
    expect(md).toContain('| contradicted | 12 |');
  });

  it('prints the candidate pairs by rule and verdict, and the joins at each bar', () => {
    const lines = formatReport(input()).split('\n');
    const rule = (id: string) => lines.find((l) => l.trim().startsWith(`${id} `))!;
    expect(rule('site/groups')).toMatch(/site\/groups\s+11\s+2\s+4\s+6$/);
    expect(rule('site/unattached')).toMatch(/site\/unattached\s+0\s+0\s+0\s+1$/);
    expect(rule('site/demolition')).toMatch(/site\/demolition\s+1\s+0\s+0\s+2$/);
    expect(rule('site/space')).toMatch(/site\/space\s+9\s+0\s+8\s+0$/);
    expect(lines).toContain('  joins left out, as each would unite two projects: 5');
    const head = lines.findIndex((l) => /joined\s+tied\s+turned down\s+unsettled/.test(l));
    expect(head).toBeGreaterThan(lines.indexOf('Candidate pairs by rule and verdict'));
    // Rows in rule order.
    expect(lines.slice(head + 1, head + 9).map((l) => l.trim().split(/\s+/)[0])).toEqual([
      'site/unnamed',
      'stated/contested',
      'stated/projects',
      'site/groups',
      'site/unattached',
      'site/demolition',
      'site/space',
      'site/space-held'
    ]);
    const bars = lines.indexOf('Hand-read pairs: joins at each bar');
    expect(lines[bars + 1]).toMatch(/^\s+bar\s+joined\s+false joins\s+right joins$/);
    expect(lines[bars + 2]).toMatch(/^\s+0\.80\s+40\s+9\s+31$/);
    expect(lines[bars + 5]).toMatch(/^\s+0\.95\s+10\s+0\s+10$/);

    const md = formatReport(input(), { markdown: true });
    expect(md).toContain('## Candidate pairs by rule and verdict');
    expect(md).toContain('| Rule | Joined | Tied | Turned down | Unsettled |');
    expect(md).toContain('| site/groups | 11 | 2 | 4 | 6 |');
    expect(md).toContain('## Hand-read pairs: joins at each bar');
    expect(md).toContain('| Bar | Joined | False joins | Right joins |');
    expect(md).toContain('| 0.90 | 20 | 2 | 18 |');
    expect(md.indexOf('## Links')).toBeLessThan(md.indexOf('## Candidate pairs'));
    expect(md.indexOf('## Hand-read pairs')).toBeLessThan(md.indexOf('## Homes'));
  });

  it('prints markdown tables', () => {
    const text = formatReport(input({ repeats: { pairs: 500, differ: 12 } }), { markdown: true });
    expect(text.split('\n')[0]).toBe('not asked 3');
    for (const h of [
      '## Projects',
      '## Links',
      '## Homes',
      '## Dangling',
      '## Known answers',
      '## Findings',
      '## The list'
    ])
      expect(text).toContain(h);
    expect(text).toContain('| Things in the project | Projects |');
    expect(text).toContain('| 21 and more | 1 |');
    expect(text).toContain('| stated/permit | unrelated | turned-down | 1 |');
    expect(text).toContain(
      '| stated-hidden | stated | 10 | 80.0% | 0.0% | 0.0% | 20.0% | 0 | 8 | 0 |'
    );
    expect(text).toContain('repeat check 500 pairs, 12 differ (2.4%)');
    // Every table has its rule line right after its head.
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++)
      if (lines[i].startsWith('| ') && (i === 0 || !lines[i - 1].startsWith('|')))
        expect(lines[i + 1]).toMatch(/^\|( -+:? \|)+$/);
  });
});

describe('formatReport and the marks', () => {
  const marks = {
    rows: [
      {
        finding: 'pass-1-a-1',
        mark: 'stated' as const,
        supports: 0.31,
        status: 'not-supported' as const
      },
      {
        finding: 'pass-1-b-1',
        mark: 'not stated' as const,
        supports: null,
        status: 'counts' as const
      }
    ],
    stated: 1,
    statedTurnedDown: 1,
    notStated: 1,
    notStatedThrough: 1,
    noCurrent: 2
  };

  it('prints the marks beside the checks when there are marks, and nothing when there are none', () => {
    const none = formatReport(input());
    expect(none).not.toContain('The document check against the marks');
    const text = formatReport(input({ marks }));
    const lines = text.split('\n');
    expect(text.indexOf('Findings by standing')).toBeLessThan(
      text.indexOf('The document check against the marks')
    );
    expect(text.indexOf('The document check against the marks')).toBeLessThan(
      text.indexOf('The list by reason')
    );
    expect(lines.some((l) => /pass-1-a-1\s+stated\s+0\.31\s+not-supported/.test(l))).toBe(true);
    expect(text).toContain(
      'stated turned down 1 of 1; not stated let through 1 of 1; no current check 2'
    );
    expect(formatReport(input({ marks }), { markdown: true })).toContain(
      'Stated turned down 1 of 1; not stated let through 1 of 1; no current check 2'
    );
    const md = formatReport(input({ marks }), { markdown: true });
    expect(md).toContain('## The document check against the marks');
    expect(md).toContain('| pass-1-a-1 | stated | 0.31 | not-supported |');
    expect(formatReport(input(), { markdown: true })).not.toContain('against the marks');
  });
});

describe('pairsByRule', () => {
  const policyLink = (candidates: string | undefined, verdict: string): DerivedItem => ({
    id: `link#x${Math.random()}`,
    origin: 'derived',
    about: { type: 'case', id: 'A' },
    event: 'link',
    when: null,
    rawWhen: null,
    implausible: null,
    figures: {},
    values: { verdict, reason: 'r', ...(candidates ? { candidates } : {}) },
    link: { type: 'case', id: 'B' },
    rule: { id: candidates ? 'policy' : 'ruling', version: 1 },
    from: []
  });

  it('counts candidate pairs by rule and verdict, each pair under each of its rules', () => {
    const got = pairsByRule([
      policyLink('site/unnamed,site/groups', 'joined'),
      policyLink('site/groups', 'joined'),
      policyLink('site/groups', 'turned-down'),
      policyLink('stated/projects', 'unsettled'),
      policyLink('stated/contested,site/unattached', 'tied'),
      policyLink(undefined, 'joined')
    ]);
    expect(got['site/unnamed']).toEqual({ joined: 1, tied: 0, 'turned-down': 0, unsettled: 0 });
    expect(got['site/groups']).toEqual({ joined: 2, tied: 0, 'turned-down': 1, unsettled: 0 });
    expect(got['stated/projects']).toEqual({ joined: 0, tied: 0, 'turned-down': 0, unsettled: 1 });
    expect(got['stated/contested']).toEqual({ joined: 0, tied: 1, 'turned-down': 0, unsettled: 0 });
    expect(got['site/unattached']).toEqual({ joined: 0, tied: 1, 'turned-down': 0, unsettled: 0 });
    expect(got['site/demolition']).toEqual({ joined: 0, tied: 0, 'turned-down': 0, unsettled: 0 });
    expect(Object.keys(got)).toEqual([
      'site/unnamed',
      'stated/contested',
      'stated/projects',
      'site/groups',
      'site/unattached',
      'site/demolition',
      'site/space',
      'site/space-held'
    ]);
  });
});

describe('reportInput', () => {
  it('scores the known answers from judgments alone, not from rulings', () => {
    const P1 = '201901010001';
    const P2 = '201902020002';
    const claims: Claim[] = [...newPermit(P1, 'L1', 12), ...newPermit(P2, 'L1', 12)];
    const root = temp();
    const dataDir = groupRepo(root, claims);
    const doc = {
      title: 'Discretionary Review Analysis',
      publisher: 'San Francisco Planning',
      url: 'https://example.org/dr.pdf',
      retrieved: DAY,
      sha256: 'a'.repeat(64),
      text: null
    };
    const a: Subject = permit(P1);
    const b: Subject = permit(P2);
    // The worked case says same; Jev's judgment of the pair says unrelated; a finding says same.
    mkdirSync(join(root, 'reference/worked'), { recursive: true });
    writeJson(join(root, 'reference/worked/w.json'), {
      id: 'w-1',
      title: '1 Example St',
      why: 'a test',
      written: DAY,
      records: [a, b],
      projects: [[a, b]],
      relations: [{ a, b, relation: 'same', document: doc, quote: 'the same building' }],
      status: 'holds',
      note: null
    });
    const finding: Finding = {
      id: 'owner-1',
      kind: 'finding',
      records: [a, b],
      relation: 'same',
      document: doc,
      quote: 'the same building',
      by: 'owner',
      case: null
    };
    writeJson(join(root, 'reference/findings/owner.json'), { entries: [finding] });
    const q = readQuestions(repoRoot);
    writeChecks(dataDir, [checkItem({ finding, text: 'found', supports: null, q, day: DAY })]);
    const index = buildIndex(claims, new Map());
    const s = stated(index);
    const ka = `permit:${P1}`;
    const kb = `permit:${P2}`;
    writeJudgments(dataDir, [
      judgmentItem({
        a,
        b,
        rules: ['site/groups'],
        hash: stateHash(pairState(index, s, ka, kb), q),
        answers: answersFor('unrelated'),
        q,
        day: DAY,
        from: [index.things.get(ka)!.firstClaim, index.things.get(kb)!.firstClaim]
      })
    ]);

    const loaded = load(root, dataDir);
    const out = assemble(loaded.input);
    // The ruling joins the pair in the grouping...
    expect(out.links.find((l) => l.rule.id === 'ruling')?.values.verdict).toBe('joined');
    const r = reportInput(out, loaded, root, dataDir);
    // ...and the known answers still score Jev's judgment.
    const worked = r.known.find((k) => k.set === 'worked' && k.label === 'same')!;
    expect(worked).toMatchObject({ pairs: 1, joined: 0, turnedDown: 1, agree: 0, disagree: 1 });
    // No source states the two permits' tie, so the row is not the stated one.
    expect(r.known.some((k) => k.label === 'same, stated')).toBe(false);
    expect(r.repeats).toBeNull();
    expect(r.marks).toBeNull();
    // The candidate pair is counted under its rule by Jev's judgment, before the ruling.
    expect(r.byRule).toEqual(pairsByRule(out.links));
    expect(r.byRule['site/groups']['turned-down']).toBe(1);
    expect(r.bars.map((b) => b.bar)).toEqual([0.8, 0.85, 0.9, 0.95]);
    expect(r.findings.counts).toBe(1);
    expect(r.sizes).toEqual([2]);
    expect(r.lots).toEqual({ lots: 0, unmatched: 0 });
    expect(r.counts).toEqual(out.counts);
  });
});
