import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim, Subject } from '../lib/claim';
import { figuresOf, lotOfText, sourceClaim, valuesOf } from '../lib/claim';
import { readDay } from '../lib/days';
import { pagesOf } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';

const FIGURES = {
  newHomes: 'new_pipeline_units',
  existingHomes: 'existing_units',
  proposedHomes: 'proposed_units',
  completedNewHomes: 'completed_new_units',
  netHomes: 'net_pipeline_units'
};
const VALUES = {
  status: 'current_status',
  name: 'nameaddr',
  caseNo: 'case_no',
  bpaNo: 'bpa_no',
  description: 'description_planning',
  da: 'da'
};

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

/** The row is about its case, else its permit, else its lot. */
function aboutOf(row: Record<string, unknown>): Subject | null {
  const caseNo = text(row.case_no);
  if (caseNo !== '') return { type: 'case', id: caseNo };
  const bpa = text(row.bpa_no);
  if (bpa !== '') return { type: 'permit', id: bpa };
  return lotOfText(row.blklot);
}

async function read(input: ReadInput): Promise<ReadResult> {
  const entry = entryOf(input);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  let rows = 0;
  for (const page of pagesOf(entry, input.rawDir)) {
    page.rows.forEach((row, index) => {
      rows++;
      const about = aboutOf(row);
      if (!about) {
        skipped['no-id'] = (skipped['no-id'] ?? 0) + 1;
        return;
      }
      const ref: RowRef = { source: ctx.source, file: page.file, row: index, key: about.id };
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
          day: dayOf('current_status_date'),
          field: 'current_status_date',
          measure: measureOf(ctx.measure, 'status'),
          figures: figuresOf(row, FIGURES),
          values: valuesOf(row, VALUES)
        })
      );
      const entitled = dayOf('approved_date_planning');
      if (entitled) {
        claims.push(
          sourceClaim({
            row: ref,
            tag: 'entitled',
            about,
            event: 'entitled',
            day: entitled,
            field: 'approved_date_planning',
            measure: measureOf(ctx.measure, 'entitled')
          })
        );
      }
      const bpa = text(row.bpa_no);
      const links: [string, string, Subject | null][] = [
        ['link:permit', 'bpa_no', bpa === '' ? null : { type: 'permit', id: bpa }],
        ['link:lot', 'blklot', lotOfText(row.blklot)]
      ];
      for (const [tag, field, link] of links) {
        if (!link || (link.type === about.type && link.id === about.id)) continue;
        claims.push(
          sourceClaim({
            row: ref,
            tag,
            about,
            event: 'link',
            day: null,
            field,
            measure: measureOf(ctx.measure, 'link'),
            link
          })
        );
      }
    });
  }
  return { claims, rows, skipped };
}

export const devPipelineReader: ReaderEntry = {
  id: 'datasf-dev-pipeline',
  contacts: 'contact-prose/v1',
  names: 'contact-names/v1',
  read
};
