import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { DerivedItem, Subject, When } from '../lib/claim';
import { CannotRun } from '../lib/cannot-run';
import { redactText } from '../lib/redact';
import { readWorked, type Doc } from '../group/worked';
import { thingKey } from '../group/things';
import { HISTORY_EVENTS, type HistoryEvent, type HistoryKind } from './kinds';
import { readProjectsManifest, readThingsManifest } from './store';
import { AGREE_DAYS } from './support';
import type { ThingSummary } from './summary';

export const WORKED_HISTORY_DIR = 'reference/worked/history';
/** The accepted differences, beside the readings in WORKED_HISTORY_DIR; never a reading itself. */
export const ACCEPTED_FILE = 'accepted.json';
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
/**
 * The names a reader may give a figure, each held against one (event, figure) of the history's
 * figures table (`reference/rules/history-figures.json`; a test holds every mapping to it).
 * The reader never sees the history's own names.
 */
export const FIGURE_NAMES = {
  'homes-permitted': {
    kinds: ['building'],
    event: 'permit-issued',
    figure: 'homesPermitted',
    meaning: 'the homes a building permit allows, as issued'
  },
  'homes-on-certificate': {
    kinds: ['building', 'alteration'],
    event: 'certificate',
    figure: 'homes',
    meaning: "the homes of one certificate: that certificate's own units, never a running total"
  },
  'homes-entitled': {
    kinds: ['planning-case'],
    event: 'entitlement-approved',
    figure: 'homesEntitled',
    meaning: 'the homes a Planning case entitles, as approved'
  },
  'homes-removed': {
    kinds: ['demolition'],
    event: 'permit-completed',
    figure: 'homesRemoved',
    meaning: "the homes a demolition removes, at the demolition's completion"
  },
  'homes-before': {
    kinds: ['alteration'],
    event: 'permit-issued',
    figure: 'homesBefore',
    meaning: 'the homes an alteration permit says the building has before the work'
  },
  'homes-after': {
    kinds: ['alteration'],
    event: 'permit-issued',
    figure: 'homesAfter',
    meaning: 'the homes an alteration permit says the building has after the work'
  },
  stories: {
    kinds: ['building', 'alteration'],
    event: 'permit-issued',
    figure: 'stories',
    meaning: 'the stories a building or alteration permit states'
  }
} as const satisfies Record<
  string,
  { kinds: readonly HistoryKind[]; event: HistoryEvent; figure: string; meaning: string }
>;
export type FigureName = keyof typeof FIGURE_NAMES;
const FIGURE_KEYS = Object.keys(FIGURE_NAMES) as [FigureName, ...FigureName[]];

/** The project lines a reader may state (each a line of a project item; a test holds it). */
export const LINE_NAMES = {
  homesEntitled: "the homes of the project's Planning cases, as entitled",
  homesPermitted: "the homes of the project's building permits, as issued",
  homesDelivered: "the sum of the units of every certificate of the project's buildings",
  homesAltered: "the change in homes by the project's alterations (after less before)",
  homesRemoved: "the homes the project's demolitions remove",
  netHomesCompletedHousingProduction:
    "the net homes the City's Housing Production report counts as completed"
} as const;
export type LineName = keyof typeof LINE_NAMES;
const LINE_KEYS = Object.keys(LINE_NAMES) as [LineName, ...LineName[]];

/** The homes a document gives; `day` picks one of several certificates' figures (needed for a certificate). */
export interface ReadFigure {
  thing: Subject;
  figure: FigureName;
  value: number;
  day?: string;
  document: Doc;
  quote: string;
}
/** A line of the project the thing is a member of (for example `homesDelivered`). */
export interface ReadLine {
  thing: Subject;
  line: LineName;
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
    z
      .strictObject({
        thing: subject,
        figure: z.enum(FIGURE_KEYS),
        value: z.number(),
        day: day.optional(),
        document: doc,
        quote
      })
      .superRefine((f, ctx) => {
        if (f.figure === 'homes-on-certificate' && f.day === undefined)
          ctx.addIssue({
            code: 'custom',
            path: ['day'],
            message: 'a certificate figure names the day of its certificate'
          });
      })
  ),
  sites: z.array(z.strictObject({ lot: text, order: z.array(subject).min(1) })),
  lines: z
    .array(
      z.strictObject({
        thing: subject,
        line: z.enum(LINE_KEYS),
        value: z.number(),
        document: doc,
        quote
      })
    )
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
    if (!name.endsWith('.json') || name === ACCEPTED_FILE) continue;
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

