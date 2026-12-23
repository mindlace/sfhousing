/**
 * The history page's file: its contract and its schema (docs/dev/history-page.md, "The page
 * file"). Two parts. The record is what any source supplies, facts by lot and thing, with no shape
 * and no engine type; the shapes are the page's own join with the dataset. Panel details sit in
 * bucket files read on demand.
 */
import { z } from 'zod';
import type { TypologyId } from '$lib/generator/types';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { isDayText, isMonthText, type DayText, type Recorded } from './days';

export const HISTORY_FORM = 1;

export interface ImageEvent {
  event:
    | 'old-building-gone'
    | 'site-cleared'
    | 'work-seen'
    | 'structure-seen'
    | 'work-stopped'
    | 'work-resumed'
    | 'finished-seen';
  /** The earlier image of the range; null when there is none. */
  after: Recorded | null;
  /** The later image: the event's day. */
  by: Recorded;
  /** On a stop that no image showed work or a structure before: the record's mark. */
  noWorkSeenBefore?: true;
}

export interface DocumentEvent {
  stated: 'ground-broken' | 'paused' | 'resumed';
  by: Recorded;
}

interface Base {
  id: string;
  project: string;
  lots: string[];
  /** A stated ending (withdrawn, expired, cancelled ...); day null when undated. */
  ended?: { how: string; day: DayText | null };
}

/** The City's Housing Production list for one permit: its 'completed' row. */
export interface CityCount {
  netHomes: number;
  day: DayText;
}

export interface NewBuilding extends Base {
  kind: 'building';
  filedAs: 'building' | 'alteration';
  homes: number | null;
  stories: number | null;
  filed?: DayText;
  approved?: DayText;
  issued?: DayText;
  authorised?: DayText;
  workBegan?: DayText;
  /** The first certificate, else the permit's completed day; never later than a dated certificate. */
  delivered?: DayText;
  certificates: { day: DayText | null; homes: number }[];
  images: ImageEvent[];
  documents: DocumentEvent[];
  imageRead: boolean;
  /** The other permits of one building. */
  oneBuilding?: string[];
  homesPermitted: number | null;
  finalCertificate?: DayText;
  city?: CityCount;
  /** Filed as an alteration: its homes before and after. */
  before?: number | null;
  after?: number | null;
}

export interface Alteration extends Base {
  kind: 'alteration';
  before: number | null;
  after: number | null;
  completed?: DayText;
  issued?: DayText;
  /** Absent: the City's list does not name the permit; no tag, no homes. */
  city?: CityCount;
}

export interface Demolition extends Base {
  kind: 'demolition';
  issued?: DayText;
  completed?: DayText;
  homesRemoved: number | null;
  city?: CityCount;
}

export interface PlanningCase extends Base {
  kind: 'case';
  filed?: DayText;
  approved?: DayText;
  homesAppliedFor: number;
  /** Every member event day, for the two-year rule. */
  events: DayText[];
}

export type Thing = NewBuilding | Alteration | Demolition | PlanningCase;

export interface LotFacts {
  lot: string;
  cleared?: Recorded;
  oldBuildingGone?: Recorded;
}

export interface Project {
  id: string;
  name: string;
  /** The panel bucket that holds its things' details. */
  bucket: number;
  things: Thing[];
}

export interface HistoryRecord {
  form: 1;
  recordDate: DayText;
  rulerStart: '2005-01-01';
  source: { thingsKey: string; projectsKey: string };
  projects: Project[];
  lots: LotFacts[];
}

/** Decimetre offsets east and north of an anchor, delta-coded: x0, y0, x1 - x0, y1 - y0, ... */
export type EncodedRing = number[];

export interface HistoryShapes {
  datasetVersion: string;
  tileSurveyDay: DayText;
  /**
   * `shared`: a lot of the build's hand list, where a new building is a small part of what stands
   * there (ruling R81): every building on it is shared, so nothing on it hides the tile buildings.
   * `twins`: lots outside the file whose tile buildings are this lot's, box for box (the dataset
   * gives one building under two lot ids): hidden with this lot.
   */
  lots: Record<
    string,
    {
      ring: EncodedRing;
      anchor: [number, number];
      tileTopM: number | null;
      shared?: true;
      twins?: string[];
    }
  >;
  /** By building thing id; rings around the anchor of the building's first lot. */
  buildings: Record<
    string,
    {
      by: 'survey' | 'generator' | 'lot';
      typology: TypologyId;
      stories: number;
      /**
       * `ground`, on a shape copied from a surveyed building only: that building's stored ground
       * and the lowest point of it, NAVD88 metres. Without it the part stands on the ground under
       * its ring.
       */
      parts: { ring: EncodedRing; topM: number; ground?: [groundM: number, groundMinM: number] }[];
      /**
       * Of the build's hand list (ruling R87): it stays drawn in this shape and never hands over
       * to the tile building, whose parts on its lots are not it.
       */
      staysDrawn?: true;
    }
  >;
  /**
   * By building thing id, the demolitions of the build's hand list that do not end it: a
   * neighbour's, on a lot they share (ruling R85). Absent when the list names none.
   */
  outlives?: Record<string, string[]>;
}

