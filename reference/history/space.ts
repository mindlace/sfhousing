import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { canonicalJson } from '../../pipeline/lib/lock';
import type { DerivedItem, Subject } from '../lib/claim';
import { SPACE_SOURCES } from '../lib/evidence';
import { USE_HOLDS, USES, type Use } from '../lib/uses';
import type { JevAnswer } from '../group/jev';
import type { Question } from '../group/questions';
import { pairState, recordView, type RecordView, type Tied } from '../group/state';
import type { Stated } from '../group/stated';
import type { Index } from '../group/things';
import { judgmentHash, readAnswerFolder, writeAnswerFolder, type AskJob } from './answer-folder';
import { sweepBars, unsureFromOf, type BarCase, type BarRow } from './bars';
import { historyKindOf, type HeldClaim, type ThingClaims } from './gather';
import { readHandFile } from './hand-file';
import { PERMIT_DESK_SOURCES } from './kinds';
import { atOrAbove } from './new-structure';
import type { SpaceTable } from './rules';
import { GARAGE_ONLY } from './space-values';

/**
 * What a permit does to floor area and use: the permits asked, the request, the stored answers,
 * the readings under the bars, the hand-read cases and the bars swept against them.
 */

export const SPACE_QUESTIONS = [
  'adds_floor_area',
  'removes_floor_area',
  'changes_use',
  'homes_from_garage'
] as const;
export type SpaceQuestion = (typeof SPACE_QUESTIONS)[number];

/** What a permit's form states of one thing, before the work and after it. */
type Sides<T> = [T | null, T | null];
export interface FormSides {
  use: Sides<string>;
  occupancy: Sides<string>;
  stories: Sides<number>;
  homes: Sides<number>;
}
export interface SpaceState {
  /** What the fields of the state are, once for the request. */
  guide: string;
  record: RecordView;
  /** Each distinct set of the form's own fields, before and after, as written. */
  form: FormSides[];
  /**
   * The permits on the record's lots today that its descriptions name, by key. One tied to the
   * permit is in `with` alone.
   */
  same_lots: RecordView[];
  with: Tied[];
}
/** What is asked: an alteration's four questions and both sides' uses, a new building's uses
 *  after the work, a demolished one's before it. */
export type SpaceAsks = 'change' | 'building' | 'demolition';
export interface SpaceWanted extends AskJob {
  subject: Subject;
  asks: SpaceAsks;
  /** Some source but those of floor area and use holds it. */
  held: boolean;
  /** The form's stories differ before and after. */
  storiesChange: boolean;
  /** The claims that carry the form and the descriptions, sorted: what the answer rests on. */
  claims: string[];
}

const USE_SOURCE = 'datasf-permits-use';
const RULE_ID = 'history/space';
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isUseRow = (c: HeldClaim): boolean => c.source === USE_SOURCE && c.field === 'proposed_use';
/** The permit desk's own row claim, whichever source holds it: the stories and homes. */
const isDeskRow = (c: HeldClaim): boolean =>
  c.field === 'status_date' && (c.source === USE_SOURCE || PERMIT_DESK_SOURCES.includes(c.source));

/**
 * The form's distinct sets. A row of the extract gives the uses, the occupancy and the stories
 * before; the stories after and the homes are on the permit desk's row, the extract's own for a
 * permit nothing else held. A permit's rows agree but for a handful in 157,000, so the desk's
 * distinct sets are each set beside every use row.
 */
