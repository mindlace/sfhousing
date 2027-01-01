// The answers of people and agents who looked at two outlines of a building and said which is
// right: `pipeline/outlines/answers.tsv` (its README says what the columns are).
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { MultiPoly } from '../../geom.js';
import { canonicalJson } from '../lock.js';

const CHOICES = [
  'city',
  'overture',
  'same',
  'neither',
  'gone',
  'unclear',
  // a building only the City has
  'add',
  'not-add',
  // an Overture outline that is no building of its own
  'drop',
  // the City's, its touching pieces one building, or one a lot
  'join',
  'split',
  // a roof left over: part of `to`, a building of its own, neither
  'part',
  'own',
  'leave'
] as const;
export type Choice = (typeof CHOICES)[number];
export const SURES = ['high', 'medium', 'low'] as const;

export interface OutlineAnswer {
  /** Ids, sorted; [] for a building only the City has. */
  overture: string[];
  /** sf16_bldgid, sorted, those of 10 m2 or more. */
  city: string[];
  choice: Choice;
  /** With 'neither', the one that is less wrong; else ''. */
  better: 'city' | 'overture' | '';
  sure: (typeof SURES)[number];
  reason: string;
  /** ISO day. */
  date: string;
  reader: string;
  /** `seenHash` of the outlines that were looked at. */
  seen: string;
  /** 'lon,lat,m2' of a roof left over, a point inside it; else ''. */
  piece: string;
  /** With 'part', the building's id; else ''. */
  to: string;
}

/**
 * An outline in EPSG:4326 as published: never moved and never through ST_MakeValid. Any other
 * shape gives another `seenHash`, and every answer goes stale.
 */
export interface SourceOutline {
  id: string;
  shape: MultiPoly;
}

const PIPELINE = join(import.meta.dirname, '../..');
export const ANSWERS_TSV = {
  live: join(PIPELINE, 'outlines/answers.tsv'),
  fixture: join(PIPELINE, 'test/fixtures/mini/outlines/answers.tsv')
};

const COLUMNS = [
  'overture',
  'city',
  'choice',
  'better',
  'sure',
  'reason',
  'date',
  'reader',
  'seen',
  'piece',
  'to'
] as const satisfies readonly (keyof OutlineAnswer)[];
const HEADER = COLUMNS.join('\t');

/**
 * What a choice needs: the fewest outlines of each source. `city` may be 0 where the only City
 * outline that was seen is under 10 m2 and so not named.
 */
const NEEDS: Partial<Record<Choice, { overture: number; city: number }>> = {
  city: { overture: 1, city: 1 },
  overture: { overture: 1, city: 0 },
  same: { overture: 1, city: 1 },
  neither: { overture: 1, city: 0 },
  gone: { overture: 1, city: 0 },
  unclear: { overture: 1, city: 0 },
  add: { overture: 0, city: 1 },
  'not-add': { overture: 0, city: 1 },
  drop: { overture: 1, city: 0 },
  join: { overture: 1, city: 2 },
  split: { overture: 1, city: 2 }
};
const PIECE_CHOICES: readonly Choice[] = ['part', 'own', 'leave'];
const NUMBER = String.raw`-?\d+(\.\d+)?`;
const PIECE = new RegExp(`^${NUMBER},${NUMBER},${NUMBER}$`);

