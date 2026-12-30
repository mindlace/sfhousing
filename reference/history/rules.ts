import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import { IMAGE_SOURCES, type ImageSource } from '../imagery/files';
import { EVENT_KINDS, type EventKind } from '../lib/claim';
import { IMAGERY_EVENTS, type ImageryEvent } from './imagery';
import { AREA_SIDES, type AreaSide } from '../lib/uses';
import { HISTORY_EVENTS, HISTORY_KINDS, type HistoryEvent, type HistoryKind } from './kinds';

export const HISTORY_RULE_PATHS = {
  events: 'reference/rules/history-events.json',
  figures: 'reference/rules/history-figures.json',
  inspections: 'reference/rules/history-inspections.json',
  contradictions: 'reference/rules/history-contradictions.json',
  unused: 'reference/rules/history-unused.json',
  notHomes: 'reference/rules/history-not-homes.json',
  newStructure: 'reference/rules/history-new-structure.json',
  areaWords: 'reference/rules/history-area-words.json',
  space: 'reference/rules/history-space.json',
  floorArea: 'reference/rules/history-floor-area.json',
  imagery: 'reference/rules/history-imagery.json'
} as const;

/** A claim this row reads: by source, the claim's event and field, and optionally its values. */
export interface ClaimMatch {
  source: string;
  event: EventKind;
  field: string | null;
  values?: Record<string, string[]>;
  /** Names of `values` keys the claim must not carry, or carry as an empty string. */
  absent?: string[];
}
/**
 * A speaker of the events table. `fallback`: the speaker speaks to the event only when no claim
 * of the thing read by a speaker before it that is not a fallback is plausible and dated (a day or
 * a year); otherwise its claims are neither candidates nor in `from`, and are set aside as
 * `fallback-not-needed`. Fallback speakers in a row stand in together.
 */
export type EventSpeaker = ClaimMatch & { fallback?: true };
export interface EventRow {
  kind: HistoryKind;
  event: HistoryEvent;
  pick: 'preference' | 'earliest';
  /** In order of preference. */
  speaks: EventSpeaker[];
  /** One event per speaking claim (identical claims once): the certificates. */
  each?: true;
  /** Inspections, kept only when the inspections table marks the code on site. */
  onSite?: true;
  /** The ended event: values.how is read from this value key of the picked claim. */
  how?: string;
  /**
   * One event per year the speaking claims name, with every claim of that year in `from`
   * (the State's yearly reports). Not together with `each`.
   */
  groupBy?: 'year';
}
export interface EventsTable {
  version: number;
  rows: EventRow[];
  /** Claims that speak to no event, each with why: the table's own account of what it leaves. */
  noEvent: (ClaimMatch & { why: string })[];
}
export interface FigureRow {
  kind: HistoryKind;
  event: HistoryEvent;
  figure: string;
  speaks: (ClaimMatch & { figure: string })[];
}
export interface FiguresTable {
  version: number;
  rows: FigureRow[];
}
/** The figure of the City's office limit: square feet approved, below zero when taken back. */
export const OFFICE_FIGURE = 'officeAllocated';
/** A speaker for floor area: a claim's figure of the row's own name, or the thing's words. */
export type AreaSpeaker = ClaimMatch | { words: true };
/**
 * Who speaks for floor area. A row gives each use's figure on its side (`areaFigure`), or the
 * office limit's own figure, at its event, else at `else` where the thing lacks that event.
 */
