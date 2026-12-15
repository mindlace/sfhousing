import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { DerivedItem, Subject, When } from '../lib/claim';
import { CannotRun } from '../lib/cannot-run';
import { redactText } from '../lib/redact';
import { readWorked, type Doc } from '../group/worked';
import { thingKey } from '../group/things';
import { HISTORY_EVENTS, type HistoryEvent } from './kinds';
import { AGREE_DAYS } from './support';
import type { ThingSummary } from './summary';

export const WORKED_HISTORY_DIR = 'reference/worked/history';
const QUOTE_MAX = 300;

/**
 * What a reader took from outside documents for one event of one thing: exactly one of a day, a
 * year or absent. Several certificates of one building are told apart by their day: a reading of
 * `certificate` names a day, and the history holds it when any of its certificates is within
 * 31 days.
 */
export interface ReadEvent {
  thing: Subject;
  event: HistoryEvent;
  day?: string;
  year?: number;
  absent?: true;
  document: Doc | null;
  quote: string | null;
  note: string | null;
}
/** The homes a document gives at an event; `day` picks one of several certificates' figures. */
export interface ReadFigure {
  thing: Subject;
  event: HistoryEvent;
  figure: string;
  value: number;
  day?: string;
  document: Doc;
  quote: string;
}
/** A line of the project the thing is a member of (for example `homesDelivered`). */
export interface ReadLine {
  thing: Subject;
  line: string;
  value: number;
  document: Doc;
  quote: string;
}
export interface WorkedHistory {
  case: string;
  read: string;
  events: ReadEvent[];
  figures: ReadFigure[];
  sites: { lot: string; order: Subject[] }[];
  lines: ReadLine[];
}

const text = z.string().min(1);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a day YYYY-MM-DD');
const subject = z.strictObject({
  type: z.enum(['permit', 'case', 'building', 'lot', 'city', 'project']),
  id: text
});
const doc = z.strictObject({
  title: text,
  publisher: text,
  url: z.string().url(),
  retrieved: day,
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, 'must be a sha256 in hex')
    .nullable(),
  text: z.string().nullable()
});
const quote = text.max(QUOTE_MAX, `a quote is at most ${QUOTE_MAX} characters`);
const event = z.enum(HISTORY_EVENTS);

const readEvent = z
  .strictObject({
    thing: subject,
    event,
    day: day.optional(),
    year: z.number().int().optional(),
    absent: z.literal(true).optional(),
    document: doc.nullable(),
    quote: quote.nullable(),
    note: z.string().nullable()
  })
  .superRefine((e, ctx) => {
    const given = [e.day !== undefined, e.year !== undefined, e.absent === true].filter(Boolean);
    if (given.length !== 1)
      ctx.addIssue({
        code: 'custom',
        message: 'an event gives exactly one of day, year or absent'
      });
    if (e.absent) {
      if (!e.note)
        ctx.addIssue({ code: 'custom', path: ['note'], message: 'an absent event has a note' });
    } else {
      if (!e.document)
        ctx.addIssue({
          code: 'custom',
          path: ['document'],
          message: 'a day or year has a document'
        });
      if (!e.quote)
        ctx.addIssue({ code: 'custom', path: ['quote'], message: 'a day or year has a quote' });
    }
  });

const schema: z.ZodType<WorkedHistory> = z.strictObject({
  case: text,
  read: day,
  events: z.array(readEvent),
  figures: z.array(
    z.strictObject({
      thing: subject,
      event,
      figure: text,
      value: z.number(),
      day: day.optional(),
      document: doc,
      quote
    })
  ),
  sites: z.array(z.strictObject({ lot: text, order: z.array(subject).min(1) })),
  lines: z
    .array(z.strictObject({ thing: subject, line: text, value: z.number(), document: doc, quote }))
    .default([])
}) as never;

/** The strings a reader wrote, which must carry no contact detail. */
function proseOf(w: WorkedHistory): string[] {
  const docs = (d: Doc | null): string[] => (d ? [d.title, d.publisher, d.text ?? ''] : []);
  return [
    ...w.events.flatMap((e) => [e.quote ?? '', e.note ?? '', ...docs(e.document)]),
    ...w.figures.flatMap((f) => [f.quote, ...docs(f.document)]),
    ...w.lines.flatMap((l) => [l.quote, ...docs(l.document)])
  ];
}

/**
 * Every file in reference/worked/history/*.json, sorted by name; none when the folder is absent.
 * Each is checked: the file is named for its case, the case is a case in reference/worked/, each
 * event gives exactly one of day, year or absent, a day or year has a document and a quote of at
 * most 300 characters, an absent event has a note, and no quote, note or document carries a
 * contact detail.
 */
