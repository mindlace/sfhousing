import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readLotsManifest } from '../lots/run';
import type { Counts, GroupOutput, Mark, Reason } from './assemble';
import { currentCheck, readChecks, type Status } from './findings';
import type { DerivedItem } from '../lib/claim';
import { RULE_ORDER, type RuleId } from './candidates';
import { answersOf, readRepeats, type Answers } from './judgments';
import {
  BARS,
  barSweep,
  formatBars,
  formatKnown,
  formatMarks,
  handReadPairs,
  knownHash,
  labelStatedTies,
  marksLine,
  readCheckMarks,
  refilePairs,
  repeatShare,
  scoreKnown,
  scoreMarks,
  statedHidden,
  type BarRow,
  type KnownPair,
  type KnownRow,
  type MarkScore
} from './known';
import { decide, type Outcome, type Verdict } from './policy';
import type { Loaded } from './run';
import { readWorked, workedPairs } from './worked';

export interface ReportInput {
  counts: Counts;
  /** Members of each project, but those of added permits alone (`counts.newAlone`). */
  sizes: number[];
  known: KnownRow[];
  /** Candidate pairs by rule and the policy's verdict, before any ruling. */
  byRule: Record<RuleId, Record<Verdict, number>>;
  /** The hand-read pairs' joins at each bar. */
  bars: BarRow[];
  repeats: { pairs: number; differ: number } | null;
  lots: { lots: number; unmatched: number };
  /** By standing. */
  findings: Record<string, number>;
  /** The document check against the committed marks; null when there are none. */
  marks: MarkScore | null;
  against?: AgainstResult;
}
/** Declared here, in step 2, so the report does not depend on the droppable step 6. */
export interface AgainstResult {
  histories: number;
  matched: number;
  agree: number;
  splitHere: number;
  joinedHere: number;
  examples: string[];
}

const MARKS: Mark[] = ['settled', 'unsettled', 'contradicted'];
const REASONS: Reason[] = [
  'unsettled',
  'contradiction',
  'not-told-apart',
  'pair-limit',
  'no-planning-project'
];
const STANDINGS: Status[] = [
  'counts',
  'unchecked',
  'text-not-found',
  'not-supported',
  'unknown-record',
  'conflict'
];
const SIZES: { label: string; min: number; max: number }[] = [
  { label: '1', min: 1, max: 1 },
  { label: '2', min: 2, max: 2 },
  { label: '3 to 5', min: 3, max: 5 },
  { label: '6 to 20', min: 6, max: 20 },
  { label: '21 and more', min: 21, max: Infinity }
];
const KNOWN_HEAD = [
  'set',
  'label',
  'pairs',
  'joined',
  'tied',
  'turned down',
  'unsettled',
  'not asked',
  'agree',
  'disagree'
];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const VERDICTS: Verdict[] = ['joined', 'tied', 'turned-down', 'unsettled'];

/**
 * Each policy link counted once under each rule its `values.candidates` names, by its own
 * `values.verdict` (the policy's outcome, before any ruling). A link with no candidates (a
 * ruling, a stated link) is not a candidate pair.
 */
export function pairsByRule(links: DerivedItem[]): Record<RuleId, Record<Verdict, number>> {
  const out = Object.fromEntries(
    RULE_ORDER.map((r) => [r, { joined: 0, tied: 0, 'turned-down': 0, unsettled: 0 }])
  ) as Record<RuleId, Record<Verdict, number>>;
  for (const l of links) {
    const candidates = l.values.candidates;
    const verdict = l.values.verdict as Verdict;
    if (!candidates || !VERDICTS.includes(verdict)) continue;
    for (const rule of candidates.split(',') as RuleId[]) if (rule in out) out[rule][verdict]++;
  }
  return out;
}

/**
 * What the report reads: the counts, each project's size, the known answers scored from the
 * committed judgments alone (a ruling never enters them), the repeat check, the lots and the
 * findings by standing.
 */
