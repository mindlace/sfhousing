import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim } from '../lib/claim';
import { figuresOf, sourceClaim, thingKey, valuesOf } from '../lib/claim';
import { pagesOf, type RawRow } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';
import { permitRowClaims } from './permits';

const VALUES = {
  existingUse: 'existing_use',
  proposedUse: 'proposed_use',
  existingOccupancy: 'existing_occupancy',
  proposedOccupancy: 'proposed_occupancy',
  adu: 'adu'
};
const FIGURES = { existingStories: 'number_of_existing_stories' };

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

/** New buildings (types 1 and 2) and demolitions (6), or homes before and after that differ. */
function makesOrChangesHomes(row: RawRow): boolean {
  if (['1', '2', '6'].includes(text(row.permit_type))) return true;
  const existing = text(row.existing_units);
  const proposed = text(row.proposed_units);
  return existing !== '' && proposed !== '' && Number(existing) !== Number(proposed);
}

/** The claim of what a row says of the building's use. The build's extracts keep no description,
 *  so a new building's is kept here. */
function useClaim(row: RawRow, ref: RowRef, input: ReadInput, description: boolean): SourceClaim {
  return sourceClaim({
    row: ref,
    tag: 'use',
    about: { type: 'permit', id: ref.key ?? '' },
    event: 'status',
    day: null,
    field: 'proposed_use',
    measure: measureOf(input.ctx.measure, 'status'),
    figures: figuresOf(row, FIGURES),
    values: valuesOf(row, description ? { ...VALUES, description: 'description' } : VALUES)
  });
}

/**
 * The permits' use columns, and the alterations no other source takes. A row of a permit an
 * earlier reader holds adds only its use claim; any other row is read as the permit reader reads
 * it, with its description, and its use. A new building, demolition or change of homes that
 * nothing holds was filed after the held extracts were fetched: every row of such a permit is left
 * for their next fetch, so no change of homes comes from here. A permit not held keeps the homes
 * counts its rows state: the same before and after, or one of the two when the other is blank.
 */
async function read(input: ReadInput): Promise<ReadResult> {
  const { ctx, scope } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  let rows = 0;
  const keyOf = (row: RawRow): string => thingKey({ type: 'permit', id: text(row.permit_number) });
  const pages = pagesOf(entryOf(input), input.rawDir);
  // A permit has a row for each address, and they may differ: one such row leaves out them all.
  const newer = new Set<string>();
  for (const { rows: ofPage } of pages)
    for (const row of ofPage) if (makesOrChangesHomes(row)) newer.add(keyOf(row));
  for (const page of pages) {
    page.rows.forEach((row, index) => {
      rows++;
      const id = text(row.permit_number);
      if (id === '') {
        skip('no-id');
        return;
      }
      const ref: RowRef = { source: ctx.source, file: page.file, row: index, key: id };
      if (scope.held.has(keyOf(row))) {
        const newBuilding = ['1', '2'].includes(text(row.permit_type));
        claims.push(useClaim(row, ref, input, newBuilding));
        return;
      }
      if (newer.has(keyOf(row))) {
        skip('newer-than-held');
        return;
      }
      claims.push(...permitRowClaims(row, ref, ctx, { description: true }));
      claims.push(useClaim(row, ref, input, false));
    });
  }
  return { claims, rows, skipped };
}

export const permitsUseReader: ReaderEntry = {
  id: 'datasf-permits-use',
  scopes: false,
  split: 'key-year',
  contacts: 'contact-prose/v1',
  names: 'contact-names/v1',
  read
};
