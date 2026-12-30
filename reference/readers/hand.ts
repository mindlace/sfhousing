import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import { measureOf, type SourceSpec } from '../lib/catalogue';
import type { RowRef, SourceClaim } from '../lib/claim';
import { sourceClaim } from '../lib/claim';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const housingInventorySchema = z.strictObject({
  keyed: day,
  document: z.strictObject({
    source: z.string().min(1),
    title: z.string().min(1),
    table: z.string().min(1),
    page: z.number().int().positive(),
    pdfPage: z.number().int().positive()
  }),
  columns: z.strictObject({
    authorized: z.string().min(1),
    completed: z.string().min(1),
    demolished: z.string().min(1),
    altered: z.string().min(1),
    netChange: z.string().min(1)
  }),
  rows: z
    .array(
      z.strictObject({
        year: z.number().int(),
        authorized: z.number().int(),
        completed: z.number().int(),
        demolished: z.number().int(),
        altered: z.number().int(),
        netChange: z.number().int()
      })
    )
    .min(1)
});

const subject = z.strictObject({
  type: z.enum(['permit', 'case', 'building', 'lot', 'city']),
  id: z.string().min(1)
});

const building = z
  .strictObject({
    name: z.string().min(1),
    about: subject,
    address: z.string().min(1),
    homes: z.number().int().positive(),
    firstCompletion: day,
    record: z.string().min(1),
    permittedBy: z.string().min(1),
    status: z.enum(['confirmed', 'not confirmed']),
    document: z
      .strictObject({
        title: z.string().min(1),
        url: z.string().regex(/^https:\/\//),
        dated: day,
        page: z.number().int().positive().optional()
      })
      .nullable(),
    quote: z.string().min(1).nullable(),
    note: z.string().min(1).optional()
  })
  .superRefine((b, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (b.status === 'confirmed') {
      if (b.document === null) bad('a confirmed entry needs a document');
      if (b.quote === null) bad('a confirmed entry needs a quote');
    } else {
      if (b.quote !== null) bad('a not-confirmed entry has no quote');
      if (b.note === undefined) bad('a not-confirmed entry needs a note');
    }
  });

export const outsidePermitsSchema = z.strictObject({
  keyed: day,
  buildings: z.array(building).min(1)
});

/** The committed file, parsed, with the sha256 of its bytes. */
export function load<T>(
  input: { repoRoot: string; spec: Pick<SourceSpec, 'id' | 'path'> },
  schema: z.ZodType<T>
): { data: T; sha256: string } {
  const path = input.spec.path;
  if (!path) throw new CannotRun(`${input.spec.id}: no path`);
  let bytes: Buffer;
  try {
    bytes = readFileSync(join(input.repoRoot, path));
  } catch (e) {
    throw new CannotRun(`${path}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString('utf8'));
  } catch (e) {
    throw new CannotRun(`${path}: not JSON (${(e as Error).message})`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new CannotRun(`${path}: ${parsed.error.message}`);
  return { data: parsed.data, sha256: createHash('sha256').update(bytes).digest('hex') };
}

const DEFINITIONS = [
  ['authorized', 'hi-net-authorized'],
  ['completed', 'hi-completed-new'],
  ['demolished', 'hi-demolished'],
  ['altered', 'hi-altered'],
  ['netChange', 'hi-net-change']
] as const;

async function readInventory(input: ReadInput): Promise<ReadResult> {
  const { data, sha256 } = load(input, housingInventorySchema);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  data.rows.forEach((r, index) => {
    const row: RowRef = { source: ctx.source, file: sha256, row: index, key: String(r.year) };
    for (const [field, definition] of DEFINITIONS) {
      claims.push(
        sourceClaim({
          row,
          tag: definition,
          about: { type: 'city', id: 'san-francisco' },
          event: 'yearly-total',
          day: { when: { year: r.year }, rawWhen: String(r.year), implausible: null },
          field,
          measure: measureOf(ctx.measure, 'yearly-total'),
          figures: { homes: r[field] },
          values: {
            definition,
            column: data.columns[field],
            page: String(data.document.page)
          }
        })
      );
    }
  });
  return { claims, rows: data.rows.length, skipped: {} };
}

async function readOutside(input: ReadInput): Promise<ReadResult> {
  const { data, sha256 } = load(input, outsidePermitsSchema);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  data.buildings.forEach((b, index) => {
    if (b.status !== 'confirmed' || !b.document || b.quote === null) {
      skipped['not-confirmed'] = (skipped['not-confirmed'] ?? 0) + 1;
      return;
    }
    const row: RowRef = { source: ctx.source, file: sha256, row: index, key: b.name };
    claims.push(
      sourceClaim({
        row,
        tag: 'authority',
        about: b.about,
        event: 'authority',
        day: { when: { day: b.document.dated }, rawWhen: b.document.dated, implausible: null },
        field: 'quote',
        measure: measureOf(ctx.measure, 'authority'),
        // No figures: the documents name no home count; the entry's homes are context only.
        values: {
          permittedBy: b.permittedBy,
          documentTitle: b.document.title,
          url: b.document.url,
          quote: b.quote,
          ...(b.document.page !== undefined ? { page: String(b.document.page) } : {})
        }
      })
    );
  });
  return { claims, rows: data.buildings.length, skipped };
}

export const housingInventoryReader: ReaderEntry = {
  id: 'hand-housing-inventory-2025-table2',
  read: readInventory
};
export const outsidePermitsReader: ReaderEntry = {
  id: 'hand-outside-permits',
  read: readOutside
};
