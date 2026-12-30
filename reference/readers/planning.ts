import { measureOf } from '../lib/catalogue';
import type { EventKind, RowRef, SourceClaim, Subject } from '../lib/claim';
import { figuresOf, lotOf, sourceClaim, subjectOfId, valuesOf } from '../lib/claim';
import { readDay } from '../lib/days';
import { pagesOf } from '../lib/pages';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';

type Row = Record<string, unknown>;

/** A claim a case row makes only when the row has the day (`values`: name to column). */
interface DayClaim {
  event: EventKind;
  field: string;
  values?: Record<string, string>;
}
/** A link a case row makes: its tag and the subject, when the row names one. */
interface LinkClaim {
  tag: string;
  field: string;
  link: Subject;
}
interface CaseSource {
  idColumn: string;
  figures: Record<string, string>;
  values: Record<string, string>;
  /** The row claim's field: the column its status is read from. */
  statusField: string;
  days: DayClaim[];
  links(row: Row): LinkClaim[];
}

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

/** A case row's id as every claim about the case holds it. */
export const caseIdOf = (v: unknown): string => text(v);

/** Both case sources read the same way: a row claim with no day, the days, then the links. */
function caseReader(id: string, source: CaseSource): ReaderEntry {
  async function read(input: ReadInput): Promise<ReadResult> {
    const entry = entryOf(input);
    const { ctx } = input;
    const claims: SourceClaim[] = [];
    const skipped: Record<string, number> = {};
    let rows = 0;
    for (const page of pagesOf(entry, input.rawDir)) {
      page.rows.forEach((row, index) => {
        rows++;
        const key = caseIdOf(row[source.idColumn]);
        if (key === '') {
          skipped['no-id'] = (skipped['no-id'] ?? 0) + 1;
          return;
        }
        const ref: RowRef = { source: ctx.source, file: page.file, row: index, key };
        const about = { type: 'case' as const, id: key };
        claims.push(
          sourceClaim({
            row: ref,
            tag: 'status',
            about,
            event: 'status',
            day: null,
            field: source.statusField,
            measure: measureOf(ctx.measure, 'status'),
            figures: figuresOf(row, source.figures),
            values: valuesOf(row, source.values)
          })
        );
        for (const d of source.days) {
          const day = readDay(
            row[d.field],
            { source: ctx.source, field: d.field, row, retrievedDay: ctx.retrievedDay },
            ctx.days
          );
          if (!day) continue;
          claims.push(
            sourceClaim({
              row: ref,
              tag: d.event,
              about,
              event: d.event,
              day,
              field: d.field,
              measure: measureOf(ctx.measure, d.event),
              values: valuesOf(row, d.values ?? {})
            })
          );
        }
        for (const l of source.links(row)) {
          claims.push(
            sourceClaim({
              row: ref,
              tag: l.tag,
              about,
              event: 'link',
              day: null,
              field: l.field,
              measure: measureOf(ctx.measure, 'link'),
              link: l.link
            })
          );
        }
      });
    }
    return { claims, rows, skipped };
  }
  return source.values.description
    ? { id, contacts: 'contact-prose/v1', names: 'contact-names/v1', read }
    : { id, read };
}

const lotLink = (row: Row): LinkClaim[] => {
  const link = lotOf(row.block, row.lot);
  return link ? [{ tag: 'link:lot', field: 'block', link }] : [];
};

export const planningProjectsReader: ReaderEntry = caseReader('datasf-planning-projects', {
  idColumn: 'record_id',
  statusField: 'record_status',
  figures: {
    proposedHomes: 'number_of_units_prop',
    existingHomes: 'number_of_units_exist',
    affordableHomes: 'number_affordable_units_prop'
  },
  values: {
    status: 'record_status',
    decision: 'project_decision',
    address: 'project_address',
    buildingPermits: 'building_permits',
    newConstruction: 'new_construction',
    sb35: 'sb35',
    housingSustainabilityDist: 'housing_sustainability_dist',
    ab2162: 'ab2162',
    description: 'description'
  },
  days: [
    { event: 'filed', field: 'open_date' },
    { event: 'closed', field: 'close_date', values: { status: 'record_status' } },
    { event: 'decided', field: 'project_decision_date', values: { decision: 'project_decision' } }
  ],
  links(row) {
    const permits = text(row.building_permits)
      .split(/[,;\s]+/)
      .filter((p) => p !== '')
      .map((id, n): LinkClaim => ({
        tag: `link:permit:${n}`,
        field: 'building_permits',
        link: { type: 'permit', id }
      }));
    return [...permits, ...lotLink(row)];
  }
});

export const planningRecordsReader: ReaderEntry = caseReader('datasf-planning-records', {
  idColumn: 'record_id',
  statusField: 'record_status',
  figures: {},
  values: { recordType: 'record_type', status: 'record_status', parentId: 'parent_id' },
  days: [
    { event: 'filed', field: 'open_date' },
    { event: 'closed', field: 'close_date', values: { status: 'record_status' } }
  ],
  links(row) {
    // The reader does not choose which parents exist: one the case form cannot read is kept as written.
    const raw = text(row.parent_id);
    const parent = raw === '' ? null : (subjectOfId(raw) ?? { type: 'case' as const, id: raw });
    return [
      ...(parent ? [{ tag: 'link:parent', field: 'parent_id', link: parent }] : []),
      ...lotLink(row)
    ];
  }
});

/** Review-time extract: each row is a start event and, when it has one, an end event. */
async function readReview(input: ReadInput): Promise<ReadResult> {
  const entry = entryOf(input);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  let rows = 0;
  for (const page of pagesOf(entry, input.rawDir)) {
    page.rows.forEach((row, index) => {
      rows++;
      const key = caseIdOf(row.b1_alt_id);
      if (key === '') {
        skipped['no-id'] = (skipped['no-id'] ?? 0) + 1;
        return;
      }
      const ref: RowRef = { source: ctx.source, file: page.file, row: index, key };
      const about = { type: 'case' as const, id: key };
      const milestone = (tag: string, dateField: string, typeField: string) => {
        const day = readDay(
          row[dateField],
          { source: ctx.source, field: dateField, row, retrievedDay: ctx.retrievedDay },
          ctx.days
        );
        // The row claim is always made; the end event only when the row has its day.
        if (!day && tag !== 'start') return;
        claims.push(
          sourceClaim({
            row: ref,
            tag,
            about,
            event: 'milestone',
            day,
            field: dateField,
            measure: measureOf(ctx.measure, 'milestone'),
            values: valuesOf(row, { milestone: typeField })
          })
        );
      };
      milestone('start', 'start_event_date', 'start_event_type');
      milestone('end', 'end_event_date', 'end_event_type');
    });
  }
  return { claims, rows, skipped };
}

export const planningReviewReader: ReaderEntry = { id: 'datasf-planning-review', read: readReview };
