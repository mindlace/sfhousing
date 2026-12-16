import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem, Subject } from '../lib/claim';
import type { JevAnswer } from '../group/jev';
import type { JevRequest, Question } from '../group/questions';
import { pairState, recordView, type RecordView, type Tied } from '../group/state';
import type { Stated } from '../group/stated';
import type { Index } from '../group/things';
import { judgmentHash, readAnswerFolder, writeAnswerFolder } from './answer-folder';
import type { ThingClaims } from './gather';
import type { NewStructureTable } from './rules';

/**
 * Whether an alteration puts up a new structure: the set asked, the request, the stored answers,
 * the hand-read cases and the bar swept against them.
 */

export interface NewStructureState {
  /** What the fields of the state are, once for the request. */
  guide: string;
  record: RecordView;
  /** The history's homes before and after the work and its stories; null where none. */
  homes_before: number | null;
  homes_after: number;
  stories: number | null;
  /** Every other record on the record's lots today, by key. */
  same_lots: RecordView[];
  with: Tied[];
}
export interface NewStructureWanted {
  thing: string;
  subject: Subject;
  hash: string;
  request: JevRequest;
  /** The thing's lots today on which no building thing that is not ended stands, sorted. */
  lots: string[];
  /** Homes after less homes before (none before counts as 0). */
  gain: number;
  /** The thing's claim ids, sorted: what the answer rests on. */
  claims: string[];
}

export const NEW_STRUCTURE_QUESTION = 'new_structure';
const RULE_ID = 'history/new-structure';
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const subjectText = (item: DerivedItem): string => `${item.about.type}:${item.about.id}`;
const lotsOf = (item: DerivedItem): string[] =>
  (item.values.lots ?? '').split(',').filter((l) => l !== '');

/** The first figure item of the name, as the projects step reads one; null when none. */
function figureOf(figures: DerivedItem[] | undefined, name: string): number | null {
  const f = figures?.find((i) => i.values.figure === name);
  return f ? f.figures.value : null;
}

/** The state of one asked thing; the records on its lots are those the index places there. */
function stateOf(
  index: Index,
  key: string,
  figures: { before: number | null; after: number; stories: number | null },
  table: NewStructureTable
): NewStructureState {
  const side = pairState(index, undefined as unknown as Stated, key, key).earlier;
  const { with: tied, ...record } = side;
  const tiedTo = new Set(tied.map((t) => `${t.kind}:${t.id}`));
  const keys = new Set<string>();
  for (const site of index.things.get(key)!.sites)
    for (const k of index.bySite.get(site) ?? []) if (k !== key) keys.add(k);
  const same_lots = [...keys]
    .sort(cmp)
    .map((k) => recordView(index.things.get(k)!))
    .filter((v) => !tiedTo.has(`${v.kind}:${v.id}`));
  return {
    guide: table.guide,
    record,
    homes_before: figures.before,
    homes_after: figures.after,
    stories: figures.stories,
    same_lots,
    with: tied
  };
}

/**
 * Every alteration not ended, with no homes before (absent or 0) and at least `minGain` homes
 * after, on at least one lot today where no building thing stands (an ended one stands
 * nowhere): one request each, in key order. Reads the history's thing and figure items (the
 * committed ones, or the things step's own) and asks of the record the index holds.
 */
