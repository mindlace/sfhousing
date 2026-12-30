import { join } from 'node:path';
import type { DerivedItem, Subject } from '../lib/claim';
import { USE_HOLDS, type AreaSide, type FloorUse } from '../lib/uses';
import type { Question } from '../group/questions';
import { recordView, type RecordView } from '../group/state';
import type { Index } from '../group/things';
import { judgmentHash, readAnswerFolder, writeAnswerFolder, type AskJob } from './answer-folder';
import type { ThingClaims } from './gather';
import { atOrAbove } from './new-structure';
import type { AreaWordsTable } from './rules';

/**
 * Square feet stated in words. Code finds each number of square feet in a thing's descriptions,
 * Jev says what it measures, and code copies the number: no number is the model's.
 */

export interface AreaNumber {
  /** From 1, in reading order: the number's questions are named by it. */
  index: number;
  /** As written, unit and all. */
  text: string;
  squareFeet: number;
  claim: string;
  source: string;
  /**
   * Given only where the text stands more than once in its description: which of the places this
   * is, from 1, and a few words on either side of it.
   */
  place?: number;
  words?: string;
}

/**
 * A number, grouped by commas or plain; never begun inside another number or after a `#`, nor the
 * lower part of a fraction, the second side of `25x7`, the tail of `2,,525` or a longitude.
 *
 * Three digits after one to three digits and `, ` or a space give nothing: `7, 974 sf` is a split
 * thousand, and no pattern tells it from `Unit 8, 433 sf`, so both are missed rather than one read
 * as 974. 23 distinct descriptions of the evidence lose a number by it.
 *
 * Also missed: the first number of a range with one unit (`1,100 to 1,550 sf`), a bare `sq`
 * (roofing squares are written so), a number written only after its unit (`sf of 1,550`), a
 * mistyped grouping (`3,00 sf`) and rare typos (`sq st`, `sq fr`).
 */