export function reportInput(
  out: GroupOutput,
  loaded: Loaded,
  repoRoot: string,
  dataDir: string
): ReportInput {
  const { index, stated, judgments, policy, rules, standings, space } = loaded.input;
  const known: KnownPair[] = [
    ...statedHidden(index, stated, rules.statedHiddenSample),
    ...refilePairs(repoRoot),
    ...workedPairs(readWorked(repoRoot)),
    ...handReadPairs(repoRoot)
  ];
  const answersFor = (k: KnownPair): Answers | null => {
    const hash = knownHash(index, stated, k, loaded.q);
    const item = hash === null ? undefined : judgments.get(hash);
    return item ? answersOf(item) : null;
  };
  const outcomeOf = (k: KnownPair): Outcome => decide(answersFor(k), policy);
  const repeats = existsSync(join(dataDir, 'repeats'))
    ? repeatShare(new Map(judgments), readRepeats(dataDir), policy)
    : null;
  const lots = readLotsManifest(dataDir);
  const findings: Record<string, number> = {};
  const marksOf = readCheckMarks(repoRoot);
  for (const s of standings) findings[s.status] = (findings[s.status] ?? 0) + 1;
  return {
    counts: out.counts,
    sizes: out.projects.filter((p) => !space.added.has(p.about.id)).map((p) => p.figures.members),
    known: scoreKnown(labelStatedTies(known, index, stated), outcomeOf),
    byRule: pairsByRule(out.links),
    bars: barSweep(
      known.filter((k) => k.set === 'hand-read'),
      answersFor,
      policy,
      BARS
    ),
    repeats,
    lots: { lots: lots.lots ?? 0, unmatched: lots.byHow?.unmatched ?? 0 },
    findings,
    marks:
      marksOf.length === 0
        ? null
        : scoreMarks({
            marks: marksOf,
            findings: loaded.input.findings,
            standings,
            checks: readChecks(dataDir),
            policy,
            now: currentCheck(index, loaded.q),
            held: (k) => index.things.has(k)
          })
  };
}

const bySize = (sizes: number[]): [string, number][] =>
  SIZES.map((s) => [s.label, sizes.filter((n) => n >= s.min && n <= s.max).length]);

const share = (n: number, of: number): string =>
  of === 0 ? '-' : `${((100 * n) / of).toFixed(1)}%`;

const repeatLine = (r: ReportInput['repeats']): string =>
  r === null
    ? 'repeat check not run'
    : `repeat check ${r.pairs} pairs, ${r.differ} differ (${share(r.differ, r.pairs)})`;

const againstLine = (a: AgainstResult): string =>
  `Against the build's projects: histories ${a.histories} matched ${a.matched} agree ${a.agree}` +
  ` split here ${a.splitHere} joined here ${a.joinedHere}`;

const linkKeys = (c: Counts): string[] => Object.keys(c.links).sort(cmp);

const knownCells = (r: KnownRow): string[] => {
  const asked = r.pairs - r.notAsked;
  return [
    r.set,
    r.label,
    String(r.pairs),
    share(r.joined, asked),
    share(r.tied, asked),
    share(r.turnedDown, asked),
    share(r.unsettled, asked),
    String(r.notAsked),
    String(r.agree),
    String(r.disagree)
  ];
};

/** Label and number, the numbers lined up. */
function aligned(rows: [string, number | string][]): string[] {
  const width = Math.max(0, ...rows.map(([l]) => l.length));
  return rows.map(([l, n]) => `  ${l.padEnd(width)}  ${n}`);
}

/** The projects held by no source before, which the counts above the line leave out. */
const newAloneLine = <K extends string>(names: K[], counts: Record<K, number>): string =>
  `  of new permits alone: ${names.map((n) => `${n} ${counts[n]}`).join(' ')}`;

