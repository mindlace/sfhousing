import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject } from '../lib/claim';
import { claimsBeforeSpace, readEvidenceManifest } from '../lib/evidence';
import { writeJson } from '../lib/store';
import { readLots } from '../lots/run';
import { readCandidateRules } from './candidates';
import {
  cityRowsDocument,
  currentCheck,
  findingRulings,
  madeForNow,
  readChecks,
  readFindings,
  type CurrentCheck,
  type Finding,
  type Standing,
  type Status
} from './findings';
import type { Wanted } from './judge';
import { answersOf, readJudgments, readRepeats, type Answers } from './judgments';
import { decide, readPolicy, type Outcome, type Policy } from './policy';
import { pairRequest, readQuestions, RELATIONS, type Questions, type Relation } from './questions';
import { groupIndex, spaceMembers } from './space-members';
import { pairState, stateHash, type Hide } from './state';
import { stated, type Stated } from './stated';
import { buildIndex, thingKey, type Index } from './things';
import { readWorked, workedPairs } from './worked';

export const REFILES_PATH = 'reference/known/refiles.json';
/** The reviews of re-filings, read as a file and never imported. */
export const REFILES_SOURCE = 'pipeline/enrichment/refiles.json';

export const CHECK_MARKS_PATH = 'reference/known/check-marks.json';

export const HAND_READ_PATH = 'reference/known/hand-read.json';

export interface KnownPair {
  set: 'stated-hidden' | 'refiles' | 'worked' | 'hand-read';
  label: string;
  a: string;
  b: string;
  expect: Relation[];
  hide?: Hide;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

const STATED: Relation[] = ['same', 'part'];
const OTHER: Relation[] = ['part', 'resumed', 'replaced', 'unrelated'];

/**
 * For each permit one case names, with another Planning project on its site: the permit with its
 * case (label 'stated', expect same or part), and with each other project (label 'other'). A
 * project joined to the permit by what the sources state (the case's parent or child) is not
 * another project. The statement is hidden in every one. The first `sample` permits by sha256 of
 * their key.
 */
export function statedHidden(index: Index, s: Stated, sample: number): KnownPair[] {
  const found: { permit: string; kase: string; others: string[] }[] = [];
  for (const j of s.joins) {
    if (j.kind !== 'permit') continue;
    const [permit, kase] = j.a.startsWith('permit:') ? [j.a, j.b] : [j.b, j.a];
    const t = index.things.get(permit);
    if (!t) continue;
    const group = s.joined.find(permit);
    const others = new Set<string>();
    for (const site of t.sites)
      for (const k of index.bySite.get(site) ?? [])
        if (index.things.get(k)!.kind === 'Planning project' && s.joined.find(k) !== group)
          others.add(k);
    if (others.size > 0) found.push({ permit, kase, others: [...others].sort(cmp) });
  }
  const chosen = found
    .map((f) => ({ ...f, order: sha256(f.permit) }))
    .sort((x, y) => cmp(x.order, y.order) || cmp(x.permit, y.permit))
    .slice(0, Math.max(0, sample));
  return chosen.flatMap(({ permit, kase, others }) => {
    const hide: Hide = { permit, cases: [kase] };
    return [
      { set: 'stated-hidden', label: 'stated', a: permit, b: kase, expect: [...STATED], hide },
      ...others.map((o): KnownPair => ({
        set: 'stated-hidden',
        label: 'other',
        a: permit,
        b: o,
        expect: [...OTHER],
        hide: { permit, cases: [kase] }
      }))
    ];
  });
}

type Label = 'refile' | 'unrelated' | 'addition';
export interface RefilesFile {
  source: string;
  sha256: string;
  pairs: { a: Subject; b: Subject; label: Label; confidence: string }[];
  unmatched: { earlier: string; later: string; why: string }[];
}

const LABELS = ['refile', 'unrelated', 'addition'] as const;
const reviewSchema = z.array(
  z.object({
    earlier: z.string().min(1),
    later: z.string().min(1),
    label: z.enum(LABELS),
    confidence: z.string().min(1)
  })
);

/** 'PRJ:<record>:BP:<permit>' is the permit, 'PRJ:<record>' the case; null for another form. */
function subjectOfReview(id: string): Subject | null {
  const bp = /^PRJ:[^:]+:BP:([^:]+)$/.exec(id);
  if (bp) return { type: 'permit', id: bp[1] };
  const prj = /^PRJ:([^:]+)$/.exec(id);
  if (prj) return { type: 'case', id: prj[1] };
  return null;
}

/** The reviews' ids matched to things in the index; their prose reasons are not copied. */
export function importRefiles(entries: unknown, index: Index, sha256: string): RefilesFile {
  const parsed = reviewSchema.safeParse(entries);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
      .slice(0, 5)
      .join('; ');
    throw new CannotRun(`${REFILES_SOURCE}: ${problems}`);
  }
  const out: RefilesFile = { source: REFILES_SOURCE, sha256, pairs: [], unmatched: [] };
  for (const e of parsed.data) {
    const why: string[] = [];
    const sides = [e.earlier, e.later].map((id) => {
      const s = subjectOfReview(id);
      if (s === null) {
        why.push(`${id} is not an id this reads`);
        return null;
      }
      const t = index.things.get(thingKey(s));
      if (!t) {
        why.push(`${thingKey(s)} is not held`);
        return null;
      }
      return t.subject;
    });
    const [a, b] = sides;
    if (a && b) out.pairs.push({ a, b, label: e.label, confidence: e.confidence });
    else out.unmatched.push({ earlier: e.earlier, later: e.later, why: why.join('; ') });
  }
  return out;
}