export function readWorkedHistory(repoRoot: string): WorkedHistory[] {
  const dir = join(repoRoot, WORKED_HISTORY_DIR);
  if (!existsSync(dir)) return [];
  const cases = new Set(readWorked(repoRoot).map((c) => c.id));
  const out: WorkedHistory[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json')) continue;
    const rel = `${WORKED_HISTORY_DIR}/${name}`;
    let json: unknown;
    try {
      json = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch (e) {
      throw new CannotRun(`${rel}: not JSON (${(e as Error).message})`);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success)
      throw new CannotRun(
        `${rel}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`).join('; ')}`
      );
    const w = parsed.data;
    const id = name.slice(0, -'.json'.length);
    if (w.case !== id)
      throw new CannotRun(`${rel}: the file is named ${id} but its case is ${w.case}`);
    if (!cases.has(w.case))
      throw new CannotRun(`${rel}: ${w.case} is not a case in reference/worked/`);
    for (const piece of proseOf(w)) {
      const found = redactText(piece);
      if (found.email + found.phone > 0)
        throw new CannotRun(`${rel}: a contact detail in the text; leave it out`);
    }
    out.push(w);
  }
  return out;
}

const DAY_MS = 86_400_000;
const dayNumber = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY_MS;
const yearOfWhen = (w: When): number => ('day' in w ? Number(w.day.slice(0, 4)) : w.year);
const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));
const list = (xs: string[]): string => xs.join(', ');

/** The history's way of naming a thing the reading names. */
const nameOf = (s: Subject): string => thingKey(s);

/** [] when the history holds the reading: a day within 31 days, a year equal, absent absent. */
function eventFault(e: ReadEvent, items: DerivedItem[]): string | null {
  const whens = items.flatMap((i) => (i.when ? [i.when] : []));
  const head = `${nameOf(e.thing)} ${e.event}:`;
  const says = whens.length === 0 ? 'absent' : list(whens.map(whenText));
  const reading = e.absent ? 'absent' : (e.day ?? String(e.year));
  const holds = e.absent
    ? whens.length === 0
    : e.day !== undefined
      ? whens.some(
          (w) => 'day' in w && Math.abs(dayNumber(w.day) - dayNumber(e.day!)) <= AGREE_DAYS
        )
      : whens.some((w) => yearOfWhen(w) === e.year);
  return holds ? null : `${head} the history says ${says}, the reading ${reading}`;
}

/**
 * [] when the history holds the reading: a day within 31 days, a year equal, absent absent, a
 * figure equal, a site's order equal and a project line equal; otherwise one line per difference.
 */
export function historyFaults(
  w: WorkedHistory,
  of: {
    thing: (s: Subject) => ThingSummary | null;
    site: (lot: string) => DerivedItem | null;
    project?: (s: Subject) => DerivedItem | null;
  }
): string[] {
  const faults: string[] = [];
  const missing = new Set<string>();
  const summaryOf = (s: Subject): ThingSummary | null => {
    const found = of.thing(s);
    if (!found && !missing.has(nameOf(s))) {
      missing.add(nameOf(s));
      faults.push(`${nameOf(s)}: the history holds no such thing`);
    }
    return found;
  };
  for (const e of w.events) {
    const found = summaryOf(e.thing);
    if (!found) continue;
    const fault = eventFault(
      e,
      found.events.filter((i) => i.values.event === e.event)
    );
    if (fault) faults.push(fault);
  }
  for (const f of w.figures) {
    const found = summaryOf(f.thing);
    if (!found) continue;
    const mine = found.figures.filter(
      (i) =>
        i.values.event === f.event &&
        i.values.figure === f.figure &&
        (f.day === undefined || (i.when !== null && 'day' in i.when && i.when.day === f.day))
    );
    if (mine.some((i) => i.figures.value === f.value)) continue;
    const says = mine.length === 0 ? 'absent' : list(mine.map((i) => String(i.figures.value)));
    faults.push(
      `${nameOf(f.thing)} ${f.event} ${f.figure}: the history says ${says}, the reading ${f.value}`
    );
  }
  for (const s of w.sites) {
    const item = of.site(s.lot);
    if (!item) {
      faults.push(`lot ${s.lot} order: the history holds no such site`);
      continue;
    }
    const held = (JSON.parse(item.values.order ?? '[]') as { key: string }[]).map((t) => t.key);
    const read = s.order.map(nameOf);
    if (held.length !== read.length || held.some((k, i) => k !== read[i]))
      faults.push(`lot ${s.lot} order: the history says ${list(held)}, the reading ${list(read)}`);
  }
  for (const l of w.lines) {
    const project = of.project ? of.project(l.thing) : null;
    if (!project) {
      faults.push(`project of ${nameOf(l.thing)}: the history holds no project for it`);
      continue;
    }
    const value = project.figures[l.line];
    if (value !== l.value)
      faults.push(
        `project of ${nameOf(l.thing)} ${l.line}: the history says ${value ?? 'absent'}, the reading ${l.value}`
      );
  }
  return faults;
}