export function formOf(t: ThingClaims): FormSides[] {
  const uses = t.claims.filter(isUseRow);
  const desk = t.claims.filter(isDeskRow);
  const ownRow = (c: HeldClaim): string => c.id.slice(0, c.id.lastIndexOf(':'));
  const out = new Map<string, FormSides>();
  const add = (use: HeldClaim | null, row: HeldClaim | null): void => {
    const sides: FormSides = {
      use: [use?.values.existingUse ?? null, use?.values.proposedUse ?? null],
      occupancy: [use?.values.existingOccupancy ?? null, use?.values.proposedOccupancy ?? null],
      stories: [use?.figures.existingStories ?? null, row?.figures.stories ?? null],
      homes: [row?.figures.existingHomes ?? null, row?.figures.proposedHomes ?? null]
    };
    out.set(JSON.stringify(sides), sides);
  };
  for (const use of uses.length > 0 ? uses : [null]) {
    const own = use && desk.find((c) => c.source === USE_SOURCE && ownRow(c) === ownRow(use));
    for (const row of own ? [own] : desk.length > 0 ? desk : [null]) add(use, row);
  }
  return [...out].sort(([a], [b]) => cmp(a, b)).map(([, sides]) => sides);
}

/** A record as a request shows it, with its view's hash. */
interface Shown {
  view: RecordView;
  hash: string;
}
const shownOf = (view: RecordView): Shown => ({
  view,
  hash: createHash('sha256').update(canonicalJson(view)).digest('hex')
});

/** The parts of a permit's number, however they are set apart. */
const numberOf = (...parts: string[]): string =>
  `(?<!\\d)${parts.join('[\\s\\-./:#_,]{0,3}')}(?!\\d)`;
/** Year, month, day and four digits. */
const NEW_NUMBER = numberOf('((?:19|20)\\d\\d)', '(\\d\\d)', '(\\d\\d)', '(\\d{4})');
/** The first weeks of 2000 gave three. */
const EARLY_NUMBER = numberOf('(2000)', '(0[12])', '(\\d\\d)', '(\\d{3})');
/** A number of before 2000: seven digits, a site permit's with an S and perhaps a revision. */
const OLD_NUMBER = /(?<!\d)(\d{7})(?:\s?[/-]?\s?(s)\d{0,2}\b)?(?!\d)/.source;
const CITED = new RegExp([NEW_NUMBER, EARLY_NUMBER, OLD_NUMBER].join('|'), 'gi');

/** The ids of the permits the texts name, in the order written; an S gives both spellings. */
export function citedPermits(texts: string[]): Set<string> {
  const out = new Set<string>();
  for (const text of texts)
    for (const m of text.matchAll(CITED)) {
      const [seven, siteS] = m.slice(9);
      if (seven === undefined) out.add(m.slice(1, 9).join(''));
      else {
        out.add(seven);
        if (siteS) out.add(`${seven}S`);
      }
    }
  return out;
}

/** A use as a question names it: `retail (shops, restaurants, bars, gyms, personal services)`. */
const useText = (use: Use): string =>
  `${use} (${USE_HOLDS[use][0].toLowerCase()}${USE_HOLDS[use].slice(1)})`;

function questionsOf(asks: SpaceAsks, table: SpaceTable): Record<string, Question> {
  const out: Record<string, Question> = {};
  if (asks === 'change') {
    const listed = USES.map(useText).join('; ');
    for (const name of SPACE_QUESTIONS) {
      const { instructions, false: no } = table.questions[name];
      // The service takes a noul's criteria too; the pair questions' type has none.
      const noul = {
        type: 'noul' as const,
        instructions: instructions.replaceAll('{uses}', () => listed),
        ...(no === undefined ? {} : { criteria: { false: no } })
      };
      out[name] = noul;
    }
  }
  const sides = { change: ['before', 'after'], building: ['after'], demolition: ['before'] }[asks];
  for (const side of sides as ('before' | 'after')[])
    for (const use of USES)
      out[`${side}_${use}`] = {
        type: 'noul',
        instructions: table.uses[side].replaceAll('{use}', () => useText(use))
      };
  return out;
}

function asksOf(t: ThingClaims): SpaceAsks | null {
  if (t.subject.type !== 'permit') return null;
  const kind = historyKindOf(t);
  if (kind === 'building' || kind === 'demolition') return kind;
  const altered = t.claims.some((c) => ['3', '8'].includes(c.values.permitType));
  return altered && t.claims.some(isUseRow) ? 'change' : null;
}