export interface FloorAreaRow {
  kind: HistoryKind;
  event: HistoryEvent;
  else?: HistoryEvent;
  side?: AreaSide;
  figure?: typeof OFFICE_FIGURE;
  /** In order of preference. */
  speaks: AreaSpeaker[];
}
export interface FloorAreaTable {
  version: number;
  rows: FloorAreaRow[];
}
export interface InspectionsTable {
  version: number;
  coverageFrom: string;
  visitResults: string[];
  codes: Record<string, { label: string; onSite: boolean }>;
}
export interface ContradictionRow {
  id: string;
  /** The ended event's how values this row reads. */
  endings: string[];
  /** Any of these events resolved contradicts the ending. */
  against: HistoryEvent[];
  wins: 'delivered' | 'ended';
}
export interface ContradictionsTable {
  version: number;
  rows: ContradictionRow[];
}
export const UNUSED_REASONS = [
  'placeholder',
  'cannot-be-right',
  'not-homes',
  'speaks-to-no-event',
  'not-a-thing-resolved',
  'before-coverage',
  'fallback-not-needed'
] as const;
export type UnusedReason = (typeof UNUSED_REASONS)[number];
export interface UnusedTable {
  version: number;
  reasons: { id: UnusedReason; says: string }[];
}
export interface NotHomesTable {
  version: number;
  /** The pinned model the question is asked of. */
  model: string;
  /** Claim figure names that are homes figures: each is asked about. */
  homesFigures: string[];
  /**
   * By headline figure, the figures of the same claim that break it down. A claim left out for a
   * headline figure loses these with it; a figure in no list is carried by nothing, and a
   * breakdown figure goes only with the headline it belongs to.
   */
  carries: Record<string, string[]>;
  /** What each homes figure means, for the question's wording. */
  meanings: Record<string, string>;
  /** What the fields of the state are, given once in the request's state. */
  guide: string;
  /** The question: a template with {source}, {figure}, {meaning}, {value} and {claims}. */
  instructions: string;
  /** A figure is left out at or below 1 minus this chance of dwellings; null leaves none out. */
  bar: number | null;
}
/** Whether an alteration puts up a new structure (reference/history/new-structure.ts). */
export interface NewStructureTable {
  version: number;
  /** The pinned model the question is asked of. */
  model: string;
  /** An alteration from no homes is asked when it adds at least this many. */
  minGain: number;
  /** What the fields of the state are, given once in the request's state. */
  guide: string;
  /** The question, asked as written. */
  instructions: string;
  /** A chance at or above this is a new structure; null draws every one as an alteration. */
  bar: number | null;
}
/** What a number of square feet in a description measures (reference/history/area-words.ts). */
export interface AreaWordsTable {
  version: number;
  /** The pinned model the questions are asked of. */
  model: string;
  /** What the fields of the state are, given once in the request's state. */
  guide: string;
  /** The three questions of each number; each `instructions` names it as `{number}`. */
  questions: {
    counts: { instructions: string; false: string };
    side: {
      instructions: string;
      criteria: Record<'added' | 'removed' | 'converted' | 'whole_after' | 'whole_before', string>;
    };
    /** The uses are described by `USE_HOLDS`; `parking` is the one choice beside them. */
    use: { instructions: string; parking: string };
    /** Added to each where the number's text stands more than once; quotes it as `{words}`. */
    repeated: string;
  };
  /** A number is kept at or above it, by `counts` times its side's chance; null keeps none. */
  keptBar: number | null;
  /** A use under this is unknown; null calls every use unknown. */
  useBar: number | null;
}
/** The four questions asked of what a permit does to floor area and use. */
type OfSpaceQuestions<T> = Record<
  'adds_floor_area' | 'removes_floor_area' | 'changes_use' | 'homes_from_garage',
  T
