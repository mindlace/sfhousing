import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim, Subject } from '../lib/claim';
import { figuresOf, lotOfText, sourceClaim, subjectOfId, valuesOf } from '../lib/claim';
import { readDay } from '../lib/days';
import { pagesOf } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';

type Row = Record<string, unknown>;

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

/** Both completion records read the same way: a row claim, then the links the row makes. */
function completionReader(
  id: string,
  idColumn: string,
  make: (row: Row, key: string, ref: RowRef, input: ReadInput) => SourceClaim[]
): ReaderEntry {
  async function read(input: ReadInput): Promise<ReadResult> {
    const entry = entryOf(input);
    const { ctx } = input;
    const claims: SourceClaim[] = [];
    const skipped: Record<string, number> = {};
    let rows = 0;
    for (const page of pagesOf(entry, input.rawDir)) {
      page.rows.forEach((row, index) => {
        rows++;
        const key = text(row[idColumn]);
        if (key === '') {
          skipped['no-id'] = (skipped['no-id'] ?? 0) + 1;
          return;
        }
        const ref: RowRef = { source: ctx.source, file: page.file, row: index, key };
        claims.push(...make(row, key, ref, input));
      });
    }
    return { claims, rows, skipped };
  }
  return { id, read };
}

export const unitCompletionsReader: ReaderEntry = completionReader(
  'datasf-unit-completions',
  'building_permit_application',
  (row, key, ref, { ctx }) => [
    sourceClaim({
      row: ref,
      tag: 'certificate',
      about: { type: 'permit', id: key },
      event: 'certificate',
      day: readDay(
        row.date_issued,
        { source: ctx.source, field: 'date_issued', row, retrievedDay: ctx.retrievedDay },
        ctx.days
      ),
      field: 'date_issued',
      measure: measureOf(ctx.measure, 'certificate'),
      figures: figuresOf(row, { homes: 'number_of_units_certified' }),
      values: valuesOf(row, { documentType: 'document_type' })
    })
  ]
);

export const housingProductionReader: ReaderEntry = completionReader(
  'datasf-housing-production',
  'bpa',
  (row, key, ref, { ctx }) => {
    // The permit when the id reads as one, else the building the City names; the raw id stays in values.
    const about: Subject = subjectOfId(key) ?? { type: 'building', id: key };
    const claims = [
      sourceClaim({
        row: ref,
        tag: 'completed',
        about,
        event: 'completed',
        day: readDay(
          row.first_completion_date,
          {
            source: ctx.source,
            field: 'first_completion_date',
            row,
            retrievedDay: ctx.retrievedDay
          },
          ctx.days
        ),
        field: 'first_completion_date',
        measure: measureOf(ctx.measure, 'completed'),
        figures: figuresOf(row, {
          netHomes: 'net_units_completed',
          extremelyLow: 'extremely_low_income',
          veryLow: 'very_low_income',
          low: 'low_income',
          moderate: 'moderate_income',
          affordableHomes: 'affordable_units'
        }),
        values: valuesOf(row, { bpa: 'bpa', form: 'form_no' })
      })
    ];
    const lot = lotOfText(row.blocklot);
    if (lot) {
      claims.push(
        sourceClaim({
          row: ref,
          tag: 'link:lot',
          about,
          event: 'link',
          day: null,
          field: 'blocklot',
          measure: measureOf(ctx.measure, 'link'),
          link: lot
        })
      );
    }
    return claims;
  }
);
