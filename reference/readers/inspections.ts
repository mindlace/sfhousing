import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim } from '../lib/claim';
import { sourceClaim, valuesOf } from '../lib/claim';
import { readDay } from '../lib/days';
import { pagesOf } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

const VALUES = {
  kind: 'inspection_description',
  code: 'code',
  result: 'result',
  rescheduledDate: 'rescheduled_date',
  appointmentDate: 'appointment_date',
  requestDate: 'request_date',
  block: 'block',
  lot: 'lot'
};

/**
 * One claim per inspection of a permit some claim in the evidence is about (Scope.permits, from
 * every reader that runs before this one): the day it was scheduled.
 * The other days are kept as text; they are when it was asked and booked, not when it happened.
 */
async function read(input: ReadInput): Promise<ReadResult> {
  const entry = entryOf(input);
  const { ctx, scope } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  let rows = 0;
  // One page at a time: the whole page set is never held at once.
  for (const file of entry.files) {
    for (const page of pagesOf({ ...entry, files: [file] }, input.rawDir)) {
      page.rows.forEach((row, index) => {
        rows++;
        const key = text(row[':id']);
        const permit = text(row.reference_number);
        if (key === '' || permit === '') {
          skipped['no-id'] = (skipped['no-id'] ?? 0) + 1;
          return;
        }
        if (!scope.permits.has(permit)) {
          skipped['permit-not-in-evidence'] = (skipped['permit-not-in-evidence'] ?? 0) + 1;
          return;
        }
        const ref: RowRef = { source: ctx.source, file: page.file, row: index, key };
        claims.push(
          sourceClaim({
            row: ref,
            tag: 'inspection',
            about: { type: 'permit', id: permit },
            event: 'inspection',
            day: readDay(
              row.scheduled_date,
              {
                source: ctx.source,
                field: 'scheduled_date',
                row,
                retrievedDay: ctx.retrievedDay
              },
              ctx.days
            ),
            field: 'scheduled_date',
            measure: measureOf(ctx.measure, 'inspection'),
            values: valuesOf(row, VALUES)
          })
        );
      });
    }
  }
  return { claims, rows, skipped };
}

export const inspectionsReader: ReaderEntry = { id: 'datasf-inspections', read };