/**
 * One request for each permit of type 3 or 8 the extract holds, each new building's and each
 * demolition's, in key order. `held` names the things some other source holds.
 *
 * The hash is of the state with each record in place of its view's own hash, so that a lot's
 * records are read once and not again for every permit on the lot.
 */
export function spaceWanted(
  all: { index: Index; things: Map<string, ThingClaims> },
  held: ReadonlySet<string>,
  table: SpaceTable
): SpaceWanted[] {
  const { index, things } = all;
  const views = new Map<string, Shown>();
  const viewOf = (key: string): Shown => {
    let v = views.get(key);
    if (!v) views.set(key, (v = shownOf(recordView(index.things.get(key)!))));
    return v;
  };
  const questions = {
    change: questionsOf('change', table),
    building: questionsOf('building', table),
    demolition: questionsOf('demolition', table)
  };
  const out: SpaceWanted[] = [];
  for (const key of [...things.keys()].sort(cmp)) {
    const t = things.get(key)!;
    const asks = asksOf(t);
    if (asks === null) continue;
    const tied = pairState(index, undefined as unknown as Stated, key, key).earlier.with;
    const isTied = new Set(tied.map((x) => `${x.kind}:${x.id}`));
    const keys = new Set<string>();
    for (const site of index.things.get(key)!.sites)
      for (const k of index.bySite.get(site) ?? []) if (k !== key) keys.add(k);
    const record = viewOf(key);
    const cited = citedPermits(record.view.descriptions.map((d) => d.text));
    const named = [...keys]
      .filter((k) => cited.has(k.replace(/^permit:/, '')) && !isTied.has(k))
      .sort(cmp)
      .map(viewOf);

    const shown = { guide: table.guide, form: formOf(t), with: tied };
    const state: SpaceState = {
      ...shown,
      record: record.view,
      same_lots: named.map((o) => o.view)
    };
    const carries = t.claims.filter(
      (c) => isUseRow(c) || isDeskRow(c) || c.description !== undefined
    );
    out.push({
      thing: key,
      subject: t.subject,
      hash: judgmentHash(
        table,
        { ...shown, record: record.hash, same_lots: named.map((o) => o.hash) },
        questions[asks]
      ),
      request: { model: table.model, state, questions: questions[asks] },
      asks,
      held: held.has(key),
      storiesChange: shown.form.some(
        ({ stories: [before, after] }) => before !== null && after !== null && before !== after
      ),
      claims: (carries.length > 0 ? carries : t.claims).map((c) => c.id)
    });
  }
  return out;
}

/** The things some source but those of floor area and use makes a claim about. */
export function heldBefore(things: Map<string, ThingClaims>): Set<string> {
  const held = [...things.values()].filter((t) =>
    t.claims.some((c) => !SPACE_SOURCES.includes(c.source))
  );
  return new Set(held.map((t) => t.key));
}

/** One item, `space#<permit>`: the chance of a yes to each question asked. */
export function spaceItem(
  w: SpaceWanted,
  answers: Record<string, JevAnswer>,
  table: SpaceTable,
  today: string,
  long: boolean
): DerivedItem {
  const figures: Record<string, number> = {};
  for (const name of Object.keys(w.request.questions)) {
    const a = answers[name];
    if (a?.type !== 'noul') throw new Error(`spaceItem: ${w.thing} ${name} is not answered`);
    figures[name] = a.noul;
  }
  return {
    id: `space#${w.thing}`,
    origin: 'derived',
    about: { type: w.subject.type, id: w.subject.id },
    event: 'judgment',
    when: { day: today },
    rawWhen: null,
    implausible: null,
    figures,
    values: {
      state: w.hash,
      model: table.model,
      version: String(table.version),
      stories: w.storiesChange ? 'change' : 'same',
      ...(long ? { long: 'true' } : {})
    },
    link: null,
    rule: { id: RULE_ID, version: table.version },
    from: [...w.claims]
  };
}

