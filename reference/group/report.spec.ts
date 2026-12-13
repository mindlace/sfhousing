import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, Subject } from '../lib/claim';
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
import { formatReport, reportInput, type ReportInput } from './report';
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
      list: {
        unsettled: 2,
        contradiction: 1,
        'not-told-apart': 0,
        'pair-limit': 0,
        'no-planning-project': 1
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
    repeats: null,
    lots: { lots: 50, unmatched: 4 },
    findings: { counts: 2, 'text-not-found': 1 },
    ...o
  };
}

const HEADINGS = [
  'not asked',
  'Projects',
  'Links',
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
    expect(r.repeats).toBeNull();
    expect(r.findings.counts).toBe(1);
    expect(r.sizes).toEqual([2]);
    expect(r.lots).toEqual({ lots: 0, unmatched: 0 });
    expect(r.counts).toEqual(out.counts);
  });
});