const NUMBER =
  /(?<!\d[.,])(?<![\d#])(?<!#\s)(?<!\d{4}-\d{4}-)(?<![\d'"]\s?x\s?)(?<!\d\/)(?<!\d(?:\s*[.,]){2,}|\d\s+[.,])(?!(?<=(?<!\d|\d[,.])\d{1,3}(?:\s*,)?\s+)\d{3}(?!\d|,\d))(?!(?<=-)\d+\.\d{4})(?<number>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/
    .source;
const SCALE = /(?:\s?(?<scale>million|thousand|mil(?![a-z])|m(?![a-z])|k))?/.source;
/** `+`, `+/-`, and the hyphens of `7,722-gross-square-foot`, the typed ones too. */
const BETWEEN = /\s*(?:\(?(?:\+\/?-?|±)\)?)?[\s\u2010-\u2015-]*/.source;
const QUALIFIER =
  /(?:(?:gross|net|total|occupied|useable|usable|leasable|rentable|habitable|additional|new|interior|ground)[\s.\u2010-\u2015-]+){0,2}/
    .source;
const UNIT = [
  /(?:square|sqaure|sqare|squar|sq)[\s.,/\u2010-\u2015-]*(?:footage|feet|foot|f\.?t)/.source,
  /sq\.?\s?sf/.source,
  /sqf|sft|sf|s\.\s?ft|s\.\s?f|s\/f|ft[2²]/.source,
  /g\.?\s?s\.?\s?f|rsf|nsf|nrsf|usf|gfa|lsf/.source
].join('|');
/** `403 SF, CA 94102` and `Highway 04-SF-101` name the city, not a unit. */
const NOT_THE_CITY = /(?!,?\s*ca\b|-\d)/.source;
const AREA = new RegExp(
  `${NUMBER}${SCALE}${BETWEEN}${QUALIFIER}(?:${UNIT})(?![a-z0-9_])${NOT_THE_CITY}`,
  'gi'
);
/** A longer plain run of digits is a permit or record number: `201309176990 sf soup company`. */
const MOST_DIGITS = 7;

function squareFeetOf(number: string, scale: string | undefined): number | null {
  const whole = number.split('.')[0];
  if (!whole.includes(',') && whole.length > MOST_DIGITS) return null;
  const times = !scale ? 1 : /^(?:k|thousand)$/i.test(scale) ? 1_000 : 1_000_000;
  // No description gives square feet to three places: `17.300 sq ft` is seventeen thousand.
  const plain =
    !scale && /^\d{1,3}\.\d{3}$/.test(number) ? number.replace('.', '') : number.replace(/,/g, '');
  return Math.round(Number(plain) * times * 100) / 100;
}

/** The words quoted on either side of a place, never past the same text's next place. */
const WORDS = 5;
const BEFORE = new RegExp(`(?:\\S+\\s+){0,${WORDS}}\\S*\\s*$`);
const AFTER = new RegExp(`^\\s*\\S*(?:\\s+\\S+){0,${WORDS}}`);

function wordsAround(description: string, places: RegExpExecArray[], i: number): string {
  const at = places[i].index;
  const end = at + places[i][0].length;
  const from = i > 0 ? places[i - 1].index + places[i - 1][0].length : 0;
  const to = i + 1 < places.length ? places[i + 1].index : description.length;
  const before = BEFORE.exec(description.slice(from, at))![0];
  const after = AFTER.exec(description.slice(end, to))![0];
  return `${before}${places[i][0]}${after}`.replace(/\s+/g, ' ').trim();
}

/** A text's places in the description that holds it most often. */
interface Held {
  claim: number;
  places: RegExpExecArray[];
}

/**
 * Every number of square feet in the thing's descriptions, in reading order. A text is taken from
 * one description, the one that holds it most often (the first of equal ones), and is a number at
 * each place it stands there.
 */
export function areaNumbers(t: ThingClaims): AreaNumber[] {
  const held = new Map<string, Held>();
  t.claims.forEach((c, claim) => {
    const here = new Map<string, RegExpExecArray[]>();
    for (const m of (c.description ?? '').matchAll(AREA)) {
      if (!squareFeetOf(m.groups!.number, m.groups!.scale)) continue;
      const key = m[0].toLowerCase().replace(/\s+/g, ' ');
      const places = here.get(key);
      if (places) places.push(m);
      else here.set(key, [m]);
    }
    for (const [key, places] of here)
      if (places.length > (held.get(key)?.places.length ?? 0)) held.set(key, { claim, places });
  });
  const found = [...held.values()].flatMap(({ claim, places }) =>
    places.map((m, i) => ({ claim, places, i, at: m.index }))
  );
  found.sort((a, b) => a.claim - b.claim || a.at - b.at);
  return found.map(({ claim, places, i }, n) => {
    const c = t.claims[claim];
    const m = places[i];
    return {
      index: n + 1,
      text: m[0],
      squareFeet: squareFeetOf(m.groups!.number, m.groups!.scale)!,
      claim: c.id,
      source: c.source,
      ...(places.length > 1 ? { place: i + 1, words: wordsAround(c.description!, places, i) } : {})
    };
  });
}

export type AreaMeaning = 'added' | 'removed' | 'converted' | 'whole_after' | 'whole_before';
export const AREA_MEANINGS = [
  'added',
  'removed',
  'converted',
  'whole_after',
  'whole_before'
] as const satisfies readonly AreaMeaning[];
/**
 * The side of a size the words state. None is `converted-from`: of floor put to another use the
 * question asks for the use after the work, so a use the words name only as the one before gives
 * `unknown`, or the use it became.
 */
const SIDE_OF: Record<AreaMeaning, AreaSide> = {
  added: 'added',
  removed: 'removed',
  converted: 'converted',
  whole_after: 'after',
  whole_before: 'before'
};

export interface AreaWordsState {
  /** What the fields of the state are, once for the request. */
  guide: string;
  record: RecordView;
}
export interface AreaWordsWanted extends AskJob {
  subject: Subject;
  numbers: AreaNumber[];
}

/** The table's three questions of one number, named `counts_<n>`, `side_<n>` and `use_<n>`. */
function questionsOf(n: AreaNumber, table: AreaWordsTable): [string, Question][] {
  const { counts, side, use, repeated } = table.questions;
  const filled = (text: string): string =>
    text.replaceAll('{number}', () => n.text).replaceAll('{words}', () => n.words!);
  // Where the text stands more than once, each question says which place it asks of.
  const named = (text: string): string =>
    filled(n.words === undefined ? text : `${text} ${repeated}`);
  // The service takes a noul's criteria too; the pair questions' type has none.
  const noul = {
    type: 'noul' as const,
    instructions: named(counts.instructions),
    criteria: { false: counts.false }
  };
  return [
    [`counts_${n.index}`, noul],
    [
      `side_${n.index}`,
      { type: 'choice', instructions: named(side.instructions), criteria: side.criteria }
    ],
    [
      `use_${n.index}`,
      {
        type: 'choice',
        instructions: named(use.instructions),
        criteria: { ...USE_HOLDS, parking: use.parking }
      }
    ]
  ];
}

/** One request for each thing whose descriptions give a number of square feet, in key order. */
export function areaWordsWanted(
  index: Index,
  things: Map<string, ThingClaims>,
  table: AreaWordsTable
): AreaWordsWanted[] {
  const out: AreaWordsWanted[] = [];
  for (const key of [...things.keys()].sort()) {
    const t = things.get(key)!;
    const numbers = areaNumbers(t);
    if (numbers.length === 0) continue;
    const state: AreaWordsState = {
      guide: table.guide,
      record: recordView(index.things.get(key)!)
    };
    const questions = Object.fromEntries(numbers.flatMap((n) => questionsOf(n, table)));
    out.push({
      thing: key,
      subject: t.subject,
      hash: judgmentHash(table, state, questions),
      request: { model: table.model, state, questions },
      numbers
    });
  }
  return out;
}

/** What Jev said of one number; a chance is the probability of the choice it made. */
export interface AreaWordsReply {
  counts: number;
  side: AreaMeaning;
  sideChance: number;
  use: string;
  useChance: number;
}

const RULE_ID = 'history/area-words';

/** One item a number, `area-words#<thing>#<n>`; `replies` in the numbers' order. */
export function areaWordsItems(
  w: AreaWordsWanted,
  replies: AreaWordsReply[],
  table: AreaWordsTable,
  today: string,
  long: boolean
): DerivedItem[] {
  return w.numbers.map((n, i) => ({
    id: `area-words#${w.thing}#${n.index}`,
    origin: 'derived',
    about: { type: w.subject.type, id: w.subject.id },
    event: 'judgment',
    when: { day: today },
    rawWhen: null,
    implausible: null,
    figures: { counts: replies[i].counts, side: replies[i].sideChance, use: replies[i].useChance },
    values: {
      state: w.hash,
      model: table.model,
      version: String(table.version),
      number: String(n.index),
      side: replies[i].side,
      use: replies[i].use,
      ...(long ? { long: 'true' } : {})
    },
    link: null,
    rule: { id: RULE_ID, version: table.version },
    from: [n.claim]
  }));
}

export interface StatedArea {
  thing: string;
  side: AreaSide;
  use: FloorUse | 'parking';
  squareFeet: number;
  answer: string;
  claim: string;
  text: string;
}

/** A wanted request's stored items by their number's index. */
export const byNumber = (items: DerivedItem[] | undefined): Map<number, DerivedItem> =>
  new Map((items ?? []).map((i) => [Number(i.values.number), i]));

/** The chance that a number counts as floor area and that its side is the one answered. */
export const keptChance = (item: DerivedItem): number => item.figures.counts * item.figures.side;

/** The numbers kept, under the table's bars; a use under its bar is 'unknown'. */
export function statedAreas(
  wanted: AreaWordsWanted[],
  answers: Map<string, DerivedItem[]>,
  table: AreaWordsTable
): Map<string, StatedArea[]> {
  const out = new Map<string, StatedArea[]>();
  const { keptBar, useBar } = table;
  if (keptBar === null) return out;
  for (const w of wanted) {
    const items = byNumber(answers.get(w.hash));
    const areas: StatedArea[] = [];
    for (const n of w.numbers) {
      const item = items.get(n.index);
      if (!item || !atOrAbove(keptChance(item), keptBar)) continue;
      areas.push({
        thing: w.thing,
        side: SIDE_OF[item.values.side as AreaMeaning],
        use:
          useBar !== null && atOrAbove(item.figures.use, useBar)
            ? (item.values.use as FloorUse | 'parking')
            : 'unknown',
        squareFeet: n.squareFeet,
        answer: item.id,
        claim: n.claim,
        text: n.text
      });
    }
    if (areas.length > 0) out.set(w.thing, areas);
  }
  return out;
}

const dirOf = (dataDir: string): string => join(dataDir, 'area-words');

/** The stored answers by `values.state`; empty while the folder or its manifest is absent. */
export function readAreaWords(dataDir: string): Map<string, DerivedItem[]> {
  const out = new Map<string, DerivedItem[]>();
  for (const i of readAnswerFolder(dirOf(dataDir))) {
    const list = out.get(i.values.state);
    if (list) list.push(i);
    else out.set(i.values.state, [i]);
  }
  return out;
}

/** Writes `<dataDir>/area-words/`: a bucket a year of the thing's id and the manifest. */
export function writeAreaWords(dataDir: string, items: DerivedItem[]): void {
  writeAnswerFolder(dirOf(dataDir), items);
}