/**
 * A difference between a worked reading and the history that the owner has seen: `fault` is the
 * exact line `historyFaults` gives. `source-differs`: a source differs from its document (or says
 * nothing), and the reading stays as read. `owner-to-judge`: a judgement the owner has yet to make.
 * `why` is one line naming both values and the documents.
 */
export interface AcceptedDifference {
  case: string;
  fault: string;
  class: 'source-differs' | 'owner-to-judge';
  why: string;
}
const oneLine = text.regex(/^[^\n\r]*$/, 'must be one line');
const acceptedSchema: z.ZodType<AcceptedDifference[]> = z.array(
  z.strictObject({
    case: text,
    fault: oneLine,
    class: z.enum(['source-differs', 'owner-to-judge']),
    why: oneLine
  })
) as never;

/**
 * The accepted differences (`reference/worked/history/accepted.json`); none when the file is
 * absent. Each is checked: the shape, a case in reference/worked/, no fault of a case listed
 * twice, and no contact detail in a fault or a why.
 */
export function readAcceptedDifferences(repoRoot: string): AcceptedDifference[] {
  const rel = `${WORKED_HISTORY_DIR}/${ACCEPTED_FILE}`;
  const path = join(repoRoot, rel);
  if (!existsSync(path)) return [];
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${rel}: not JSON (${(e as Error).message})`);
  }
  const parsed = acceptedSchema.safeParse(json);
  if (!parsed.success)
    throw new CannotRun(
      `${rel}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`).join('; ')}`
    );
  const cases = new Set(readWorked(repoRoot).map((c) => c.id));
  const seen = new Set<string>();
  parsed.data.forEach((a, i) => {
    if (!cases.has(a.case))
      throw new CannotRun(`${rel}: ${i}: ${a.case} is not a case in reference/worked/`);
    const key = JSON.stringify([a.case, a.fault]);
    if (seen.has(key)) throw new CannotRun(`${rel}: ${i}: a fault of ${a.case} listed twice`);
    seen.add(key);
    for (const piece of [a.fault, a.why]) {
      const found = redactText(piece);
      if (found.email + found.phone > 0)
        throw new CannotRun(`${rel}: ${i}: a contact detail in the text; leave it out`);
    }
  });
  return parsed.data;
}

/**
 * One case's faults against its accepted differences: `unlisted`, the faults no entry lists;
 * `stale`, the entries whose fault no longer occurs. The case holds when both are empty.
 */
export function acceptedOutcome(
  caseId: string,
  faults: string[],
  accepted: AcceptedDifference[]
): { unlisted: string[]; stale: string[] } {
  const listed = new Set(accepted.filter((a) => a.case === caseId).map((a) => a.fault));
  const found = new Set(faults);
  return {
    unlisted: faults.filter((f) => !listed.has(f)),
    stale: [...listed].filter((f) => !found.has(f))
  };
}

/**
 * Throws plainly unless the history's things and projects manifests are both under `dataDir`
 * (`history/things/manifest.json`, `history/projects/manifest.json`), read as the history reads
 * them.
 */
export function committedHistory(dataDir: string): void {
  try {
    readThingsManifest(dataDir);
    readProjectsManifest(dataDir);
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    throw new Error(
      `worked readings exist but the history is not committed (${e.message}): commit it with the readings`,
      { cause: e }
    );
  }
}

const DAY_MS = 86_400_000;
const dayNumber = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY_MS;
const yearOfWhen = (w: When): number => ('day' in w ? Number(w.day.slice(0, 4)) : w.year);
const whenText = (w: When): string => ('day' in w ? w.day : String(w.year));
const list = (xs: string[]): string => xs.join(', ');

/** "an alteration", "an unresolved thing", "a building". */
const kindPhrase = (kind: string): string => {
  const noun = kind === 'unresolved' ? 'unresolved thing' : kind;
  return `${/^[aeiou]/.test(noun) ? 'an' : 'a'} ${noun}`;
};

/** The history's way of naming a thing the reading names. */
const nameOf = (s: Subject): string => thingKey(s);

/** The most assignments the exhaustive pairing tries for one thing's readings of one name. */
export const PAIRING_SEARCH_LIMIT = 10_000;