/** The uses whose end shows no change of use where a garage or storage becomes homes. */
const HOME_OR_ITS_STORAGE: ReadonlySet<Use> = new Set(['housing', 'industrial']);
const anotherUseGoes = (before: Use[], after: Use[]): boolean =>
  before.some((u) => !HOME_OR_ITS_STORAGE.has(u) && !after.includes(u));

export type Judged = 'yes' | 'no' | 'unsure';
export interface SpaceJudgment {
  judged: Judged;
  chance: number | null;
  by: 'hand-read' | 'bar' | 'rule';
  /** Why the rule judges so; only by the rule. */
  why?: string;
}
export interface SpaceReading {
  thing: string;
  /** The answer's id; null with no stored answer. */
  answer: string | null;
  /** The four questions of an alteration; none for a new building or a demolition. */
  changes: Partial<Record<SpaceQuestion, SpaceJudgment>>;
  /** In the order of `USES`; empty for a side that is not asked. */
  usesBefore: Use[];
  usesAfter: Use[];
}

/**
 * Each wanted permit's reading: a hand reading of yes or no, else the answer at the table's bars.
 * At or above a question's bar is yes, from `unsureFrom` up to it is unsure and under that is no;
 * with a null bar or no answer it is unsure. A use is held at or above `useBar`, none while that
 * is null; a hand-read permit's uses are the reader's, as written, but for a side the reader could
 * not tell.
 *
 * A permit that makes homes from a garage, and whose change of use the bar calls yes or unsure,
 * changes none unless its uses before the work hold one other than housing and industrial that
 * those after it do not:
 * Jev takes a garage or storage for a use, and answers a home's storage as industrial. Not read
 * while `useBar` is null.
 */
export function spaceReadings(o: {
  wanted: SpaceWanted[];
  answers: Map<string, DerivedItem>;
  table: SpaceTable;
  hand: HandReadSpace[];
}): Map<string, SpaceReading> {
  const { bars, unsureFrom, useBar } = o.table;
  const byThing = new Map(o.hand.map((c) => [c.thing, c]));
  const out = new Map<string, SpaceReading>();
  for (const w of o.wanted) {
    const item = o.answers.get(w.hash);
    const read = byThing.get(w.thing);
    const changes: SpaceReading['changes'] = {};
    if (w.asks === 'change')
      for (const q of SPACE_QUESTIONS) {
        const chance = item?.figures[q] ?? null;
        const bar = bars[q];
        const from = unsureFrom[q];
        if (read && read[q] !== 'unsure') changes[q] = { judged: read[q], chance, by: 'hand-read' };
        else if (chance === null || bar === null || from === null)
          changes[q] = { judged: 'unsure', chance, by: 'bar' };
        else {
          const judged = atOrAbove(chance, bar) ? 'yes' : atOrAbove(chance, from) ? 'unsure' : 'no';
          changes[q] = { judged, chance, by: 'bar' };
        }
      }
    const usesOf = (side: 'before' | 'after', byHand: Use[] | null | undefined): Use[] =>
      USES.filter((u) => {
        const name = `${side}_${u}`;
        if (!(name in w.request.questions)) return false;
        if (byHand) return byHand.includes(u);
        return useBar !== null && item !== undefined && atOrAbove(item.figures[name], useBar);
      });
    const usesBefore = usesOf('before', read?.usesBefore);
    const usesAfter = usesOf('after', read?.usesAfter);
    const change = changes.changes_use;
    if (
      useBar !== null &&
      change?.by === 'bar' &&
      change.judged !== 'no' &&
      change.chance !== null &&
      bars.changes_use !== null &&
      changes.homes_from_garage?.judged === 'yes' &&
      !anotherUseGoes(usesBefore, usesAfter)
    )
      changes.changes_use = { ...change, judged: 'no', by: 'rule', why: GARAGE_ONLY };
    out.set(w.thing, { thing: w.thing, answer: item?.id ?? null, changes, usesBefore, usesAfter });
  }
  return out;
}