>;
/** What a permit does to floor area and use (reference/history/space.ts). */
export interface SpaceTable {
  version: number;
  /** The pinned model the questions are asked of. */
  model: string;
  /** What the fields of the state are, given once in the request's state. */
  guide: string;
  /** `{uses}` in `instructions` is the seven uses and what each holds; `false` says what is a no. */
  questions: OfSpaceQuestions<{ instructions: string; false?: string }>;
  /** Asked of each use on each side: `{use}` is its name and what it holds. */
  uses: { before: string; after: string };
  /** A chance at or above it is a yes; null calls every permit unsure. */
  bars: OfSpaceQuestions<number | null>;
  /** From this up to the bar a permit is unsure, under it a no; null exactly where the bar is. */
  unsureFrom: OfSpaceQuestions<number | null>;
  /** A use is held at or above it; null gives no use. */
  useBar: number | null;
}
/** How a site's image readings become ranged events (reference/history/imagery.ts). */
export interface ImageryTable {
  version: number;
  /** Same-day readings are ordered by this; every source once. */
  sourceOrder: ImageSource[];
  /** Whether a source can see work under way; a satellite pass never can. */
  seesWork: Record<ImageSource, boolean>;
  /** A stop: at least minImages idle readings in a row, at least minMonths first to last. */
  stop: { minImages: number; minMonths: number };
  /** A permit day agrees with an image range within this many days of it. */
  agreeDays: number;
  /** Which image event each permit event is compared with. */
  againstPermit: { imagery: ImageryEvent; permit: HistoryEvent }[];
}
export interface HistoryRules {
  events: EventsTable;
  figures: FiguresTable;
  inspections: InspectionsTable;
  contradictions: ContradictionsTable;
  unused: UnusedTable;
  notHomes: NotHomesTable;
  newStructure: NewStructureTable;
  areaWords: AreaWordsTable;
  space: SpaceTable;
  floorArea: FloorAreaTable;
  imagery: ImageryTable;
}

const text = z.string().min(1);
const version = z.number().int().positive();
const kind = z.enum(HISTORY_KINDS);
const event = z.enum(HISTORY_EVENTS);
const match = {
  source: text,
  event: z.enum(EVENT_KINDS),
  field: z.string().min(1).nullable(),
  values: z.record(text, z.array(z.string()).min(1)).optional(),
  absent: z.array(text).min(1).optional()
};
/** True when a key is both in `values` and in `absent`; the match is read by its checked fields. */
function keyInBoth(m: object): boolean {
  const absent = 'absent' in m && Array.isArray(m.absent) ? m.absent : [];
  const values = 'values' in m && typeof m.values === 'object' && m.values ? m.values : {};
  return absent.some((key) => key in values);
}
/** A claim match with the fields a row adds; a key is in `values` or `absent`, not both. */
const claimMatch = <T extends z.ZodRawShape>(extra: T) =>
  z.strictObject({ ...match, ...extra }).refine((m) => !keyInBoth(m), {
    path: ['absent'],
    message: 'a key is in values or absent, not both'
  });