const refilesSchema = z.strictObject({
  source: z.string(),
  sha256: z.string(),
  pairs: z.array(
    z.strictObject({
      a: z.strictObject({ type: z.enum(['permit', 'case', 'building']), id: z.string().min(1) }),
      b: z.strictObject({ type: z.enum(['permit', 'case', 'building']), id: z.string().min(1) }),
      label: z.enum(LABELS),
      confidence: z.string()
    })
  ),
  unmatched: z.array(z.strictObject({ earlier: z.string(), later: z.string(), why: z.string() }))
});

const ALLOWS: Record<Label, Relation[]> = {
  refile: ['same', 'resumed', 'replaced'],
  unrelated: ['unrelated'],
  addition: ['same', 'part']
};

/** The copied reviews as known pairs; CannotRun when the file is missing or not in its form. */
export function refilePairs(repoRoot: string): KnownPair[] {
  const path = join(repoRoot, REFILES_PATH);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${REFILES_PATH}: cannot read (${(e as Error).message})`);
  }
  const parsed = refilesSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
      .slice(0, 5)
      .join('; ');
    throw new CannotRun(`${REFILES_PATH}: ${problems}`);
  }
  return parsed.data.pairs.map((p) => ({
    set: 'refiles',
    label: p.label,
    a: thingKey(p.a as Subject),
    b: thingKey(p.b as Subject),
    expect: [...ALLOWS[p.label]]
  }));
}

export type Mark = 'stated' | 'not stated';
export interface CheckMark {
  finding: string;
  mark: Mark;
  reason: string;
  by: 'reader' | 'rule' | 'owner';
}
export interface CheckMarksFile {
  reader: string;
  read: string;
  brief: string;
  marks: CheckMark[];
}

/** A first-pass agent finding whose document is not on data.sfgov.org. */
export function outsideDocument(f: Finding): boolean {
  return f.by === 'agent' && URL.canParse(f.document.url) && !cityRowsDocument(f.document.url);
}

const marksSchema = z.strictObject({
  reader: z.string().min(1),
  read: z.string().min(1),
  brief: z.string().min(1),
  marks: z.array(
    z.strictObject({
      finding: z.string().min(1),
      mark: z.enum(['stated', 'not stated']),
      reason: z.string().min(1),
      by: z.enum(['reader', 'rule', 'owner'])
    })
  )
});

/**
 * The committed marks, sorted by finding; [] when the file is absent. CannotRun names the file
 * and the field for a bad file, a finding id that `readFindings` does not hold, or an id marked
 * twice. A yardstick for the document check: nothing that groups reads them.
 */
export function readCheckMarks(repoRoot: string): CheckMark[] {
  const path = join(repoRoot, CHECK_MARKS_PATH);
  if (!existsSync(path)) return [];
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${CHECK_MARKS_PATH}: cannot read (${(e as Error).message})`);
  }
  const parsed = marksSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
      .slice(0, 5)
      .join('; ');
    throw new CannotRun(`${CHECK_MARKS_PATH}: ${problems}`);
  }
  const held = new Set(readFindings(repoRoot).findings.map((f) => f.id));
  const seen = new Set<string>();
  parsed.data.marks.forEach((m, i) => {
    if (!held.has(m.finding))
      throw new CannotRun(`${CHECK_MARKS_PATH}: marks.${i}.finding: ${m.finding} is not held`);
    if (seen.has(m.finding))
      throw new CannotRun(`${CHECK_MARKS_PATH}: marks.${i}.finding: ${m.finding} is marked twice`);
    seen.add(m.finding);
  });
  return [...parsed.data.marks].sort((a, b) => cmp(a.finding, b.finding));
}