function plain(r: ReportInput): string {
  const c = r.counts;
  const lines: string[] = [`not asked ${c.notAsked}`];
  lines.push('Projects');
  lines.push(
    ...aligned([
      ...bySize(r.sizes).map(([l, n]): [string, number] => [
        `${l} ${l === '1' ? 'thing' : 'things'}`,
        n
      ]),
      ...MARKS.map((m): [string, number] => [m, c.projects[m]])
    ])
  );
  lines.push(newAloneLine(MARKS, c.newAlone.projects));
  lines.push('Links by rule, relation and verdict');
  for (const k of linkKeys(c)) lines.push(`  ${k} ${c.links[k]}`);
  lines.push('Candidate pairs by rule and verdict');
  const byRule = [
    ['', 'joined', 'tied', 'turned down', 'unsettled'],
    ...RULE_ORDER.map((id) => [id, ...VERDICTS.map((v) => String(r.byRule[id][v]))])
  ];
  const w = byRule[0].map((_, i) => Math.max(...byRule.map((row) => row[i].length)));
  for (const row of byRule)
    lines.push(
      `  ${row.map((cell, i) => (i === 0 ? cell.padEnd(w[i]) : cell.padStart(w[i]))).join('  ')}`.trimEnd()
    );
  lines.push(`  joins left out, as each would unite two projects: ${c.wouldUnite}`);
  lines.push('Hand-read pairs: joins at each bar');
  for (const l of formatBars(r.bars).split('\n')) lines.push(`  ${l}`);
  lines.push('Homes proposed');
  lines.push(...aligned(MARKS.map((m): [string, number] => [m, c.homes[m]])));
  lines.push('Dangling links and unmatched lots');
  lines.push(
    ...aligned([
      ['dangling links', c.dangling],
      ['unmatched lots', `${r.lots.unmatched} of ${r.lots.lots}`]
    ])
  );
  lines.push('Known answers at the committed policy');
  for (const l of formatKnown(r.known).split('\n')) lines.push(`  ${l}`);
  lines.push(`  ${repeatLine(r.repeats)}`);
  lines.push('Findings by standing');
  lines.push(...aligned(STANDINGS.map((s): [string, number] => [s, r.findings[s] ?? 0])));
  if (r.marks) {
    lines.push('The document check against the marks');
    for (const l of formatMarks(r.marks).split('\n')) lines.push(`  ${l}`);
  }
  lines.push('The list by reason');
  lines.push(...aligned(REASONS.map((x): [string, number] => [x, c.list[x]])));
  lines.push(newAloneLine(REASONS, c.newAlone.list));
  if (r.against) {
    lines.push(againstLine(r.against));
    for (const e of r.against.examples) lines.push(`  ${e}`);
  }
  return lines.join('\n');
}

const num = (n: number): string => n.toLocaleString('en-US');