export interface HistoryFile {
  record: HistoryRecord;
  shapes: HistoryShapes;
}

export interface PanelThing {
  id: string;
  events: {
    event: string;
    when: Recorded | null;
    range?: { after: Recorded | null };
    support: string;
    sources: { name: string; link?: string; title?: string; quote?: string }[];
  }[];
}

/** A page file or panel bucket that does not hold to the contract; `path` names the field. */
export class HistoryFormatError extends Error {
  constructor(
    readonly path: string,
    why: string
  ) {
    super(`${path}: ${why}`);
    this.name = 'HistoryFormatError';
  }
}

const IDENT_RE = /^[A-Za-z_$][\w$]*$/;

/** A zod path as code would write it: record.projects[3].things[0].kind, buildings["permit:1"]. */
function pathText(path: readonly PropertyKey[]): string {
  let out = '';
  for (const seg of path) {
    if (typeof seg === 'number') out += `[${seg}]`;
    else if (typeof seg === 'string' && IDENT_RE.test(seg)) out += out === '' ? seg : `.${seg}`;
    else out += `[${JSON.stringify(String(seg))}]`;
  }
  return out === '' ? '(root)' : out;
}

function issueText(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys') return `unknown key ${issue.keys.join(', ')}`;
  if (issue.code === 'invalid_union' && 'discriminator' in issue)
    return `unknown ${String(issue.discriminator)}`;
  return issue.message;
}

function parseWith<T>(schema: z.ZodType<T>, json: unknown): T {
  const result = schema.safeParse(json);
  if (result.success) return result.data;
  const first = result.error.issues[0];
  let path = pathText(first.path);
  // A discriminated union with no matching branch names the discriminator's field.
  if (first.code === 'invalid_union' && 'discriminator' in first) {
    const key = String(first.discriminator);
    if (first.path[first.path.length - 1] !== key) path = pathText([...first.path, key]);
  }
  const more = result.error.issues.length - 1;
  throw new HistoryFormatError(path, issueText(first) + (more > 0 ? ` (and ${more} more)` : ''));
}

const DayTextSchema = z.string().refine(isDayText, 'expected a calendar day, YYYY-MM-DD');
const MonthSchema = z.string().refine(isMonthText, 'expected a month, YYYY-MM');
const Count = z.number().int().nonnegative();

const RecordedSchema = z
  .strictObject({
    day: DayTextSchema.optional(),
    month: MonthSchema.optional(),
    year: z.number().int().min(1800).max(2200).optional()
  })
  .refine(
    (w) => [w.day, w.month, w.year].filter((v) => v !== undefined).length === 1,
    'expected exactly one of day, month and year'
  );

const CityCountSchema = z.strictObject({ netHomes: z.number().int(), day: DayTextSchema });

const ImageEventSchema = z.strictObject({
  event: z.enum([
    'old-building-gone',
    'site-cleared',
    'work-seen',
    'structure-seen',
    'work-stopped',
    'work-resumed',
    'finished-seen'
  ]),
  after: RecordedSchema.nullable(),
  by: RecordedSchema,
  noWorkSeenBefore: z.literal(true).optional()
});

const DocumentEventSchema = z.strictObject({
  stated: z.enum(['ground-broken', 'paused', 'resumed']),
  by: RecordedSchema
});

const base = {
  id: z.string().min(1),
  project: z.string().min(1),
  lots: z.array(z.string().min(1)).min(1),
  ended: z.strictObject({ how: z.string().min(1), day: DayTextSchema.nullable() }).optional()
};