/** Adds or removes floor area, changes use, or makes homes from a garage: judged yes. */
export function admitted(r: SpaceReading): boolean {
  return SPACE_QUESTIONS.some((q) => r.changes[q]?.judged === 'yes');
}

const dirOf = (dataDir: string): string => join(dataDir, 'space');

/** The stored answers by `values.state`; empty while the folder or its manifest is absent. */
export function readSpace(dataDir: string): Map<string, DerivedItem> {
  return new Map(readAnswerFolder(dirOf(dataDir)).map((i) => [i.values.state, i]));
}

/** Writes `<dataDir>/space/`: a bucket a year of the permit's id and the manifest. */
export function writeSpace(dataDir: string, items: DerivedItem[]): void {
  writeAnswerFolder(dirOf(dataDir), items);
}

export interface HandReadSpace {
  thing: string;
  why: string;
  adds_floor_area: Judged;
  removes_floor_area: Judged;
  changes_use: Judged;
  homes_from_garage: Judged;
  /** The uses held on each side: none of the seven when empty, null when not known. */
  usesBefore: Use[] | null;
  usesAfter: Use[] | null;
  /** Square feet the change covers, as a source states them; null when none does. */
  squareFeet: number | null;
  /**
   * Each question it was drawn for, the band of that question's chances it was drawn from, how many
   * are in the band and how many were drawn; empty for one picked by hand, which moves no bar.
   */
  drawn: { question: string; low: number; high: number; of: number; taken: number }[];
}
export const HAND_READ_SPACE_PATH = 'reference/known/space.json';
/** What the uses are swept under, beside the four questions. */
export const USES_QUESTION = 'uses';

const judged = z.enum(['yes', 'no', 'unsure']);
const count = z.number().int().positive();
const uses = z.array(z.enum(USES)).nullable();
const handReadSchema = z.strictObject({
  thing: z.string().min(1),
  why: z.string().min(1),
  adds_floor_area: judged,
  removes_floor_area: judged,
  changes_use: judged,
  homes_from_garage: judged,
  usesBefore: uses,
  usesAfter: uses,
  squareFeet: z.number().positive().nullable(),
  drawn: z
    .array(
      z.strictObject({
        question: z.enum([...SPACE_QUESTIONS, USES_QUESTION]),
        low: z.number().min(0).max(1),
        high: z.number().min(0).max(1),
        of: count,
        taken: count
      })
    )
    .refine((d) => new Set(d.map((x) => x.question)).size === d.length, 'twice for one question')
});