export function newStructureWanted(o: {
  index: Index;
  things: Map<string, ThingClaims>;
  thingItems: DerivedItem[];
  figureItems: DerivedItem[];
  table: NewStructureTable;
}): NewStructureWanted[] {
  const built = new Set<string>();
  for (const item of o.thingItems)
    if (item.values.kind === 'building' && item.values.state !== 'ended')
      for (const lot of lotsOf(item)) built.add(lot);
  const figuresOf = new Map<string, DerivedItem[]>();
  for (const f of o.figureItems) {
    const key = subjectText(f);
    const list = figuresOf.get(key);
    if (list) list.push(f);
    else figuresOf.set(key, [f]);
  }
  const out: NewStructureWanted[] = [];
  const items = [...o.thingItems].sort((a, b) => cmp(subjectText(a), subjectText(b)));
  for (const item of items) {
    if (item.values.kind !== 'alteration' || item.values.state === 'ended') continue;
    const key = subjectText(item);
    const figures = figuresOf.get(key);
    const before = figureOf(figures, 'homesBefore');
    const after = figureOf(figures, 'homesAfter');
    if ((before !== null && before !== 0) || after === null) continue;
    const gain = after - (before ?? 0);
    if (gain < o.table.minGain) continue;
    const lots = lotsOf(item).filter((l) => !built.has(l));
    if (lots.length === 0) continue;
    const t = o.things.get(key);
    if (!t || !o.index.things.has(key))
      throw new CannotRun(`${key}: in the history but not the evidence: run the history again`);
    const state = stateOf(
      o.index,
      key,
      { before, after, stories: figureOf(figures, 'stories') },
      o.table
    );
    const questions: Record<string, Question> = {
      [NEW_STRUCTURE_QUESTION]: { type: 'noul', instructions: o.table.instructions }
    };
    out.push({
      thing: key,
      subject: t.subject,
      hash: judgmentHash(o.table, state, questions),
      request: { model: o.table.model, state, questions },
      lots,
      gain,
      claims: t.claims.map((c) => c.id).sort(cmp)
    });
  }
  return out;
}

/** One item, `new-structure#<thing>`: the chance that the permit puts up a new structure. */
export function newStructureItems(
  w: NewStructureWanted,
  answers: JevAnswer,
  table: NewStructureTable,
  today: string,
  long: boolean
): DerivedItem[] {
  if (answers?.type !== 'noul')
    throw new Error(`newStructureItems: ${NEW_STRUCTURE_QUESTION} is not answered`);
  return [
    {
      id: `new-structure#${w.thing}`,
      origin: 'derived',
      about: { type: w.subject.type, id: w.subject.id },
      event: 'judgment',
      when: { day: today },
      rawWhen: null,
      implausible: null,
      figures: { newStructure: answers.noul },
      values: {
        state: w.hash,
        model: table.model,
        version: String(table.version),
        ...(long ? { long: 'true' } : {})
      },
      link: null,
      rule: { id: RULE_ID, version: table.version },
      from: [...w.claims]
    }
  ];
}

const dirOf = (dataDir: string): string => join(dataDir, 'new-structure');

/** The stored answers by `values.state`; empty while the folder or its manifest is absent. */
export function readNewStructure(dataDir: string): Map<string, DerivedItem> {
  return new Map(readAnswerFolder(dirOf(dataDir)).map((i) => [i.values.state, i]));
}

/** Writes `<dataDir>/new-structure/`: a bucket a year of the thing's id and the manifest. */
export function writeNewStructure(dataDir: string, items: DerivedItem[]): void {
  writeAnswerFolder(dirOf(dataDir), items);
}

/** Whether a chance is at or above the bar, compared in millionths so 0.7 + 0.1 is at 0.8. */
export const atOrAbove = (chance: number, bar: number): boolean =>
  Math.round(chance * 1e6) >= Math.round(bar * 1e6);

/** Bars swept: 0.5 to 0.95 by 0.05. */
export const STRUCTURE_BARS = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95].map((n) => n / 100);

export interface HandReadStructure {
  thing: string;
  newStructure: 'yes' | 'no' | 'unsure';
  why: string;
  document?: { title: string; url: string };
}
export const HAND_READ_STRUCTURE_PATH = 'reference/known/new-structure.json';
const handReadSchema = z.strictObject({
  alterations: z.array(
    z.strictObject({
      thing: z.string().min(1),
      newStructure: z.enum(['yes', 'no', 'unsure']),
      why: z.string().min(1),
      document: z.strictObject({ title: z.string().min(1), url: z.string().url() }).optional()
    })
  )
});

