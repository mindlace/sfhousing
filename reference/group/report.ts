import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readLotsManifest } from '../lots/run';
import type { Counts, GroupOutput, Mark, Reason } from './assemble';
import type { Status } from './findings';
import { answersOf, readRepeats } from './judgments';
import {
  formatKnown,
  knownHash,
  refilePairs,
  repeatShare,
  scoreKnown,
  statedHidden,
  type KnownPair,
  type KnownRow
} from './known';
import { decide, type Outcome } from './policy';
import type { Loaded } from './run';
import { readWorked, workedPairs } from './worked';

export interface ReportInput {
  counts: Counts;
  /** Members of each project. */
  sizes: number[];
  known: KnownRow[];
  repeats: { pairs: number; differ: number } | null;
  lots: { lots: number; unmatched: number };
  /** By standing. */
  findings: Record<string, number>;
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
  const { index, stated, judgments, policy, rules, standings } = loaded.input;
  const known: KnownPair[] = [
    ...statedHidden(index, stated, rules.statedHiddenSample),
    ...refilePairs(repoRoot),
    ...workedPairs(readWorked(repoRoot))
  ];
  const outcomeOf = (k: KnownPair): Outcome => {
    const hash = knownHash(index, stated, k, loaded.q);
    const item = hash === null ? undefined : judgments.get(hash);
    return decide(item ? answersOf(item) : null, policy);
  };
  const repeats = existsSync(join(dataDir, 'repeats'))
    ? repeatShare(new Map(judgments), readRepeats(dataDir), policy)
    : null;
  const lots = readLotsManifest(dataDir);
  const findings: Record<string, number> = {};
  for (const s of standings) findings[s.status] = (findings[s.status] ?? 0) + 1;
  return {
    counts: out.counts,
    sizes: out.projects.map((p) => p.figures.members),
    known: scoreKnown(known, outcomeOf),
    repeats,
    lots: { lots: lots.lots ?? 0, unmatched: lots.byHow?.unmatched ?? 0 },
    findings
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
  lines.push('Links by rule, relation and verdict');
  for (const k of linkKeys(c)) lines.push(`  ${k} ${c.links[k]}`);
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
  lines.push('The list by reason');
  lines.push(...aligned(REASONS.map((x): [string, number] => [x, c.list[x]])));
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
  section(
    'The list by reason',
    table(
      ['Reason', 'Entries'],
      REASONS.map((x) => [x, num(c.list[x])]),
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