function table(head: string[], rows: string[][], right: number[]): string[] {
  const rule = head.map((_, i) => (right.includes(i) ? ' ---: ' : ' --- ')).join('|');
  return [`| ${head.join(' | ')} |`, `|${rule}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
}

function markdown(r: ReportInput): string {
  const c = r.counts;
  const out: string[] = [`not asked ${num(c.notAsked)}`];
  const section = (title: string, ...body: string[][]): void => {
    out.push('', `## ${title}`);
    for (const b of body) out.push('', ...b);
  };
  section(
    'Projects',
    table(
      ['Things in the project', 'Projects'],
      bySize(r.sizes).map(([l, n]) => [l, num(n)]),
      [1]
    ),
    table(
      ['Mark', 'Projects'],
      MARKS.map((m) => [m, num(c.projects[m])]),
      [1]
    ),
    table(
      ['Projects of new permits alone', 'Projects'],
      MARKS.map((m) => [m, num(c.newAlone.projects[m])]),
      [1]
    )
  );
  section(
    'Links by rule, relation and verdict',
    table(
      ['Rule', 'Relation', 'Verdict', 'Links'],
      linkKeys(c).map((k) => [...k.split(' '), num(c.links[k])]),
      [3]
    )
  );
  section(
    'Candidate pairs by rule and verdict',
    table(
      ['Rule', 'Joined', 'Tied', 'Turned down', 'Unsettled'],
      RULE_ORDER.map((id) => [id, ...VERDICTS.map((v) => num(r.byRule[id][v]))]),
      [1, 2, 3, 4]
    ),
    [`Joins left out, as each would unite two projects: ${num(c.wouldUnite)}`]
  );
  section(
    'Hand-read pairs: joins at each bar',
    table(
      ['Bar', 'Joined', 'False joins', 'Right joins'],
      r.bars.map((b) => [b.bar.toFixed(2), num(b.joined), num(b.falseJoins), num(b.rightJoins)]),
      [0, 1, 2, 3]
    )
  );
  section(
    'Homes proposed',
    table(
      ['Mark', 'Homes'],
      MARKS.map((m) => [m, num(c.homes[m])]),
      [1]
    )
  );
  section(
    'Dangling links and unmatched lots',
    table(
      ['What', 'Count'],
      [
        ['dangling links', num(c.dangling)],
        ['lots', num(r.lots.lots)],
        ['unmatched lots', num(r.lots.unmatched)]
      ],
      [1]
    )
  );
  section(
    'Known answers at the committed policy',
    table(KNOWN_HEAD, r.known.map(knownCells), [2, 3, 4, 5, 6, 7, 8, 9]),
    [repeatLine(r.repeats)]
  );
  section(
    'Findings by standing',
    table(
      ['Standing', 'Findings'],
      STANDINGS.map((s) => [s, num(r.findings[s] ?? 0)]),
      [1]
    )
  );
  if (r.marks) {
    const m = r.marks;
    section(
      'The document check against the marks',
      table(
        ['Finding', 'Mark', 'Supports', 'Standing'],
        m.rows.map((x) => [
          x.finding,
          x.mark,
          x.supports === null ? '-' : x.supports.toFixed(2),
          x.status
        ]),
        [2]
      ),
      [marksLine(m).replace(/^s/, 'S')]
    );
  }
  section(
    'The list by reason',
    table(
      ['Reason', 'Entries'],
      REASONS.map((x) => [x, num(c.list[x])]),
      [1]
    ),
    table(
      ['Reason, projects of new permits alone', 'Entries'],
      REASONS.map((x) => [x, num(c.newAlone.list[x])]),
      [1]
    )
  );
  if (r.against) {
    const a = r.against;
    section(
      "Against the build's projects",
      table(
        ['Histories', 'Matched', 'Agree', 'Split here', 'Joined here'],
        [[a.histories, a.matched, a.agree, a.splitHere, a.joinedHere].map(num)],
        [0, 1, 2, 3, 4]
      ),
      a.examples.map((e) => `- ${e}`)
    );
  }
  return out.join('\n');
}

/** The report: `not asked` first, then each section; with `markdown`, the same as tables. */
export function formatReport(r: ReportInput, o: { markdown?: boolean } = {}): string {
  return o.markdown ? markdown(r) : plain(r);
}

/**
 * What cli.ts hands groupCommand as `report`: reportInput, then formatReport. `against` is the
 * result of step 6's function, when --against was given and that step was built. groupCommand
 * prints `not asked <n>` itself, so the report's own first line is left out here.
 */
export function groupReport(o: {
  repoRoot: string;
  dataDir: string;
  markdown?: boolean;
  against?: AgainstResult;
}): (out: GroupOutput, loaded: Loaded) => string {
  return (out, loaded) => {
    const r = { ...reportInput(out, loaded, o.repoRoot, o.dataDir), against: o.against };
    const text = formatReport(r, { markdown: o.markdown });
    return text.slice(text.indexOf('\n') + 1);
  };
}
