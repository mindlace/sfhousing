import { z } from 'zod';
import type { DayRead } from './days';

export type SubjectType = 'permit' | 'case' | 'building' | 'lot' | 'city' | 'project';
export interface Subject {
  type: SubjectType;
  id: string;
}

export const EVENT_KINDS = [
  'filed',
  'created',
  'decided',
  'entitled',
  'issued',
  'first-construction-document',
  'inspection',
  'certificate',
  'completed',
  'closed',
  'activity',
  'milestone',
  'status',
  'authority',
  'year-built',
  'yearly-total',
  'link',
  'judgment',
  'project',
  'history-event',
  'history-figure',
  'history-thing',
  'history-site',
  'history-project',
  'image-reading',
  'site-check',
  'site-document',
  'history-imagery'
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export const MEASURES = [
  'permit-desk',
  'planning-cases',
  'inspection-schedule',
  'assessor',
  'frozen-report',
  'own-document',
  'reviewer',
  'state-report',
  'housing-production',
  'imagery'
] as const;
export type Measure = (typeof MEASURES)[number];

export type When = { day: string } | { year: number };
export interface Implausible {
  rule: string;
  reason: string;
}
/** `file`: sha256 of the locked file (or of the committed hand file); `row`: 0-based index. */
export interface RowRef {
  source: string;
  file: string;
  row: number;
  key: string | null;
}

interface ItemBase {
  id: string;
  about: Subject;
  event: EventKind;
  when: When | null;
  rawWhen: string | null;
  implausible: Implausible | null;
  figures: Record<string, number>;
  values: Record<string, string>;
  link: Subject | null;
}
/** What a reader returns: session 1's claim plus its tag. Never written. */
export interface SourceClaim extends ItemBase {
  origin: 'source';
  row: RowRef;
  field: string | null;
  measure: Measure;
  tag: string;
}
/** The committed row: no file hash, no position. n counts the rows of one key, from 0. */
export interface Row {
  source: string;
  key: string | null;
  n: number;
}
export interface Claim extends ItemBase {
  origin: 'source';
  row: Row;
  field: string | null;
  measure: Measure;
}
export interface DerivedItem extends ItemBase {
  origin: 'derived';
  rule: { id: string; version: number };
  from: string[];
}
export type Evidence = Claim | DerivedItem;

const subjectSchema = z.strictObject({
  type: z.enum(['permit', 'case', 'building', 'lot', 'city', 'project']),
  id: z.string().min(1)
});

const base = {
  id: z.string().min(1),
  about: subjectSchema,
  event: z.enum(EVENT_KINDS),
  when: z
    .union([
      z.strictObject({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
      z.strictObject({ year: z.number().int() })
    ])
    .nullable(),
  rawWhen: z.string().nullable(),
  implausible: z.strictObject({ rule: z.string(), reason: z.string() }).nullable(),
  figures: z.record(z.string(), z.number()),
  values: z.record(z.string(), z.string()),
  link: subjectSchema.nullable()
};

const sourceSchema = z.strictObject({
  ...base,
  origin: z.literal('source'),
  row: z.strictObject({
    source: z.string().min(1),
    key: z.string().nullable(),
    n: z.number().int().nonnegative()
  }),
  field: z.string().nullable(),
  measure: z.enum(MEASURES)
});

const derivedSchema = z.strictObject({
  ...base,
  origin: z.literal('derived'),
  rule: z.strictObject({ id: z.string().min(1), version: z.number().int() }),
  from: z.array(z.string().min(1)).min(1)
});

export const evidenceSchema: z.ZodType<Evidence> = z
  .discriminatedUnion('origin', [sourceSchema, derivedSchema])
  .refine((e) => e.event !== 'link' || e.link !== null, {
    message: 'a link event needs a link'
  });

export function claimId(row: RowRef, tag: string): string {
  return `${row.source}#${row.file.slice(0, 8)}:${row.row}:${tag}`;
}

export function committedId(row: Row, tag: string): string {
  return `${row.source}#${row.key ?? '-'}${row.n > 0 ? `~${row.n}` : ''}:${tag}`;
}

/** One source's claims, in reader order, into the committed form. */
export function commit(claims: SourceClaim[]): Claim[] {
  const rows = new Map<string, number>(); // file:row -> n
  const counts = new Map<string, number>(); // source, key -> next n
  const seen = new Set<string>();
  return claims.map((c) => {
    const at = JSON.stringify([c.row.file, c.row.row]);
    let n = rows.get(at);
    if (n === undefined) {
      const k = JSON.stringify([c.row.source, c.row.key]);
      n = counts.get(k) ?? 0;
      counts.set(k, n + 1);
      rows.set(at, n);
    }
    const row: Row = { source: c.row.source, key: c.row.key, n };
    const { tag, row: _row, id: _id, ...rest } = c;
    void _row;
    void _id;
    const id = committedId(row, tag);
    if (seen.has(id)) throw new Error(`two claims of one row share the id ${id}`);
    seen.add(id);
    return { ...rest, id, row };
  });
}

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

/**
 * A permit (12 digits, or the desk's older forms: 7 digits with or without one capital letter,
 * or 11 digits, each the whole id) or a Planning case; anything else is null.
 */
export function subjectOfId(raw: string): Subject | null {
  const t = text(raw);
  const permit = /^(\d{12})(?!\d)/.exec(t);
  if (permit) return { type: 'permit', id: permit[1] };
  if (/^(\d{7}[A-Z]?|\d{11})$/.test(t)) return { type: 'permit', id: t };
  if (/^\d{4}[-.]\d+[A-Z]*$/.test(t)) return { type: 'case', id: t };
  return null;
}

/** A permit number in a token: trimmed and upper-cased; 12 leading digits, or wholly 11 digits or
 *  7 digits with or without one capital letter; anything else is null. */
export function permitNumberOf(raw: unknown): string | null {
  const t = text(raw).toUpperCase();
  const lead = /^(\d{12})(?!\d)/.exec(t);
  if (lead) return lead[1];
  return /^(\d{7}[A-Z]?|\d{11})$/.test(t) ? t : null;
}

/** 'permit:201910073782', 'case:2015-000453PRJ', 'building:Academe 198'. */
export function thingKey(s: Subject): string {
  const id = s.id.trim();
  if (s.type === 'permit') return `permit:${permitNumberOf(s.id) ?? id.toUpperCase()}`;
  if (s.type === 'case') return `case:${id.toUpperCase()}`;
  return `${s.type}:${id}`;
}

/** Every permit some claim is about or names, through permitNumberOf: sorted, once each.
 *  refused: the tokens that do not read as a permit number (each distinct token once). */
export function citedPermitNumbers(claims: Iterable<Claim>): { ids: string[]; refused: number } {
  const ids = new Set<string>();
  const refused = new Set<string>();
  const take = (s: Subject | null) => {
    if (s?.type !== 'permit') return;
    const n = permitNumberOf(s.id);
    if (n === null) refused.add(s.id);
    else ids.add(n);
  };
  for (const c of claims) {
    take(c.about);
    take(c.link);
  }
  return { ids: [...ids].sort(), refused: refused.size };
}

export function lotOf(block: unknown, lot: unknown): Subject | null {
  const b = text(block);
  const l = text(lot);
  return b && l ? { type: 'lot', id: b + l } : null;
}

export function lotOfText(blklot: unknown): Subject | null {
  const t = text(blklot);
  return t ? { type: 'lot', id: t } : null;
}

export function figuresOf(
  row: Record<string, unknown>,
  map: Record<string, string>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, column] of Object.entries(map)) {
    const t = text(row[column]);
    if (t === '') continue;
    const n = Number(t);
    if (!Number.isNaN(n)) out[name] = n;
  }
  return out;
}

export function valuesOf(
  row: Record<string, unknown>,
  map: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, column] of Object.entries(map)) {
    const t = text(row[column]);
    if (t !== '') out[name] = t;
  }
  return out;
}

export interface ClaimInput {
  row: RowRef;
  tag: string;
  about: Subject;
  event: EventKind;
  day: DayRead | null;
  field: string | null;
  measure: Measure;
  figures?: Record<string, number>;
  values?: Record<string, string>;
  link?: Subject | null;
}

export function sourceClaim(c: ClaimInput): SourceClaim {
  return {
    id: claimId(c.row, c.tag),
    origin: 'source',
    about: c.about,
    event: c.event,
    when: c.day?.when ?? null,
    rawWhen: c.day?.rawWhen ?? null,
    implausible: c.day?.implausible ?? null,
    figures: c.figures ?? {},
    values: c.values ?? {},
    link: c.link ?? null,
    row: c.row,
    field: c.field,
    measure: c.measure,
    tag: c.tag
  };
}