const NewBuildingSchema = z.strictObject({
  ...base,
  kind: z.literal('building'),
  filedAs: z.enum(['building', 'alteration']),
  homes: Count.nullable(),
  stories: Count.nullable(),
  filed: DayTextSchema.optional(),
  approved: DayTextSchema.optional(),
  issued: DayTextSchema.optional(),
  authorised: DayTextSchema.optional(),
  workBegan: DayTextSchema.optional(),
  delivered: DayTextSchema.optional(),
  certificates: z.array(z.strictObject({ day: DayTextSchema.nullable(), homes: Count })),
  images: z.array(ImageEventSchema),
  documents: z.array(DocumentEventSchema),
  imageRead: z.boolean(),
  oneBuilding: z.array(z.string().min(1)).min(1).optional(),
  homesPermitted: Count.nullable(),
  finalCertificate: DayTextSchema.optional(),
  city: CityCountSchema.optional(),
  before: Count.nullable().optional(),
  after: Count.nullable().optional()
});

const AlterationSchema = z.strictObject({
  ...base,
  kind: z.literal('alteration'),
  before: Count.nullable(),
  after: Count.nullable(),
  completed: DayTextSchema.optional(),
  issued: DayTextSchema.optional(),
  city: CityCountSchema.optional()
});

const DemolitionSchema = z.strictObject({
  ...base,
  kind: z.literal('demolition'),
  issued: DayTextSchema.optional(),
  completed: DayTextSchema.optional(),
  homesRemoved: Count.nullable(),
  city: CityCountSchema.optional()
});

const PlanningCaseSchema = z.strictObject({
  ...base,
  kind: z.literal('case'),
  filed: DayTextSchema.optional(),
  approved: DayTextSchema.optional(),
  homesAppliedFor: Count,
  events: z.array(DayTextSchema)
});

const ThingSchema = z.discriminatedUnion('kind', [
  NewBuildingSchema,
  AlterationSchema,
  DemolitionSchema,
  PlanningCaseSchema
]);

const RecordSchema = z.strictObject({
  form: z.literal(HISTORY_FORM),
  recordDate: DayTextSchema,
  rulerStart: z.literal('2005-01-01'),
  source: z.strictObject({ thingsKey: z.string().min(1), projectsKey: z.string().min(1) }),
  projects: z.array(
    z.strictObject({
      id: z.string().min(1),
      name: z.string().min(1),
      bucket: Count,
      things: z.array(ThingSchema).min(1)
    })
  ),
  lots: z.array(
    z.strictObject({
      lot: z.string().min(1),
      cleared: RecordedSchema.optional(),
      oldBuildingGone: RecordedSchema.optional()
    })
  )
});

const RingSchema = z
  .array(z.number().int())
  .refine((r) => r.length >= 6 && r.length % 2 === 0, 'expected 3 or more x, y pairs');

const TYPOLOGIES = ['adu', 'plex', 'walkup', 'podium', 'midrise', 'tower'] as const;
// Holds the list to the generator's type: a typology added there fails here.
const typologiesAreAll: [TypologyId] extends [(typeof TYPOLOGIES)[number]] ? true : never = true;
void typologiesAreAll;

const ShapesSchema = z.strictObject({
  datasetVersion: z.string().min(1),
  tileSurveyDay: DayTextSchema,
  lots: z.record(
    z.string().min(1),
    z.strictObject({
      ring: RingSchema,
      anchor: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
      tileTopM: z.number().nonnegative().nullable(),
      shared: z.literal(true).optional(),
      twins: z.array(z.string().min(1)).min(1).optional()
    })
  ),
  buildings: z.record(
    z.string().min(1),
    z.strictObject({
      by: z.enum(['survey', 'generator', 'lot']),
      typology: z.enum(TYPOLOGIES),
      stories: Count,
      parts: z
        .array(
          z.strictObject({
            ring: RingSchema,
            topM: z.number().nonnegative(),
            ground: z.tuple([z.number(), z.number()]).optional()
          })
        )
        .min(1),
      staysDrawn: z.literal(true).optional()
    })
  ),
  outlives: z.record(z.string().min(1), z.array(z.string().min(1)).min(1)).optional()
});

