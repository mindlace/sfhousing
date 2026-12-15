import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { canonicalJson } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject, When } from '../lib/claim';
import {
  readBuckets,
  readJson,
  writeBuckets,
  writeJson,
  yearOf,
  type FileEntry
} from '../lib/store';
import type { JevAnswer } from '../group/jev';
import type { JevRequest, Question } from '../group/questions';
import { pairState, type RecordView, type Tied } from '../group/state';
import type { Stated } from '../group/stated';
import type { Index } from '../group/things';
import { historyKindOf, type HeldClaim, type ThingClaims } from './gather';
import type { HistoryKind } from './kinds';
import type { NotHomesTable } from './rules';

export interface FigureAsked {
  /** The sources that give it, sorted, joined with ', '. */
  source: string;
  figure: string;
  value: number;
  /** The claims that give it, sorted. */
  claims: string[];
}
/** One claim that gives a figure value: where, of what event, and on which day or year. */
export interface GivenBy {
  source: string;
  event: string;
  when: When | null;
}
export interface FigureValue {
  value: number;
  claims: GivenBy[];
}
export interface NotHomesState {
  /** What the fields of the state are, once for the request. */
  guide: string;
  /** The kind the history gives the thing. */
  kind_in_history: HistoryKind;
  record: RecordView;
  /** For each homes figure the thing's claims give: every distinct value, with its claims. */
  figure_values: Record<string, FigureValue[]>;
  with: Tied[];
}
export interface NotHomesWanted {
  thing: string;
  subject: Subject;
  hash: string;
  request: JevRequest;
  /** Question name figure_1 ... figure_n, in (source, figure, value) order. */
  asked: FigureAsked[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const whenText = (w: When | null): string =>
  w === null ? 'no day' : 'day' in w ? w.day : String(w.year);
const givenBy = (c: HeldClaim): GivenBy => ({ source: c.source, event: c.event, when: c.when });
const givenCmp = (x: GivenBy, y: GivenBy): number =>
  cmp(x.source, y.source) || cmp(x.event, y.event) || cmp(whenText(x.when), whenText(y.when));

/** Every distinct value of each homes figure the claims give, with the claims that give it. */
function figureValuesOf(t: ThingClaims, table: NotHomesTable): Record<string, FigureValue[]> {
  const names = new Set(table.homesFigures);
  const byFigure = new Map<string, Map<number, GivenBy[]>>();
  for (const c of t.claims)
    for (const [figure, value] of Object.entries(c.figures)) {
      if (!names.has(figure)) continue;
      const values = byFigure.get(figure) ?? new Map<number, GivenBy[]>();
      byFigure.set(figure, values);
      values.set(value, [...(values.get(value) ?? []), givenBy(c)]);
    }
  const out: Record<string, FigureValue[]> = {};
  for (const figure of [...byFigure.keys()].sort(cmp))
    out[figure] = [...byFigure.get(figure)!]
      .map(([value, claims]) => ({ value, claims: claims.sort(givenCmp) }))
      .sort((x, y) => x.value - y.value);
  return out;
}

/**
 * The state: the guide to its fields, the kind the history gives the thing, the thing's record
 * view, every distinct value of its homes figures with the claims that give it (the record view
 * keeps only the largest per source) and every record a source ties to it, built as the ties of
 * one side of a pair are (Planning projects first, then by homes).
 */
export function notHomesState(index: Index, t: ThingClaims, table: NotHomesTable): NotHomesState {
  const side = pairState(index, undefined as unknown as Stated, t.key, t.key).earlier;
  const { with: tied, ...record } = side;
  return {
    guide: table.guide,
    kind_in_history: historyKindOf(t),
    record,
    figure_values: figureValuesOf(t, table),
    with: tied
  };
}

/** sha256 hex of canonicalJson({ model, version, state, questions }). */
export function notHomesHash(
  state: NotHomesState,
  questions: Record<string, Question>,
  table: NotHomesTable
): string {
  return createHash('sha256')
    .update(canonicalJson({ model: table.model, version: table.version, state, questions }))
    .digest('hex');
}

interface Asked extends FigureAsked {
  given: { source: string; event: string; when: When | null; value: number }[];
}

/**
 * The distinct non-zero homes figures of a thing's claims, with the claims that give each. A
 * figure of 0 counts no dwellings and is not asked: `zero` counts the distinct ones.
 */
function askedOf(t: ThingClaims, table: NotHomesTable): { asked: Asked[]; zero: number } {
  const names = new Set(table.homesFigures);
  const groups = new Map<
    string,
    { figure: string; value: number; sources: Set<string>; claims: HeldClaim[] }
  >();
  let zero = 0;
  for (const c of t.claims) {
    for (const [figure, value] of Object.entries(c.figures)) {
      if (!names.has(figure)) continue;
      const k = `${figure}\u0000${value}`;
      let g = groups.get(k);
      if (!g) {
        groups.set(k, (g = { figure, value, sources: new Set(), claims: [] }));
        if (value === 0) zero++;
      }
      g.sources.add(c.source);
      g.claims.push(c);
    }
  }
  const asked = [...groups.values()]
    .filter((g) => g.value !== 0)
    .map((g) => ({
      source: [...g.sources].sort(cmp).join(', '),
      figure: g.figure,
      value: g.value,
      claims: g.claims.map((c) => c.id).sort(cmp),
      given: g.claims.map((c) => ({ ...givenBy(c), value: g.value })).sort((x, y) => givenCmp(x, y))
    }))
    .sort((x, y) => cmp(x.source, y.source) || cmp(x.figure, y.figure) || x.value - y.value);
  return { asked, zero };
}

/** The distinct zero-valued homes figures, over all things, that are never asked. */
export function zeroFiguresNotAsked(
  things: Map<string, ThingClaims>,
  table: NotHomesTable
): number {
  let n = 0;
  for (const t of things.values()) n += askedOf(t, table).zero;
  return n;
}

function questionOf(a: Asked, table: NotHomesTable): Question {
  const meaning = table.meanings[a.figure];
  const claims = a.given
    .map((g) => `${g.source} ${g.event} ${whenText(g.when)} ${g.value}`)
    .join('; ');
  const instructions = table.instructions
    .replaceAll('{source}', a.source)
    .replaceAll('{figure}', a.figure)
    .replaceAll('{meaning}', meaning)
    .replaceAll('{value}', String(a.value))
    .replaceAll('{claims}', claims);
  return { type: 'noul', instructions };
}

/** Every thing with at least one homes figure, of any kind (unresolved ones too), one request each. */
export function notHomesWanted(
  index: Index,
  things: Map<string, ThingClaims>,
  table: NotHomesTable,
  /** Receives the count of distinct zero-valued figures not asked, from the same pass. */
  zeroCount?: { n: number }
): NotHomesWanted[] {
  const out: NotHomesWanted[] = [];
  for (const key of [...things.keys()].sort(cmp)) {
    const t = things.get(key)!;
    const { asked: withGiven, zero } = askedOf(t, table);
    if (zeroCount) zeroCount.n += zero;
    if (withGiven.length === 0) continue;
    const asked: FigureAsked[] = withGiven.map(({ given: _given, ...a }) => a);
    const questions: Record<string, Question> = {};
    withGiven.forEach((a, i) => (questions[`figure_${i + 1}`] = questionOf(a, table)));
    const state = notHomesState(index, t, table);
    out.push({
      thing: key,
      subject: t.subject,
      hash: notHomesHash(state, questions, table),
      request: { model: table.model, state, questions },
      asked
    });
  }
  return out;
}

/** One item per question: the chance that the figure counts dwellings, from the claims giving it. */
export function notHomesItems(
  w: NotHomesWanted,
  answers: Record<string, JevAnswer>,
  table: NotHomesTable,
  day: string,
  long: boolean
): DerivedItem[] {
  return w.asked.map((a, i) => {
    const answer = answers[`figure_${i + 1}`];
    if (answer?.type !== 'noul') throw new Error(`notHomesItems: figure_${i + 1} is not answered`);
    return {
      id: `not-homes#${w.hash.slice(0, 16)}:${i + 1}`,
      origin: 'derived',
      about: { type: w.subject.type, id: w.subject.id },
      event: 'judgment',
      when: { day },
      rawWhen: null,
      implausible: null,
      figures: { dwellings: answer.noul, value: a.value },
      values: {
        state: w.hash,
        model: table.model,
        version: String(table.version),
        source: a.source,
        figure: a.figure,
        ...(long ? { long: 'true' } : {})
      },
      link: null,
      rule: { id: 'history/not-homes', version: table.version },
      from: [...a.claims]
    };
  });
}

interface Manifest {
  form: 1;
  files: FileEntry[];
}
const dirOf = (dataDir: string): string => join(dataDir, 'not-homes');
const MANIFEST = 'manifest.json';
const numberOf = (item: DerivedItem): number => Number(item.id.slice(item.id.lastIndexOf(':') + 1));

/** The stored answers by `values.state`, each thing's items in question order; empty when none. */
export function readNotHomes(dataDir: string): Map<string, DerivedItem[]> {
  const dir = dirOf(dataDir);
  const m = readJson<Manifest>(join(dir, MANIFEST));
  const out = new Map<string, DerivedItem[]>();
  if (!m) return out;
  for (const e of readBuckets(dir, m.files)) {
    const i = e as DerivedItem;
    const list = out.get(i.values.state);
    if (list) list.push(i);
    else out.set(i.values.state, [i]);
  }
  for (const list of out.values()) list.sort((a, b) => numberOf(a) - numberOf(b));
  return out;
}

/** Writes `<dataDir>/not-homes/`: a bucket a year of the thing's id and the manifest. */
export function writeNotHomes(dataDir: string, items: DerivedItem[]): void {
  const dir = dirOf(dataDir);
  const buckets = new Map<string, DerivedItem[]>();
  for (const i of items) {
    const b = yearOf(i.about.id);
    const list = buckets.get(b);
    if (list) list.push(i);
    else buckets.set(b, [i]);
  }
  const before = readJson<Manifest>(join(dir, MANIFEST))?.files ?? [];
  const files = writeBuckets(dir, buckets, before);
  writeJson(join(dir, MANIFEST), { form: 1, files } satisfies Manifest);
}

/** Whether an answer is at or below 1 - bar, compared in millionths so 0.1 is at 0.9. */
export const atOrBelow = (dwellings: number, bar: number): boolean =>
  Math.round(dwellings * 1e6) <= Math.round((1 - bar) * 1e6);

/** The asked figure an item answers. */
function askedBy(w: NotHomesWanted, item: DerivedItem): FigureAsked | undefined {
  return w.asked.find(
    (a) =>
      a.source === item.values.source &&
      a.figure === item.values.figure &&
      a.value === item.figures.value
  );
}

/**
 * By claim id, the figure names left out at the table's bar (none while bar is null), and the
 * things with no answer to their current request. The leave-out is of a figure of a claim: a
 * claim's other figures are judged by their own answers.
 */
export function leftOutFigures(
  wanted: NotHomesWanted[],
  answers: Map<string, DerivedItem[]>,
  table: NotHomesTable
): { leftOut: Map<string, Set<string>>; notAsked: number; asked: number } {
  const leftOut = new Map<string, Set<string>>();
  let notAsked = 0;
  let asked = 0;
  for (const w of wanted) {
    const items = answers.get(w.hash);
    if (!items) {
      notAsked++;
      continue;
    }
    asked++;
    if (table.bar === null) continue;
    for (const item of items) {
      if (!atOrBelow(item.figures.dwellings, table.bar)) continue;
      for (const id of askedBy(w, item)?.claims ?? []) {
        const names = leftOut.get(id) ?? new Set<string>();
        names.add(item.values.figure);
        leftOut.set(id, names);
      }
    }
  }
  return { leftOut, notAsked, asked };
}

export const NOT_HOMES_BARS = [0.8, 0.85, 0.9, 0.95];

export interface HandReadFigure {
  thing: string;
  source: string;
  figure: string;
  value: number;
  reading: 'homes' | 'not-homes' | 'unsure';
  why: string;
  band: string;
}
const HAND_READ_PATH = 'reference/known/not-homes.json';
const handReadSchema = z.strictObject({
  figures: z.array(
    z.strictObject({
      thing: z.string().min(1),
      source: z.string().min(1),
      figure: z.string().min(1),
      value: z.number(),
      reading: z.enum(['homes', 'not-homes', 'unsure']),
      why: z.string().min(1),
      band: z.string().min(1)
    })
  )
});

/** The hand-read figures (`reference/known/not-homes.json`); none while the file is absent. */
export function readHandReadNotHomes(repoRoot: string): HandReadFigure[] {
  const path = join(repoRoot, HAND_READ_PATH);
  if (!existsSync(path)) return [];
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${HAND_READ_PATH}: not JSON (${(e as Error).message})`);
  }
  const parsed = handReadSchema.safeParse(json);
  if (!parsed.success)
    throw new CannotRun(
      `${HAND_READ_PATH}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`
    );
  return parsed.data.figures;
}

export interface NotHomesBarRow {
  bar: number;
  leftOut: number;
  handHomesLeftOut: number;
  handNotHomesLeftOut: number;
  handNotHomesKept: number;
}

const sourceSet = (source: string): string =>
  source
    .split(',')
    .map((x) => x.trim())
    .sort(cmp)
    .join(', ');
const keyOf = (thing: string, source: string, figure: string, value: number): string =>
  [thing, sourceSet(source), figure, value].join('\u0000');

/** What each answered figure's chance of dwellings is, by (thing, set of sources, figure, value). */
function answeredFigures(
  answers: Map<string, DerivedItem[]>,
  wanted: NotHomesWanted[]
): { byKey: Map<string, number>; all: number[] } {
  const byKey = new Map<string, number>();
  const all: number[] = [];
  for (const w of wanted)
    for (const item of answers.get(w.hash) ?? []) {
      const dwellings = item.figures.dwellings;
      all.push(dwellings);
      const a = askedBy(w, item);
      if (a) byKey.set(keyOf(w.thing, a.source, a.figure, a.value), dwellings);
    }
  return { byKey, all };
}

/** The hand-read figures that match no asked figure with an answer: never counted as kept. */
export function unmatchedHandRead(
  cases: HandReadFigure[],
  answers: Map<string, DerivedItem[]>,
  wanted: NotHomesWanted[]
): HandReadFigure[] {
  const { byKey } = answeredFigures(answers, wanted);
  return cases.filter((c) => !byKey.has(keyOf(c.thing, c.source, c.figure, c.value)));
}

/** What each bar leaves out, and how the matched hand-read figures fare at it. */
export function notHomesBars(
  cases: HandReadFigure[],
  answers: Map<string, DerivedItem[]>,
  wanted: NotHomesWanted[]
): NotHomesBarRow[] {
  const { byKey, all } = answeredFigures(answers, wanted);
  return NOT_HOMES_BARS.map((bar) => {
    const row: NotHomesBarRow = {
      bar,
      leftOut: all.filter((d) => atOrBelow(d, bar)).length,
      handHomesLeftOut: 0,
      handNotHomesLeftOut: 0,
      handNotHomesKept: 0
    };
    for (const c of cases) {
      const d = byKey.get(keyOf(c.thing, c.source, c.figure, c.value));
      if (d === undefined) continue;
      const out = atOrBelow(d, bar);
      if (c.reading === 'homes' && out) row.handHomesLeftOut++;
      else if (c.reading === 'not-homes') {
        if (out) row.handNotHomesLeftOut++;
        else row.handNotHomesKept++;
      }
    }
    return row;
  });
}

/** The lowest bar with handHomesLeftOut 0; null when none. */
export function chosenBar(rows: NotHomesBarRow[]): number | null {
  const ok = rows.filter((r) => r.handHomesLeftOut === 0).map((r) => r.bar);
  return ok.length === 0 ? null : Math.min(...ok);
}