const eventsSchema = z.strictObject({
  version,
  rows: z.array(
    z
      .strictObject({
        kind,
        event,
        pick: z.enum(['preference', 'earliest']),
        speaks: z.array(claimMatch({ fallback: z.literal(true).optional() })).min(1),
        each: z.literal(true).optional(),
        onSite: z.literal(true).optional(),
        how: text.optional(),
        groupBy: z.literal('year').optional()
      })
      .refine((r) => !(r.each && r.groupBy), {
        path: ['groupBy'],
        message: 'a row has each or groupBy, not both'
      })
      .refine((r) => r.speaks[0]?.fallback !== true, {
        path: ['speaks', 0, 'fallback'],
        message: 'a fallback speaker needs a speaker before it that is not a fallback'
      })
      .refine((r) => !((r.each || r.groupBy) && r.speaks.some((m) => m.fallback)), {
        path: ['speaks'],
        message: 'a row of one event per claim or year has no fallback speaker'
      })
  ),
  noEvent: z.array(claimMatch({ why: text }))
});
const figuresSchema = z.strictObject({
  version,
  rows: z.array(
    z.strictObject({
      kind,
      event,
      figure: text,
      speaks: z.array(claimMatch({ figure: text })).min(1)
    })
  )
});
const floorAreaSchema = z.strictObject({
  version,
  rows: z.array(
    z
      .strictObject({
        kind,
        event,
        else: event.optional(),
        side: z.enum(AREA_SIDES).optional(),
        figure: z.literal(OFFICE_FIGURE).optional(),
        speaks: z
          .array(z.union([z.strictObject({ words: z.literal(true) }), claimMatch({})]))
          .min(1)
      })
      .refine((r) => (r.side === undefined) !== (r.figure === undefined), {
        path: ['side'],
        message: 'a row has a side or a figure, one of them'
      })
  )
});
/** No two rows of one kind, event and side or figure: they would write items with one id. */
function checkFloorArea(t: FloorAreaTable): void {
  const seen = new Set<string>();
  t.rows.forEach((r, i) => {
    for (const event of [r.event, ...(r.else ? [r.else] : [])]) {
      const name = `${r.kind} ${event} ${r.side ?? r.figure}`;
      if (seen.has(name))
        throw new CannotRun(`${HISTORY_RULE_PATHS.floorArea}: rows.${i}: a second row of ${name}`);
      seen.add(name);
    }
  });
}
const inspectionsSchema = z.strictObject({
  version,
  coverageFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  visitResults: z.array(text).min(1),
  codes: z.record(text, z.strictObject({ label: text, onSite: z.boolean() }))
});
const contradictionsSchema = z.strictObject({
  version,
  rows: z.array(
    z.strictObject({
      id: text,
      endings: z.array(text).min(1),
      against: z.array(event).min(1),
      wins: z.enum(['delivered', 'ended'])
    })
  )
});
const unusedSchema = z.strictObject({
  version,
  reasons: z.array(z.strictObject({ id: z.enum(UNUSED_REASONS), says: text }))
});
const notHomesSchema = z.strictObject({
  version,
  model: z.string().regex(/^jev-\d+\.\d+\.\d+$/, 'must be a pinned model such as jev-1.14.0'),
  homesFigures: z.array(text).min(1),
  carries: z.record(text, z.array(text).min(1)),
  meanings: z.record(text, text),
  guide: text,
  instructions: text,
  bar: z.number().min(0).max(1).nullable()
});
const newStructureSchema = z.strictObject({
  version,
  model: z.string().regex(/^jev-\d+\.\d+\.\d+$/, 'must be a pinned model such as jev-1.14.0'),
  minGain: z.number().int().positive(),
  guide: text,
  instructions: text,
  bar: z.number().min(0).max(1).nullable()
});
/** A question's words: `{number}`, and no other placeholder. */
const naming = text
  .refine((s) => s.includes('{number}'), 'no {number}')
  .refine((s) => !/\{(?!number\})/.test(s), '{number} is the only placeholder');
const quoting = text
  .refine((s) => s.includes('{words}'), 'no {words}')
  .refine(
    (s) => !/\{(?!number\}|words\})/.test(s),
    '{number} and {words} are the only placeholders'
  );
const bar = z.number().min(0).max(1).nullable();
const areaWordsSchema = z.strictObject({
  version,
  model: z.string().regex(/^jev-\d+\.\d+\.\d+$/, 'must be a pinned model such as jev-1.14.0'),
  guide: text,
  questions: z.strictObject({
    counts: z.strictObject({ instructions: naming, false: text }),
    side: z.strictObject({
      instructions: naming,
      criteria: z.strictObject({
        added: text,
        removed: text,
        converted: text,
        whole_after: text,
        whole_before: text
      })
    }),
    use: z.strictObject({ instructions: naming, parking: text }),
    repeated: quoting
  }),
  keptBar: bar,
  useBar: bar
});
const ofSpaceQuestions = <T extends z.ZodType>(each: T) =>
  z.strictObject({
    adds_floor_area: each,
    removes_floor_area: each,
    changes_use: each,
    homes_from_garage: each
  });