interface Pairing {
  found: (DerivedItem | null)[];
  /** Set when the assignments exceed the limit and the nearest-first matching was used. */
  fallback: string | null;
}
interface PairOption {
  item: DerivedItem;
  gap: number;
  differs: number;
}
const byId = (x: DerivedItem, y: DerivedItem): number => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/**
 * Pairs readings with history items, one-to-one; an item with no day is taken by none. Readings
 * with a day may take an item within 31 days. Among every assignment of those readings (each
 * reading an item in reach or none, no item twice), it takes one that pairs the most readings;
 * among those, the fewest whose value differs from its item's (a reading with no value never
 * differs); then the smallest total gap in days; then the smallest list of item ids, read in the
 * readings' order by day, then value, with an unpaired reading after any id. Readings equal in
 * day and value are interchangeable, so the result does not depend on the readings' file order.
 * When the assignments (the product of each reading's items in reach plus one) exceed `limit`,
 * the nearest-first matching is used instead (equal value first, then nearest, then id, with
 * augmenting paths: complete whenever a complete assignment exists, but neither of the other
 * guarantees), and `fallback` says so. Each reading with a year then takes a free item of that
 * year, by id. A reading left with none is null.
 */
function assign(
  reads: { day?: string; year?: number; value?: number }[],
  items: DerivedItem[],
  limit: number = PAIRING_SEARCH_LIMIT
): Pairing {
  const options: PairOption[][] = reads.map((r) =>
    r.day === undefined
      ? []
      : items
          .flatMap((item) => {
            if (!item.when || !('day' in item.when)) return [];
            const gap = Math.abs(dayNumber(item.when.day) - dayNumber(r.day!));
            const differs = r.value !== undefined && item.figures.value !== r.value ? 1 : 0;
            return gap <= AGREE_DAYS ? [{ differs, gap, item }] : [];
          })
          .sort((x, y) => x.differs - y.differs || x.gap - y.gap || byId(x.item, y.item))
  );
  const dated = reads.flatMap((r, i) => (r.day === undefined ? [] : [i]));
  const size = dated.reduce((n, i) => n * (options[i].length + 1), 1);
  const holder = new Map<DerivedItem, number>();
  let fallback: string | null = null;
  if (size <= limit) {
    // Readings in day, then value, order: the tie-break list follows it.
    const order = [...dated].sort(
      (a, b) =>
        (reads[a].day! < reads[b].day! ? -1 : reads[a].day! > reads[b].day! ? 1 : 0) ||
        (reads[a].value ?? -Infinity) - (reads[b].value ?? -Infinity) ||
        a - b
    );
    type Score = { paired: number; differs: number; gap: number; ids: string[] };
    const better = (x: Score, y: Score): boolean => {
      if (x.paired !== y.paired) return x.paired > y.paired;
      if (x.differs !== y.differs) return x.differs < y.differs;
      if (x.gap !== y.gap) return x.gap < y.gap;
      for (let k = 0; k < x.ids.length; k++) if (x.ids[k] !== y.ids[k]) return x.ids[k] < y.ids[k];
      return false;
    };
    // An unpaired reading sorts after any id.
    const NONE = '\uffff';
    let best: { score: Score; chosen: (PairOption | null)[] } | null = null;
    const chosen: (PairOption | null)[] = [];
    const used = new Set<DerivedItem>();
    const search = (k: number): void => {
      if (k === order.length) {
        const picked = chosen.filter((c): c is PairOption => c !== null);
        const score: Score = {
          paired: picked.length,
          differs: picked.reduce((n, c) => n + c.differs, 0),
          gap: picked.reduce((n, c) => n + c.gap, 0),
          ids: chosen.map((c) => c?.item.id ?? NONE)
        };
        if (!best || better(score, best.score)) best = { score, chosen: [...chosen] };
        return;
      }
      for (const option of options[order[k]]) {
        if (used.has(option.item)) continue;
        used.add(option.item);
        chosen.push(option);
        search(k + 1);
        chosen.pop();
        used.delete(option.item);
      }
      chosen.push(null);
      search(k + 1);
      chosen.pop();
    };
    search(0);
    const found = best as { chosen: (PairOption | null)[] } | null;
    found?.chosen.forEach((c, k) => {
      if (c) holder.set(c.item, order[k]);
    });
  } else {
    fallback = `paired nearest first: ${size} assignments of ${dated.length} readings exceed the search limit of ${limit}`;
    const place = (read: number, seen: Set<DerivedItem>): boolean => {
      for (const { item } of options[read]) {
        if (seen.has(item)) continue;
        seen.add(item);
        const held = holder.get(item);
        if (held === undefined || place(held, seen)) {
          holder.set(item, read);
          return true;
        }
      }
      return false;
    };
    for (const read of dated) place(read, new Set());
  }
  const taken = new Map<number, DerivedItem>();
  for (const [item, read] of holder) taken.set(read, item);
  reads.forEach((r, read) => {
    if (r.year === undefined) return;
    const item = items
      .filter((i) => i.when && !holder.has(i) && yearOfWhen(i.when) === r.year)
      .sort(byId)[0];
    if (item) {
      holder.set(item, read);
      taken.set(read, item);
    }
  });
  return { found: reads.map((_, read) => taken.get(read) ?? null), fallback };
}
const daysOf = (items: DerivedItem[]): string =>
  list(items.map((i) => (i.when ? whenText(i.when) : 'no day')));