/** True for 'YYYY-MM-DD' when the calendar has that day. */
function isDay(text: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const oneOf = <T extends string>(values: readonly T[], text: string): T | undefined =>
  values.find((v) => v === text);

/**
 * What tells one answer from another: the outlines it is about and, for a roof left over, its
 * `piece`.
 */
export function answerKey(
  overture: readonly string[],
  city: readonly string[],
  piece = ''
): string {
  return [[...overture].sort().join(','), [...city].sort().join(','), piece].join('|');
}

const keyOf = (a: OutlineAnswer): string => answerKey(a.overture, a.city, a.piece);

/** What is wrong with what a row says of the look itself, or null. */
export function lookFault(row: Pick<OutlineAnswer, 'date' | 'reader' | 'seen'>): string | null {
  if (!isDay(row.date)) return `date "${row.date}" is no day`;
  if (row.reader === '') return 'no reader';
  return /^[0-9a-f]{64}$/.test(row.seen) ? null : `seen "${row.seen}" is no sha256`;
}

/** The order of a table's rows. */
export const byKey = (x: { key: string }, y: { key: string }): number =>
  x.key < y.key ? -1 : x.key > y.key ? 1 : 0;

/** What is wrong with an answer whose words are all known, or null. */
function faultOf(a: OutlineAnswer): string | null {
  const { overture, city, choice } = a;
  if ((choice === 'neither') !== (a.better !== '')) return 'better goes with neither, and only so';
  const ofLook = lookFault(a);
  if (ofLook) return ofLook;
  if ((choice === 'part') !== (a.to !== '')) return 'to goes with part, and only so';
  if (PIECE_CHOICES.includes(choice)) {
    if (!PIECE.test(a.piece)) return `${choice} needs a piece "lon,lat,m2", not "${a.piece}"`;
    return overture.length + city.length === 1 ? null : 'a piece is of one outline';
  }
  if (a.piece !== '') return `${choice} is no answer about a piece`;
  const needs = NEEDS[choice]!;
  if (needs.overture === 0 && overture.length > 0)
    return `${choice} is for a building only the City has`;
  if (overture.length < needs.overture) return `${choice} needs an Overture outline`;
  if (a.better === 'city' && city.length === 0) return 'the better one is not named';
  if (city.length < needs.city) return `${choice} needs ${needs.city} or more City outlines`;
  return null;
}

/** The answers of the table. Throws on the first line that is wrong, naming it. */
export function parseAnswers(tsv: string): OutlineAnswer[] {
  const lines = tsv.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const fail = (line: number, what: string): never => {
    throw new Error(`answers.tsv line ${line}: ${what}`);
  };
  if (lines[0] !== HEADER) fail(1, `the columns are not ${COLUMNS.join(', ')}`);

  const lineOf = new Map<string, number>();
  return lines.slice(1).map((text, i) => {
    const line = i + 2;
    const cells = text.split('\t');
    if (cells.length !== COLUMNS.length) fail(line, `${cells.length} cells, not ${COLUMNS.length}`);
    const cell = Object.fromEntries(COLUMNS.map((c, k) => [c, cells[k]])) as Record<
      (typeof COLUMNS)[number],
      string
    >;
    const word = <T extends string>(
      column: 'choice' | 'better' | 'sure',
      values: readonly T[]
    ): T => oneOf(values, cell[column]) ?? fail(line, `unknown ${column} "${cell[column]}"`);
    const ids = (column: 'overture' | 'city'): string[] => {
      const list = cell[column] === '' ? [] : cell[column].split(',');
      if (list.some((id, k) => id === '' || (k > 0 && id <= list[k - 1])))
        fail(line, `the ${column} ids are not sorted, each once`);
      return list;
    };
    const answer: OutlineAnswer = {
      ...cell,
      overture: ids('overture'),
      city: ids('city'),
      choice: word('choice', CHOICES),
      better: word('better', ['city', 'overture', '']),
      sure: word('sure', SURES)
    };
    const fault = faultOf(answer);
    if (fault) fail(line, fault);
    const key = keyOf(answer);
    const first = lineOf.get(key);
    if (first !== undefined) fail(line, `${key} is answered on line ${first}`);
    lineOf.set(key, line);
    return answer;
  });
}

/** The table, sorted by key. White space in a reason becomes one space. */
export function formatAnswers(answers: readonly OutlineAnswer[]): string {
  const rows = answers.map((a) => {
    const cells = {
      ...a,
      overture: [...a.overture].sort().join(','),
      city: [...a.city].sort().join(','),
      reason: a.reason.replace(/\s+/g, ' ').trim()
    };
    return { key: keyOf(a), text: COLUMNS.map((c) => cells[c]).join('\t') };
  });
  return [HEADER, ...rows.sort(byKey).map((r) => r.text), ''].join('\n');
}

/**
 * A hash of the outlines that a reader saw, at 7 decimals of a degree (about 1 cm). It is of the
 * published coordinates, not of where the pipeline moves them, so a new offset voids no answer.
 */
export function seenHash(
  overture: readonly SourceOutline[],
  city: readonly SourceOutline[]
): string {
  const side = (outlines: readonly SourceOutline[]): SourceOutline[] =>
    outlines
      .map(({ id, shape }) => ({
        id,
        shape: shape.map((poly) =>
          poly.map((ring) =>
            ring.map(([x, y]): [number, number] => [Number(x.toFixed(7)), Number(y.toFixed(7))])
          )
        )
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sha256(canonicalJson({ overture: side(overture), city: side(city) }));
}

/** A hash of all that readers said: the whole table of answers and that of moves (moves.ts). */
export function answersHash(answers: string, moves: string): string {
  return sha256(canonicalJson({ answers, moves }));
}