const usePlaced = text.refine((s) => s.includes('{use}'), 'no {use}');
const spaceSchema = z.strictObject({
  version,
  model: z.string().regex(/^jev-\d+\.\d+\.\d+$/, 'must be a pinned model such as jev-1.14.0'),
  guide: text,
  questions: ofSpaceQuestions(z.strictObject({ instructions: text, false: text.optional() })),
  uses: z.strictObject({ before: usePlaced, after: usePlaced }),
  bars: ofSpaceQuestions(bar),
  unsureFrom: ofSpaceQuestions(bar),
  useBar: bar
});
function checkSpace(t: SpaceTable): void {
  const path = HISTORY_RULE_PATHS.space;
  if (!t.questions.changes_use.instructions.includes('{uses}'))
    throw new CannotRun(`${path}: questions.changes_use.instructions: no {uses}`);
  for (const q of Object.keys(t.bars) as (keyof SpaceTable['bars'])[]) {
    const from = t.unsureFrom[q];
    const top = t.bars[q];
    if ((from === null) !== (top === null) || (from ?? 0) > (top ?? 0))
      throw new CannotRun(`${path}: unsureFrom.${q}: must be set with the bar and not above it`);
  }
}
/** The questions on floor area and use and their bars, checked. */
export function readSpaceTable(repoRoot: string): SpaceTable {
  const table = readTable(repoRoot, HISTORY_RULE_PATHS.space, spaceSchema);
  checkSpace(table);
  return table;
}
export const NOT_HOMES_PLACEHOLDERS = [
  '{source}',
  '{figure}',
  '{meaning}',
  '{value}',
  '{claims}'
] as const;
function checkNotHomes(t: NotHomesTable): void {
  const path = HISTORY_RULE_PATHS.notHomes;
  for (const f of t.homesFigures)
    if (!t.meanings[f]) throw new CannotRun(`${path}: meanings.${f}: missing`);
  for (const f of Object.keys(t.meanings))
    if (!t.homesFigures.includes(f))
      throw new CannotRun(`${path}: meanings.${f}: not a homes figure`);
  for (const [head, list] of Object.entries(t.carries)) {
    if (!t.homesFigures.includes(head))
      throw new CannotRun(`${path}: carries.${head}: not a homes figure`);
    if (list.includes(head)) throw new CannotRun(`${path}: carries.${head}: carries itself`);
  }
  for (const p of NOT_HOMES_PLACEHOLDERS)
    if (!t.instructions.includes(p)) throw new CannotRun(`${path}: instructions: no ${p}`);
}

const imagerySchema = z.strictObject({
  version,
  sourceOrder: z.array(z.enum(IMAGE_SOURCES)),
  seesWork: z.strictObject(
    Object.fromEntries(IMAGE_SOURCES.map((s) => [s, z.boolean()])) as Record<
      ImageSource,
      z.ZodBoolean
    >
  ),
  stop: z.strictObject({
    minImages: z.number().int().min(2, 'a stop needs at least two images'),
    minMonths: z.number().int().positive()
  }),
  agreeDays: z.number().int().nonnegative(),
  againstPermit: z.array(z.strictObject({ imagery: z.enum(IMAGERY_EVENTS), permit: event }))
});
function checkImagery(t: ImageryTable): void {
  const path = HISTORY_RULE_PATHS.imagery;
  for (const source of IMAGE_SOURCES) {
    const count = t.sourceOrder.filter((s) => s === source).length;
    if (count === 0) throw new CannotRun(`${path}: sourceOrder: misses ${source}`);
    if (count > 1) throw new CannotRun(`${path}: sourceOrder: names ${source} twice`);
  }
  if (t.seesWork['sentinel-2'])
    throw new CannotRun(`${path}: seesWork.sentinel-2: a satellite pass never sees work`);
}