export interface MarkRow {
  finding: string;
  mark: Mark;
  /** Jev's answer from a check current for the finding; null when there is none. */
  supports: number | null;
  status: Status;
}
export interface MarkScore {
  rows: MarkRow[];
  /** The marks of each kind with a current check, and of those, the ones Jev's answer misjudges. */
  stated: number;
  statedTurnedDown: number;
  notStated: number;
  notStatedThrough: number;
  /** Marks with no check current for their finding: neither turned down nor let through. */
  noCurrent: number;
}

/**
 * Each mark beside Jev's current answer and the finding's standing. Only a check current for the
 * finding (`madeForNow`, as `rulings` holds one) gives an answer. Turned down and let through go
 * by that answer against the policy's bar (`policy.supports`), not by the standing, so a conflict
 * cannot hide a let-through: below the bar, or not asked because the line was not found, is turned
 * down; at or over it, let through. A mark whose finding has no current check, or a record not
 * held, is counted apart in `noCurrent`. A finding with no standing reads as unchecked.
 */
export function scoreMarks(o: {
  marks: CheckMark[];
  findings: Finding[];
  standings: Standing[];
  checks: ReadonlyMap<string, DerivedItem>;
  policy: Policy;
  now: CurrentCheck;
  held: (key: string) => boolean;
}): MarkScore {
  const status = new Map(o.standings.map((s) => [s.finding, s.status]));
  const byId = new Map(o.findings.map((f) => [f.id, f]));
  const score: MarkScore = {
    rows: [],
    stated: 0,
    statedTurnedDown: 0,
    notStated: 0,
    notStatedThrough: 0,
    noCurrent: 0
  };
  for (const m of o.marks) {
    const f = byId.get(m.finding);
    const c = o.checks.get(m.finding);
    const current =
      f !== undefined &&
      c !== undefined &&
      f.records.every((r) => o.held(thingKey(r))) &&
      madeForNow(c, f, o.now);
    const supports = current ? (c.figures.supports ?? null) : null;
    score.rows.push({
      finding: m.finding,
      mark: m.mark,
      supports,
      status: status.get(m.finding) ?? 'unchecked'
    });
    if (!current) {
      score.noCurrent++;
      continue;
    }
    const through = supports !== null && supports >= o.policy.supports;
    if (m.mark === 'stated') {
      score.stated++;
      if (!through) score.statedTurnedDown++;
    } else {
      score.notStated++;
      if (through) score.notStatedThrough++;
    }
  }
  return score;
}

/** The counts' line: the two counts of marks with a current check, then those with none. */
export function marksLine(s: MarkScore): string {
  return `stated turned down ${s.statedTurnedDown} of ${s.stated}; not stated let through ${s.notStatedThrough} of ${s.notStated}; no current check ${s.noCurrent}`;
}