/** The faults of one thing's readings of one event: a free history item for each reading. */
function eventFaults(
  thing: Subject,
  event: HistoryEvent,
  reads: ReadEvent[],
  items: DerivedItem[],
  limit: number
): string[] {
  const head = `${nameOf(thing)} ${event}:`;
  const { found, fallback } = assign(reads, items, limit);
  const faults: string[] = [];
  reads.forEach((e, i) => {
    // Absent holds only when the history has no item for the event at all.
    if (e.absent) {
      if (items.length > 0)
        faults.push(`${head} the history says ${daysOf(items)}, the reading absent`);
      return;
    }
    if (found[i]) return;
    const says = items.length === 0 ? 'absent' : daysOf(items);
    faults.push(`${head} the history says ${says}, the reading ${e.day ?? e.year}`);
  });
  return faults.map((f) => withFallback(f, fallback));
}

/** A fault from a pairing that fell back to the nearest-first matching says so. */
const withFallback = (fault: string, fallback: string | null): string =>
  fallback === null ? fault : `${fault} (${fallback})`;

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
  },
  options: { searchLimit?: number } = {}
): string[] {
  const limit = options.searchLimit ?? PAIRING_SEARCH_LIMIT;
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
  const groupOf = <T extends { thing: Subject }>(reads: T[], by: (r: T) => string): T[][] => {
    const groups = new Map<string, T[]>();
    for (const r of reads)
      groups.set(`${nameOf(r.thing)} ${by(r)}`, [
        ...(groups.get(`${nameOf(r.thing)} ${by(r)}`) ?? []),
        r
      ]);
    return [...groups.values()];
  };
  for (const reads of groupOf(w.events, (e) => e.event)) {
    const found = summaryOf(reads[0].thing);
    if (!found) continue;
    const event = reads[0].event;
    faults.push(
      ...eventFaults(
        reads[0].thing,
        event,
        reads,
        found.events.filter((i) => i.values.event === event),
        limit
      )
    );
  }
  for (const reads of groupOf(w.figures, (f) => f.figure)) {
    const found = summaryOf(reads[0].thing);
    if (!found) continue;
    const name = reads[0].figure;
    const where = FIGURE_NAMES[name];
    const kind = found.thing.values.kind as HistoryKind;
    if (!(where.kinds as readonly string[]).includes(kind)) {
      faults.push(
        `${nameOf(reads[0].thing)} ${name}: ${kindPhrase(kind)} is not ${where.kinds.map(kindPhrase).join(' or ')}, which the figure is of`
      );
      continue;
    }
    const items = found.figures.filter(
      (i) => i.values.event === where.event && i.values.figure === where.figure
    );
    // A reading with no day is held against any item of the name; one with a day, one-to-one.
    const { found: matched, fallback } = assign(
      reads.map((r) => ({ day: r.day, value: r.value })),
      items,
      limit
    );
    const figureFaults: string[] = [];
    reads.forEach((f, i) => {
      const label = `${nameOf(f.thing)} ${name}${f.day ? ` ${f.day}` : ''}`;
      if (f.day === undefined) {
        if (items.some((i2) => i2.figures.value === f.value)) return;
        const says =
          items.length === 0 ? 'absent' : list(items.map((i2) => String(i2.figures.value)));
        figureFaults.push(`${label}: the history says ${says}, the reading ${f.value}`);
        return;
      }
      const hit = matched[i];
      if (hit) {
        if (hit.figures.value !== f.value)
          figureFaults.push(
            `${label}: the history says ${hit.figures.value}, the reading ${f.value}`
          );
        return;
      }
      if (items.length === 0) {
        figureFaults.push(`${label}: the history says absent, the reading ${f.value}`);
        return;
      }
      const near = items.some(
        (it) =>
          it.when &&
          'day' in it.when &&
          Math.abs(dayNumber(it.when.day) - dayNumber(f.day!)) <= AGREE_DAYS
      );
      figureFaults.push(
        `${label}: the history has none ${near ? 'left ' : ''}within ${AGREE_DAYS} days (${daysOf(items)}), the reading ${f.value}`
      );
    });
    faults.push(...figureFaults.map((f) => withFallback(f, fallback)));
  }
  for (const s of w.sites) {
    const item = of.site(s.lot);
    if (!item) {
      faults.push(`lot ${s.lot} order: the history holds no such site`);
      continue;
    }
    // Only the keys, in order: a reading's `{type, id}` carries no kind and no events.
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
