import { measureOf } from '../lib/catalogue';
import type { EventKind, RowRef, SourceClaim } from '../lib/claim';
import { figuresOf, lotOf, sourceClaim, valuesOf } from '../lib/claim';
import { readDay } from '../lib/days';
import { pagesOf } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';

type PermitSource = 'datasf-permits-newcon' | 'datasf-permits-named';

const FIGURES = {
  proposedHomes: 'proposed_units',
  existingHomes: 'existing_units',
  stories: 'number_of_proposed_stories',
  estimatedCost: 'estimated_cost',
  revisedCost: 'revised_cost'
};
const VALUES = {
  status: 'status',
  permitType: 'permit_type',
  constructionType: 'proposed_construction_type',
  sitePermit: 'site_permit',
  primaryAddress: 'primary_address_flag',
  streetNumber: 'street_number',
  streetName: 'street_name',
  streetSuffix: 'street_suffix'
};
/** The row's other days: each makes a claim only when the row has the day. */
const DAYS: [EventKind, string][] = [
  ['filed', 'filed_date'],
  ['created', 'permit_creation_date'],
  ['issued', 'issued_date'],
  ['first-construction-document', 'first_construction_document_date'],
  ['completed', 'completed_date'],
  ['activity', 'last_permit_activity_date']
];

async function read(input: ReadInput): Promise<ReadResult> {
  if (!input.entry) throw new Error(`${input.spec.id}: no lock entry`);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  let rows = 0;
  for (const page of pagesOf(input.entry, input.rawDir)) {
    page.rows.forEach((row, index) => {
      rows++;
      const id = String(row.permit_number ?? '').trim();
      if (id === '') {
        skipped['no-id'] = (skipped['no-id'] ?? 0) + 1;
        return;
      }
      const ref: RowRef = { source: ctx.source, file: page.file, row: index, key: id };
      const about = { type: 'permit' as const, id };
      const dayOf = (field: string) =>
        readDay(
          row[field],
          { source: ctx.source, field, row, retrievedDay: ctx.retrievedDay },
          ctx.days
        );
      claims.push(
        sourceClaim({
          row: ref,
          tag: 'status',
          about,
          event: 'status',
          day: dayOf('status_date'),
          field: 'status_date',
          measure: measureOf(ctx.measure, 'status'),
          figures: figuresOf(row, FIGURES),
          values: valuesOf(row, VALUES)
        })
      );
      for (const [event, field] of DAYS) {
        const day = dayOf(field);
        if (!day) continue;
        claims.push(
          sourceClaim({
            row: ref,
            tag: event,
            about,
            event,
            day,
            field,
            measure: measureOf(ctx.measure, event)
          })
        );
      }
      const lot = lotOf(row.block, row.lot);
      if (lot) {
        claims.push(
          sourceClaim({
            row: ref,
            tag: 'link:lot',
            about,
            event: 'link',
            day: null,
            field: 'block',
            measure: measureOf(ctx.measure, 'link'),
            link: lot
          })
        );
      }
    });
  }
  return { claims, rows, skipped };
}

export const permitsReader = (id: PermitSource): ReaderEntry => ({ id, read });