function readTable<T>(repoRoot: string, path: string, schema: z.ZodType<T>): T {
  let raw: string;
  try {
    raw = readFileSync(join(repoRoot, path), 'utf8');
  } catch (e) {
    throw new CannotRun(`${path}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new CannotRun(`${path}: not JSON (${(e as Error).message})`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (i) => `${i.path.join('.') || '(file)'}: ${i.message}`
    );
    throw new CannotRun(`${path}: ${problems.join('; ')}`);
  }
  return parsed.data;
}

/**
 * No two rows of one kind and event (events) or of one kind, event and figure (figures): they
 * would write items with one id. No row reads one claim match twice, with or without the fallback
 * flag.
 */
function checkUnique(
  path: string,
  rows: { kind: string; event: string; figure?: string; speaks: ClaimMatch[] }[],
  what: string
): void {
  const seen = new Map<string, number>();
  rows.forEach((row, i) => {
    const key = JSON.stringify([row.kind, row.event, row.figure ?? null]);
    const first = seen.get(key);
    if (first !== undefined)
      throw new CannotRun(
        `${path}: rows.${i}: a second row of ${[row.kind, row.event, row.figure].filter(Boolean).join(' ')}, the same ${what} as rows.${first}`
      );
    seen.set(key, i);
    const matches = new Map<string, number>();
    row.speaks.forEach((m, j) => {
      const text = JSON.stringify(sortedMatch(m));
      const earlier = matches.get(text);
      if (earlier !== undefined)
        throw new CannotRun(
          `${path}: rows.${i}.speaks.${j}: the same source, event, field and values as speaks.${earlier}`
        );
      matches.set(text, j);
    });
  });
}
const sortedMatch = (m: object): unknown =>
  Object.fromEntries(
    Object.entries(m)
      .filter(([key]) => key !== 'fallback')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );

/** Reads and checks them all; any problem is CannotRun naming the file and field. */
export function readHistoryRules(repoRoot: string): HistoryRules {
  const unused = readTable(repoRoot, HISTORY_RULE_PATHS.unused, unusedSchema) as UnusedTable;
  if (unused.reasons.map((r) => r.id).join() !== UNUSED_REASONS.join())
    throw new CannotRun(
      `${HISTORY_RULE_PATHS.unused}: reasons: must be exactly ${UNUSED_REASONS.join(', ')}, in that order`
    );
  const events = readTable(repoRoot, HISTORY_RULE_PATHS.events, eventsSchema) as EventsTable;
  checkUnique(HISTORY_RULE_PATHS.events, events.rows, 'kind and event');
  const figures = readTable(repoRoot, HISTORY_RULE_PATHS.figures, figuresSchema) as FiguresTable;
  checkUnique(HISTORY_RULE_PATHS.figures, figures.rows, 'kind, event and figure');
  const contradictions = readTable(
    repoRoot,
    HISTORY_RULE_PATHS.contradictions,
    contradictionsSchema
  ) as ContradictionsTable;
  const hows = new Set<string>();
  for (const r of events.rows)
    if (r.event === 'ended' && r.how)
      for (const m of r.speaks) for (const v of m.values?.[r.how] ?? []) hows.add(v);
  contradictions.rows.forEach((row, i) =>
    row.endings.forEach((e, j) => {
      if (!hows.has(e))
        throw new CannotRun(
          `${HISTORY_RULE_PATHS.contradictions}: rows.${i}.endings.${j}: '${e}' is not a how value of an ended row`
        );
    })
  );
  const notHomes = readTable(repoRoot, HISTORY_RULE_PATHS.notHomes, notHomesSchema);
  checkNotHomes(notHomes);
  const newStructure = readTable(
    repoRoot,
    HISTORY_RULE_PATHS.newStructure,
    newStructureSchema
  ) as NewStructureTable;
  const areaWords = readTable(repoRoot, HISTORY_RULE_PATHS.areaWords, areaWordsSchema);
  const space = readSpaceTable(repoRoot);
  const floorArea = readTable(repoRoot, HISTORY_RULE_PATHS.floorArea, floorAreaSchema);
  checkFloorArea(floorArea);
  const imagery = readTable(repoRoot, HISTORY_RULE_PATHS.imagery, imagerySchema) as ImageryTable;
  checkImagery(imagery);
  return {
    events,
    figures,
    inspections: readTable(repoRoot, HISTORY_RULE_PATHS.inspections, inspectionsSchema),
    contradictions,
    unused,
    notHomes,
    newStructure,
    areaWords,
    space,
    floorArea,
    imagery
  };
}

/** Whether a claim is one this row reads: source, event and field equal, each named value in its list, each absent key missing or empty. */
export function matches(
  m: ClaimMatch,
  c: { source: string; event: EventKind; field: string | null; values: Record<string, string> }
): boolean {
  if (m.source !== c.source || m.event !== c.event || m.field !== c.field) return false;
  for (const [key, allowed] of Object.entries(m.values ?? {})) {
    const got = c.values[key];
    if (got === undefined || !allowed.includes(got)) return false;
  }
  for (const key of m.absent ?? []) if (c.values[key]) return false;
  return true;
}