/** Each mark beside Jev's current answer (supports, standing), then the counts. */
export function formatMarks(s: MarkScore): string {
  const head = ['finding', 'mark', 'supports', 'standing'];
  const cells = s.rows.map((r) => [
    r.finding,
    r.mark,
    r.supports === null ? '-' : r.supports.toFixed(2),
    r.status
  ]);
  const all = [head, ...cells];
  const width = head.map((_, i) => Math.max(...all.map((row) => row[i].length)));
  const table = all.map((row) =>
    row
      .map((c, i) => (i === 2 ? c.padStart(width[i]) : c.padEnd(width[i])))
      .join('  ')
      .trimEnd()
  );
  return [...table, marksLine(s)].join('\n');
}

export type Reading = 'RIGHT' | 'WRONG' | 'THIN' | 'UNSURE';
export interface HandReadPair {
  /** Thing keys, a below b. */
  a: string;
  b: string;
  /** The first band it was read in. */
  band: string;
  /** Every band it was read in. */
  bands: string[];
  read: Reading;
  reason: string;
  /** null for THIN, UNSURE, and a WRONG whose reason names no relation. */
  expect: Relation[] | null;
  hide: Hide | null;
}
export interface HandReadFile {
  source: string;
  /** Each note's file name to its sha256. */
  sha256: Record<string, string>;
  /** Each band to what was sampled. */
  bands: Record<string, string>;
  pairs: HandReadPair[];
}

const handReadSchema = z
  .strictObject({
    source: z.string(),
    sha256: z.record(z.string(), z.string()),
    bands: z.record(z.string(), z.string()),
    pairs: z.array(
      z
        .strictObject({
          a: z.string().min(1),
          b: z.string().min(1),
          band: z.string().min(1),
          bands: z.array(z.string().min(1)).min(1),
          read: z.enum(['RIGHT', 'WRONG', 'THIN', 'UNSURE']),
          reason: z.string(),
          expect: z.array(z.enum(RELATIONS)).min(1).nullable(),
          hide: z.strictObject({ permit: z.string().min(1), cases: z.array(z.string()) }).nullable()
        })
        .superRefine((p, ctx) => {
          if (!(p.a < p.b))
            ctx.addIssue({ code: 'custom', path: ['b'], message: `must come after a (${p.a})` });
          if (!p.bands.includes(p.band))
            ctx.addIssue({ code: 'custom', path: ['bands'], message: `must hold band ${p.band}` });
          const reads = p.read === 'RIGHT' || p.read === 'WRONG';
          if (p.expect !== null && !reads)
            ctx.addIssue({
              code: 'custom',
              path: ['expect'],
              message: `must be null for a pair read ${p.read}`
            });
          if (p.expect === null && p.read === 'RIGHT')
            ctx.addIssue({
              code: 'custom',
              path: ['expect'],
              message: 'a RIGHT pair expects a relation'
            });
        })
    )
  })
  .superRefine((f, ctx) => {
    f.pairs.forEach((p, i) => {
      if (!(p.band in f.bands))
        ctx.addIssue({
          code: 'custom',
          path: ['pairs', i, 'band'],
          message: `${p.band} is not one of the bands`
        });
    });
  });

