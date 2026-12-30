import { measureOf } from '../lib/catalogue';
import type { EventKind, RowRef, SourceClaim } from '../lib/claim';
import { figuresOf, lotOf, sourceClaim, valuesOf } from '../lib/claim';
import { readDay } from '../lib/days';
import { pagesOf, type RawRow } from '../lib/pages';
import type { ReadContext, ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';

type PermitSource =
  | 'datasf-permits-newcon'
  | 'datasf-permits-named'
  | 'datasf-permits-demolition'
  | 'datasf-permits-unit-change';

/** The two whole-type sources keep each row's description, as the cited extract does. */
const WITH_DESCRIPTION: PermitSource[] = [
  'datasf-permits-demolition',
  'datasf-permits-unit-change'
];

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

/**
 * One permit row's claims: the row claim (its status day, figures and values; with `description`
 * its values hold the row's description too), a claim for each other day the row has, and its lot.
 * `ref.key` is the permit number.
 */
export function permitRowClaims(
  row: RawRow,
  ref: RowRef,
  ctx: ReadContext,
  o: { description?: boolean } = {}
): SourceClaim[] {
  const claims: SourceClaim[] = [];
  const about = { type: 'permit' as const, id: ref.key ?? '' };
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
      values: valuesOf(row, o.description ? { ...VALUES, description: 'description' } : VALUES)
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
  return claims;
}

/**
 * One permit source's rows. The unit-change reader notes the rows whose counts are equal or
 * blank (the fetch's filter should leave none); it still claims them.
 */
async function read(source: PermitSource, input: ReadInput): Promise<ReadResult> {
  const entry = entryOf(input);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  const notes: Record<string, number> = { 'counts-equal': 0, 'count-blank': 0 };
  let rows = 0;
  for (const page of pagesOf(entry, input.rawDir)) {
    page.rows.forEach((row, index) => {
      rows++;
      const id = String(row.permit_number ?? '').trim();
      if (id === '') {
        skipped['no-id'] = (skipped['no-id'] ?? 0) + 1;
        return;
      }
      const ref: RowRef = { source: ctx.source, file: page.file, row: index, key: id };
      if (source === 'datasf-permits-unit-change') {
        const existing = String(row.existing_units ?? '').trim();
        const proposed = String(row.proposed_units ?? '').trim();
        if (existing === '' || proposed === '') notes['count-blank']++;
        else if (Number(existing) === Number(proposed)) notes['counts-equal']++;
      }
      claims.push(
        ...permitRowClaims(row, ref, ctx, { description: WITH_DESCRIPTION.includes(source) })
      );
    });
  }
  return source === 'datasf-permits-unit-change'
    ? { claims, rows, skipped, notes }
    : { claims, rows, skipped };
}

export const permitsReader = (id: PermitSource): ReaderEntry => ({
  id,
  ...(WITH_DESCRIPTION.includes(id)
    ? { contacts: 'contact-prose/v1' as const, names: 'contact-names/v1' as const }
    : {}),
  read: (input) => read(id, input)
});