/** The hand-read alterations (`reference/known/new-structure.json`); none while it is absent. */
export function readHandReadStructure(repoRoot: string): HandReadStructure[] {
  const path = join(repoRoot, HAND_READ_STRUCTURE_PATH);
  if (!existsSync(path)) return [];
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${HAND_READ_STRUCTURE_PATH}: not JSON (${(e as Error).message})`);
  }
  const parsed = handReadSchema.safeParse(json);
  if (!parsed.success)
    throw new CannotRun(
      `${HAND_READ_STRUCTURE_PATH}: ` +
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    );
  const seen = new Set<string>();
  for (const c of parsed.data.alterations) {
    if (seen.has(c.thing))
      throw new CannotRun(`${HAND_READ_STRUCTURE_PATH}: ${c.thing} is read twice`);
    seen.add(c.thing);
  }
  return parsed.data.alterations;
}

/**
 * The history's new-structure counts: the alterations asked, answered and not, their lots, and the
 * bar. Of the asked: `byHandRead` decided by a hand-read yes or no (`newByHandRead` of them yes),
 * `byBar` by the answer at the bar (`newAtBar` of them drawn as new). `handReadNotAsked`: the
 * hand-read permits that are no asked alteration, sorted; their reading decides nothing.
 */
export interface NewStructureCounts {
  wanted: number;
  answered: number;
  unanswered: number;
  lots: number;
  newAtBar: number;
  bar: number | null;
  byHandRead: number;
  byBar: number;
  newByHandRead: number;
  handReadNotAsked: string[];
}

/**
 * A manifest's new-structure counts, read whole: a field a manifest written before it lacks is 0
 * (none for the list, null for the bar), and an absent block is all of them.
 */
export function newStructureCounts(
  block: Partial<NewStructureCounts> | undefined
): NewStructureCounts {
  return {
    wanted: 0,
    answered: 0,
    unanswered: 0,
    lots: 0,
    newAtBar: 0,
    bar: null,
    byHandRead: 0,
    byBar: 0,
    newByHandRead: 0,
    handReadNotAsked: [],
    ...block
  };
}

export interface StructureBarRow {
  bar: number;
  drawnNew: number;
  handNoDrawnNew: number;
  handYesNotDrawn: number;
  /** The hand-read conversions answered: the cases a bar must not pass. */
  handNoAnswered: number;
}

/**
 * At each bar, the answered alterations drawn as new, the hand-read conversions (`no`) drawn as
 * new and the hand-read new structures (`yes`) not drawn. `answers` is the chance by thing key;
 * a hand-read case with no answer is not counted.
 */
export function structureBars(
  answers: Map<string, number>,
  hand: HandReadStructure[]
): StructureBarRow[] {
  const handNoAnswered = hand.filter((c) => c.newStructure === 'no' && answers.has(c.thing)).length;
  return STRUCTURE_BARS.map((bar) => {
    let drawnNew = 0;
    for (const chance of answers.values()) if (atOrAbove(chance, bar)) drawnNew++;
    let handNoDrawnNew = 0;
    let handYesNotDrawn = 0;
    for (const c of hand) {
      const chance = answers.get(c.thing);
      if (chance === undefined) continue;
      const drawn = atOrAbove(chance, bar);
      if (c.newStructure === 'no' && drawn) handNoDrawnNew++;
      if (c.newStructure === 'yes' && !drawn) handYesNotDrawn++;
    }
    return { bar, drawnNew, handNoDrawnNew, handYesNotDrawn, handNoAnswered };
  });
}

/**
 * The lowest bar at which no hand-read conversion is drawn as new; null when none, and null when
 * no hand-read conversion is answered, since then no case stands that a bar must not pass.
 */
export function chosenStructureBar(rows: StructureBarRow[]): number | null {
  const ok = rows.filter((r) => r.handNoAnswered > 0 && r.handNoDrawnNew === 0).map((r) => r.bar);
  return ok.length === 0 ? null : Math.min(...ok);
}