/** The committed hand-read pairs, sorted by band, a, b; CannotRun naming the file and the field. */
export function readHandRead(repoRoot: string): HandReadFile {
  const path = join(repoRoot, HAND_READ_PATH);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${HAND_READ_PATH}: cannot read (${(e as Error).message})`);
  }
  const parsed = handReadSchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
      .slice(0, 5)
      .join('; ');
    throw new CannotRun(`${HAND_READ_PATH}: ${problems}`);
  }
  const f = parsed.data;
  const pairs = [...f.pairs].sort((x, y) => cmp(x.band, y.band) || cmp(x.a, y.a) || cmp(x.b, y.b));
  return { ...f, pairs };
}

/** The hand-read pairs with a relation to expect, as known pairs: set 'hand-read', the band as label. */
export function handReadPairs(repoRoot: string): KnownPair[] {
  return readHandRead(repoRoot).pairs.flatMap((p): KnownPair[] =>
    p.expect === null
      ? []
      : [
          {
            set: 'hand-read',
            label: p.band,
            a: p.a,
            b: p.b,
            expect: [...p.expect],
            ...(p.hide ? { hide: { permit: p.hide.permit, cases: [...p.hide.cases] } } : {})
          }
        ]
  );
}

export interface BarRow {
  bar: number;
  joined: number;
  falseJoins: number;
  rightJoins: number;
}
export const BARS = [0.8, 0.85, 0.9, 0.95];
const JOINS: Relation[] = ['same', 'part', 'resumed'];

/**
 * Each bar applied to the same, part and resumed relation thresholds, the rest of `p` as it is.
 * A false join: joined, and `expect` holds none of same, part, resumed; a right join: joined, and
 * `expect` holds one of them. A pair with no judgment is not a join.
 */
export function barSweep(
  known: KnownPair[],
  answers: (k: KnownPair) => Answers | null,
  p: Policy,
  bars: number[]
): BarRow[] {
  const held = known.map((k) => ({ k, a: answers(k) }));
  return bars.map((bar) => {
    const q: Policy = {
      ...p,
      same: { ...p.same, relation: bar },
      part: { ...p.part, relation: bar },
      resumed: { ...p.resumed, relation: bar }
    };
    const row: BarRow = { bar, joined: 0, falseJoins: 0, rightJoins: 0 };
    for (const { k, a } of held) {
      if (a === null || decide(a, q).verdict !== 'joined') continue;
      row.joined++;
      if (k.expect.some((r) => JOINS.includes(r))) row.rightJoins++;
      else row.falseJoins++;
    }
    return row;
  });
}

/** The bars as a table: one row a bar. */
export function formatBars(rows: BarRow[]): string {
  const head = ['bar', 'joined', 'false joins', 'right joins'];
  const cells = rows.map((r) => [
    r.bar.toFixed(2),
    String(r.joined),
    String(r.falseJoins),
    String(r.rightJoins)
  ]);
  const all = [head, ...cells];
  const width = head.map((_, i) => Math.max(...all.map((row) => row[i].length)));
  return all
    .map((row) =>
      row
        .map((c, i) => (i === 0 ? c.padEnd(width[i]) : c.padStart(width[i])))
        .join('  ')
        .trimEnd()
    )
    .join('\n');
}

/** The state hash of a known pair (its statement hidden where it has one); null when a side is
 *  not held. */
export function knownHash(index: Index, s: Stated, k: KnownPair, q: Questions): string | null {
  if (!index.things.has(k.a) || !index.things.has(k.b)) return null;
  return stateHash(pairState(index, s, k.a, k.b, k.hide), q);
}

/** Each known pair whose two sides are held, as a pair to ask, in the known pairs' order. */
export function knownWanted(index: Index, s: Stated, known: KnownPair[], q: Questions): Wanted[] {
  const out: Wanted[] = [];
  for (const k of known) {
    const ta = index.things.get(k.a);
    const tb = index.things.get(k.b);
    if (!ta || !tb) continue;
    const state = pairState(index, s, k.a, k.b, k.hide);
    out.push({
      hash: stateHash(state, q),
      a: ta.subject,
      b: tb.subject,
      rules: [`known/${k.set}`],
      request: pairRequest(state, q),
      from: [ta.firstClaim, tb.firstClaim]
    });
  }
  return out;
}

/**
 * The worked pairs with the label `<relation>, stated` where a source states the tie between the
 * pair's two records (`pairState`'s `stated_tie.stated`, which Jev is shown), so the table tells
 * a pair Jev was shown the tie of from one it was not. Every other pair as it is; a worked pair a
 * side of which is not held keeps its label.
 */
export function labelStatedTies(known: KnownPair[], index: Index, s: Stated): KnownPair[] {
  return known.map((k) => {
    if (k.set !== 'worked' || !index.things.has(k.a) || !index.things.has(k.b)) return k;
    const tied = pairState(index, s, k.a, k.b, k.hide).stated_tie.stated;
    return tied ? { ...k, label: `${k.label}, stated` } : k;
  });
}

export interface KnownRow {
  set: string;
  label: string;
  pairs: number;
  joined: number;
  tied: number;
  turnedDown: number;
  unsettled: number;
  notAsked: number;
  agree: number;
  disagree: number;
}

const SET_ORDER = ['stated-hidden', 'refiles', 'worked', 'hand-read'];

/** For each set and label: the pairs by verdict, and how many agree with what the label allows. */
export function scoreKnown(known: KnownPair[], outcomeOf: (k: KnownPair) => Outcome): KnownRow[] {
  const rows = new Map<string, KnownRow>();
  for (const k of known) {
    const id = `${k.set}\u0000${k.label}`;
    let row = rows.get(id);
    if (!row)
      rows.set(
        id,
        (row = {
          set: k.set,
          label: k.label,
          pairs: 0,
          joined: 0,
          tied: 0,
          turnedDown: 0,
          unsettled: 0,
          notAsked: 0,
          agree: 0,
          disagree: 0
        })
      );
    const o = outcomeOf(k);
    row.pairs++;
    if (o.verdict === 'joined') row.joined++;
    else if (o.verdict === 'tied') row.tied++;
    else if (o.verdict === 'turned-down') row.turnedDown++;
    else if (o.reason === 'not asked') row.notAsked++;
    else row.unsettled++;
    if (o.relation !== null) {
      if (k.expect.includes(o.relation)) row.agree++;
      else row.disagree++;
    }
  }
  const rank = (s: string): number => {
    const i = SET_ORDER.indexOf(s);
    return i < 0 ? SET_ORDER.length : i;
  };
  return [...rows.values()].sort(
    (x, y) => rank(x.set) - rank(y.set) || cmp(x.set, y.set) || cmp(x.label, y.label)
  );
}

const HEAD = [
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

/** The table: shares of the pairs asked, the count not asked, and agree and disagree. */
export function formatKnown(rows: KnownRow[]): string {
  const cells = rows.map((r) => {
    const asked = r.pairs - r.notAsked;
    const share = (n: number): string => (asked === 0 ? '-' : `${((100 * n) / asked).toFixed(1)}%`);
    return [
      r.set,
      r.label,
      String(r.pairs),
      share(r.joined),
      share(r.tied),
      share(r.turnedDown),
      share(r.unsettled),
      String(r.notAsked),
      String(r.agree),
      String(r.disagree)
    ];
  });
  const all = [HEAD, ...cells];
  const width = HEAD.map((_, i) => Math.max(...all.map((row) => row[i].length)));
  return all
    .map((row) =>
      row
        .map((c, i) => (i < 2 ? c.padEnd(width[i]) : c.padStart(width[i])))
        .join('  ')
        .trimEnd()
    )
    .join('\n');
}

const same = (x: Outcome, y: Outcome): boolean =>
  x.verdict === y.verdict && x.relation === y.relation && x.mark === y.mark;

/** Of the pairs asked twice, how many come out otherwise the second time. */
export function repeatShare(
  first: Map<string, DerivedItem>,
  again: Map<string, DerivedItem>,
  p: Policy
): { pairs: number; differ: number } {
  let pairs = 0;
  let differ = 0;
  for (const [hash, item] of again) {
    const before = first.get(hash);
    if (!before) continue;
    pairs++;
    if (!same(decide(answersOf(before), p), decide(answersOf(item), p))) differ++;
  }
  return { pairs, differ };
}

const USAGE = 'usage: npx tsx reference/cli.ts known [import-refiles]';

/** `known`: 0 ran, 2 could not run. */
export function knownCommand(o: {
  repoRoot: string;
  dataDir: string;
  args: string[];
  out: (l: string) => void;
  err: (l: string) => void;
}): number {
  try {
    if (o.args.length > 1 || (o.args.length === 1 && o.args[0] !== 'import-refiles'))
      throw new CannotRun(`known does not take ${o.args.join(' ')}\n${USAGE}`);
    readEvidenceManifest(o.dataDir);
    if (o.args[0] === 'import-refiles') {
      const index = buildIndex(claimsBeforeSpace(o.dataDir), readLots(o.dataDir));
      let bytes: Buffer;
      try {
        bytes = readFileSync(join(o.repoRoot, REFILES_SOURCE));
      } catch (e) {
        throw new CannotRun(`${REFILES_SOURCE}: cannot read (${(e as Error).message})`);
      }
      let entries: unknown;
      try {
        entries = JSON.parse(bytes.toString('utf8'));
      } catch (e) {
        throw new CannotRun(`${REFILES_SOURCE}: not JSON (${(e as Error).message})`);
      }
      const f = importRefiles(entries, index, sha256(bytes));
      writeJson(join(o.repoRoot, REFILES_PATH), f);
      o.out(
        `refiles ${f.pairs.length + f.unmatched.length} matched ${f.pairs.length} unmatched ${f.unmatched.length}`
      );
      return 0;
    }
    const index = groupIndex(o.dataDir, spaceMembers(o.repoRoot, o.dataDir));
    const q = readQuestions(o.repoRoot);
    const policy = readPolicy(o.repoRoot);
    const rules = readCandidateRules(o.repoRoot);
    const s = stated(index);
    const cases = readWorked(o.repoRoot);
    const known = [
      ...statedHidden(index, s, rules.statedHiddenSample),
      ...refilePairs(o.repoRoot),
      ...workedPairs(cases),
      ...handReadPairs(o.repoRoot)
    ];
    const have = readJudgments(o.dataDir);
    const answersFor = (k: KnownPair): Answers | null => {
      const hash = knownHash(index, s, k, q);
      const item = hash === null ? undefined : have.get(hash);
      return item ? answersOf(item) : null;
    };
    const outcomeOf = (k: KnownPair): Outcome => decide(answersFor(k), policy);
    const rows = scoreKnown(labelStatedTies(known, index, s), outcomeOf);
    for (const line of formatKnown(rows).split('\n')) o.out(line);
    const hand = readHandRead(o.repoRoot).pairs;
    if (hand.length > 0) {
      const unscored = hand.filter((p) => p.expect === null);
      const n = (r: Reading): number => unscored.filter((p) => p.read === r).length;
      o.out(
        `hand-read not scored ${unscored.length} (THIN ${n('THIN')}, UNSURE ${n('UNSURE')}, WRONG with no relation ${n('WRONG')})`
      );
      const bars = barSweep(handReadPairs(o.repoRoot), answersFor, policy, BARS);
      for (const line of formatBars(bars).split('\n')) o.out(line);
    }
    const marks = readCheckMarks(o.repoRoot);
    if (marks.length > 0) {
      const checks = readChecks(o.dataDir);
      const { findings } = readFindings(o.repoRoot);
      const { standings } = findingRulings({ findings, checks, index, q, policy });
      const score = scoreMarks({
        marks,
        findings,
        standings,
        checks,
        policy,
        now: currentCheck(index, q),
        held: (k) => index.things.has(k)
      });
      for (const line of formatMarks(score).split('\n')) o.out(line);
    }
    const records = [...new Set(cases.flatMap((c) => c.records.map(thingKey)))].sort(cmp);
    const notHeld = records.filter((k) => !index.things.has(k));
    const relations = cases.reduce((n, c) => n + c.relations.length, 0);
    o.out(`worked cases ${cases.length} relations ${relations} records not held ${notHeld.length}`);
    for (const k of notHeld) o.out(`  not held: ${k}`);
    if (existsSync(join(o.dataDir, 'repeats'))) {
      const r = repeatShare(have, readRepeats(o.dataDir), policy);
      const share = r.pairs === 0 ? '-' : `${((100 * r.differ) / r.pairs).toFixed(1)}%`;
      o.out(`repeats ${r.pairs} differ ${r.differ} (${share})`);
    }
    return 0;
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
