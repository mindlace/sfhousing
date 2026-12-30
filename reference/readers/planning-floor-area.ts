import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim } from '../lib/claim';
import { figuresOf, sourceClaim, thingKey, valuesOf } from '../lib/claim';
import { pagesOf } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';
import { areaFigure, PLANNING_COLUMN, USES } from '../lib/uses';
import { caseIdOf } from './planning';

/** Figure name -> column: each use's square feet and parking's, existing and proposed. */
const FIGURES: Record<string, string> = Object.fromEntries(
  [
    ...USES.map((use) => [use, PLANNING_COLUMN[use]] as const),
    ['parking', 'parking_gsf'] as const
  ].flatMap(([use, stem]) => [
    [areaFigure('before', use), `${stem}_exist`],
    [areaFigure('after', use), `${stem}_prop`]
  ])
);
const VALUES = {
  changeOfUse: 'change_of_use',
  additions: 'additions',
  demolition: 'demolition',
  newConstruction: 'new_construction'
};

/**
 * The square feet by use Planning states for each project, one claim a row. Only of a case some
 * other source holds: any other was opened after those were fetched and is left for their next
 * fetch.
 */
async function read(input: ReadInput): Promise<ReadResult> {
  const { ctx, scope } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  let rows = 0;
  for (const page of pagesOf(entryOf(input), input.rawDir)) {
    page.rows.forEach((row, index) => {
      rows++;
      const id = caseIdOf(row.record_id);
      if (id === '') {
        skip('no-id');
        return;
      }
      const figures = figuresOf(row, FIGURES);
      if (Object.keys(figures).length === 0) {
        skip('no-floor-area');
        return;
      }
      const about = { type: 'case' as const, id };
      if (!scope.held.has(thingKey(about))) {
        skip('newer-than-held');
        return;
      }
      const ref: RowRef = { source: ctx.source, file: page.file, row: index, key: id };
      claims.push(
        sourceClaim({
          row: ref,
          tag: 'floor-area',
          about,
          event: 'status',
          day: null,
          field: 'floor_area',
          measure: measureOf(ctx.measure, 'status'),
          figures,
          values: valuesOf(row, VALUES)
        })
      );
    });
  }
  return { claims, rows, skipped };
}

export const planningFloorAreaReader: ReaderEntry = {
  id: 'datasf-planning-floor-area',
  scopes: false,
  split: 'key-year',
  read
};