/** The hand-read permits (`reference/known/space.json`); none while it is absent. */
export function readHandReadSpace(repoRoot: string): HandReadSpace[] {
  return readHandFile(repoRoot, HAND_READ_SPACE_PATH, 'permits', handReadSchema, (c) => c.thing);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The hand-read cases of a question, or every use of both sides of each (`uses`), that are answered
 * and read yes or no; a side the reader could not tell gives none. A case weighs its band's
 * `of / taken` times its square feet; where no source states them, the median of the stated ones in
 * its class (homes or not, stories changed or not), of them all where its class has none, and 1
 * where nothing is stated. A case weighs only on the questions it was drawn for, since only there
 * does it stand for a known number of permits. For its uses a new building or a demolition is drawn
 * apart (`uses`); an alteration's count by its draw for `adds_floor_area`, whose bands hold every
 * alteration once. One no band drew weighs on none: it decides its own permit, and its size counts
 * in the medians.
 *
 * A permit that the garage rule calls no change of use (`spaceReadings`) is at no chance of one, so
 * that the bar of `changes_use` is chosen with the rule in force. It is read here of the answers
 * alone: a case stands for others that no reader saw.
 */
function weighed(
  question: string,
  hand: HandReadSpace[],
  answers: Map<string, DerivedItem>,
  table: SpaceTable
): BarCase[] {
  const garageBar = table.bars.homes_from_garage;
  const isGarageAlone = ({ figures }: DerivedItem): boolean => {
    if (table.useBar === null || garageBar === null) return false;
    const usesOf = (side: 'before' | 'after'): Use[] =>
      USES.filter((u) => atOrAbove(figures[`${side}_${u}`], table.useBar!));
    return (
      atOrAbove(figures.homes_from_garage, garageBar) &&
      !anotherUseGoes(usesOf('before'), usesOf('after'))
    );
  };
  const byThing = new Map([...answers.values()].map((i) => [`${i.about.type}:${i.about.id}`, i]));
  const cases = hand.flatMap((c) => {
    const item = byThing.get(c.thing);
    if (!item) return [];
    const homes = [c.usesBefore, c.usesAfter].some((held) => held?.includes('housing'));
    return [{ c, item, name: `${homes ? 'homes' : 'other'} ${item.values.stories}` }];
  });
  const stated = (of: typeof cases): number[] =>
    of.flatMap(({ c }) => (c.squareFeet === null ? [] : [c.squareFeet]));
  const middle = median(stated(cases)) ?? 1;
  const middleOf = new Map<string, number>();
  for (const { name } of cases)
    if (!middleOf.has(name))
      middleOf.set(name, median(stated(cases.filter((x) => x.name === name))) ?? middle);

  const out: BarCase[] = [];
  for (const { c, item, name } of cases) {
    const drawOf = (q: string) => c.drawn.find((d) => d.question === q);
    const drawn =
      drawOf(question) ?? (question === USES_QUESTION ? drawOf('adds_floor_area') : undefined);
    if (!drawn) continue;
    const squareFeet = (drawn.of / drawn.taken) * (c.squareFeet ?? middleOf.get(name)!);
    if (question === USES_QUESTION) {
      const sides = [
        ['before', c.usesBefore],
        ['after', c.usesAfter]
      ] as const;
      for (const [side, held] of sides)
        for (const use of held === null ? [] : USES) {
          const chance = item.figures[`${side}_${use}`];
          if (chance !== undefined)
            out.push({ chance, right: held!.includes(use) ? 'yes' : 'no', squareFeet });
        }
      continue;
    }
    const right = c[question as SpaceQuestion];
    const chance = item.figures[question];
    if (chance === undefined || right === 'unsure') continue;
    const isRuledOut = question === 'changes_use' && isGarageAlone(item);
    out.push({ chance: isRuledOut ? 0 : chance, right, squareFeet });
  }
  return out;
}

export interface SpaceBars {
  /** How many answers are weighed, and the most square feet one of them stands for. */
  weighed: number;
  largest: number;
  rows: BarRow[];
  chosen: number | null;
  unsureFrom: number | null;
}
/**
 * The bars of a question, or of the uses (`uses`), swept over its hand-read cases (`weighed`). The
 * uses' is the one with the least wrong in all: a use left out is in no list, and cancels no other
 * use that is wrongly in one.
 */
export function spaceBars(
  question: string,
  hand: HandReadSpace[],
  answers: Map<string, DerivedItem>,
  table: SpaceTable
): SpaceBars {
  const cases = weighed(question, hand, answers, table);
  const { rows, chosen } = sweepBars(cases, question === USES_QUESTION ? 'least-wrong' : 'nearest');
  return {
    weighed: cases.length,
    largest: cases.reduce((most, c) => Math.max(most, c.squareFeet), 0),
    rows,
    chosen,
    unsureFrom: unsureFromOf(cases, chosen)
  };
}