const HistoryFileSchema: z.ZodType<HistoryFile> = z
  .strictObject({ record: RecordSchema, shapes: ShapesSchema })
  .superRefine((file, ctx) => {
    const { record, shapes } = file;
    const issue = (path: PropertyKey[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (record.recordDate < record.rulerStart)
      issue(['record', 'recordDate'], 'before the ruler starts');
    const projectIds = new Set<string>();
    const thingKinds = new Map<string, { kind: string; project: string }>();
    record.projects.forEach((p, i) => {
      if (projectIds.has(p.id)) issue(['record', 'projects', i, 'id'], `repeats ${p.id}`);
      projectIds.add(p.id);
      p.things.forEach((t, j) => {
        const at = ['record', 'projects', i, 'things', j];
        if (t.project !== p.id) issue([...at, 'project'], `is not its project, ${p.id}`);
        if (thingKinds.has(t.id)) issue([...at, 'id'], `repeats ${t.id}`);
        thingKinds.set(t.id, { kind: t.kind, project: p.id });
      });
    });
    record.projects.forEach((p, i) =>
      p.things.forEach((t, j) => {
        if (t.kind !== 'building' || !t.delivered) return;
        const firstCertificate = t.certificates
          .map((c) => c.day)
          .filter((d): d is string => d !== null)
          .sort()[0];
        if (firstCertificate !== undefined && t.delivered > firstCertificate)
          issue(
            ['record', 'projects', i, 'things', j, 'delivered'],
            `later than the first certificate, ${firstCertificate}`
          );
      })
    );
    record.projects.forEach((p, i) =>
      p.things.forEach((t, j) => {
        if (t.kind !== 'building' || !t.oneBuilding) return;
        t.oneBuilding.forEach((other, k) => {
          const found = thingKinds.get(other);
          if (!found || found.kind !== 'building' || found.project !== p.id || other === t.id)
            issue(
              ['record', 'projects', i, 'things', j, 'oneBuilding', k],
              `${other} is not another building of this project`
            );
        });
      })
    );
    const factLots = new Set<string>();
    record.lots.forEach((l, i) => {
      if (factLots.has(l.lot)) issue(['record', 'lots', i, 'lot'], `repeats ${l.lot}`);
      factLots.add(l.lot);
    });
    const twinOf = new Map<string, string>();
    for (const [lot, entry] of Object.entries(shapes.lots))
      entry.twins?.forEach((twin, k) => {
        const at = ['shapes', 'lots', lot, 'twins', k];
        if (twin in shapes.lots) issue(at, `${twin} is a lot of the file`);
        else if (twinOf.has(twin)) issue(at, `${twin} is a twin of two lots`);
        twinOf.set(twin, lot);
      });
    for (const [id, shape] of Object.entries(shapes.buildings)) {
      if (thingKinds.get(id)?.kind !== 'building')
        issue(['shapes', 'buildings', id], 'names no building thing');
      const at = shape.by === 'survey' ? -1 : shape.parts.findIndex((p) => p.ground);
      if (at >= 0)
        issue(['shapes', 'buildings', id, 'parts', at, 'ground'], 'on a shape not copied');
    }
    for (const [id, demolitions] of Object.entries(shapes.outlives ?? {})) {
      if (thingKinds.get(id)?.kind !== 'building')
        issue(['shapes', 'outlives', id], 'names no building thing');
      demolitions.forEach((d, k) => {
        if (thingKinds.get(d)?.kind !== 'demolition')
          issue(['shapes', 'outlives', id, k], `${d} is no demolition`);
      });
    }
  });

const PanelBucketSchema: z.ZodType<Record<string, PanelThing[]>> = z.record(
  z.string().min(1),
  z.array(
    z.strictObject({
      id: z.string().min(1),
      events: z.array(
        z.strictObject({
          event: z.string().min(1),
          when: RecordedSchema.nullable(),
          range: z.strictObject({ after: RecordedSchema.nullable() }).optional(),
          support: z.string().min(1),
          sources: z.array(
            z.strictObject({
              name: z.string().min(1),
              link: z.url({ protocol: /^https?$/ }).optional(),
              title: z.string().optional(),
              quote: z.string().optional()
            })
          )
        })
      )
    })
  )
);

/** Reads a page file; throws HistoryFormatError naming the first field that breaks the contract. */
export function parseHistoryFile(json: unknown): HistoryFile {
  return parseWith(HistoryFileSchema, json);
}

/** Reads one panel bucket: project id to its things' events and sources. */
export function parsePanelBucket(json: unknown): Record<string, PanelThing[]> {
  return parseWith(PanelBucketSchema, json);
}

/**
 * The ring of an encoded ring as [lng, lat] around its anchor, open (the first vertex is not
 * repeated). Offsets are whole decimetres east and north, delta-coded; metres to degrees by the
 * plan's local factors (M_PER_DEG_LNG, M_PER_DEG_LAT), so a vertex is within 0.05 m of its offset.
 */
export function ringOf(encoded: EncodedRing, anchor: [number, number]): [number, number][] {
  if (encoded.length < 6 || encoded.length % 2 !== 0)
    throw new HistoryFormatError('ring', 'expected 3 or more x, y pairs');
  const ring: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < encoded.length; i += 2) {
    x += encoded[i];
    y += encoded[i + 1];
    ring.push([anchor[0] + x / 10 / M_PER_DEG_LNG, anchor[1] + y / 10 / M_PER_DEG_LAT]);
  }
  return ring;
}
