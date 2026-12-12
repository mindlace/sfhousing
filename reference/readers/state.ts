import { rawPath } from '../../pipeline/lib/lock';
import { measureOf } from '../lib/catalogue';
import { CannotRun } from '../lib/cannot-run';
import type { EventKind, RowRef, SourceClaim, Subject } from '../lib/claim';
import { figuresOf, lotOfText, sourceClaim, subjectOfId, valuesOf } from '../lib/claim';
import { csvCannotRun, streamCsv } from '../lib/csv';
import { readDay } from '../lib/days';
import type { DayRead } from '../lib/days';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';

type Row = Record<string, string>;

const text = (v: unknown): string => (v == null ? '' : String(v).trim());

/** `BP_VLOW_INCOME_DR` with the prefix dropped is `vlowIncomeDr`. */
const camel = (column: string): string =>
  column
    .toLowerCase()
    .split('_')
    .map((w, i) => (i === 0 ? w : w[0].toUpperCase() + w.slice(1)))
    .join('');

const TIERS = [
  'ACUTELY_LOW_INCOME_DR',
  'ACUTELY_LOW_INCOME_NDR',
  'EXTREMELY_LOW_INCOME_DR',
  'EXTREMELY_LOW_INCOME_NDR',
  'VLOW_INCOME_DR',
  'VLOW_INCOME_NDR',
  'LOW_INCOME_DR',
  'LOW_INCOME_NDR',
  'MOD_INCOME_DR',
  'MOD_INCOME_NDR',
  'ABOVE_MOD_INCOME'
];

/** A column map from the tier figures' names to the columns that hold them, under a prefix. */
const tierColumns = (prefix: string): Record<string, string> =>
  Object.fromEntries(TIERS.map((t) => [camel(t), prefix + t]));

/** The tiers under a prefix, and `homes`, their sum, when any tier is written. */
function tierFigures(row: Row, prefix: string): Record<string, number> {
  const figures = figuresOf(row, tierColumns(prefix));
  const tiers = Object.values(figures);
  if (tiers.length > 0) figures.homes = tiers.reduce((a, b) => a + b, 0);
  return figures;
}

/** The subject of a row: its permit or case, else the building the State names, else the lot. */
function aboutOf(row: Row): Subject | null {
  const id = text(row.JURS_TRACKING_ID);
  const named = subjectOfId(id);
  if (named) return named;
  if (id !== '') return { type: 'building', id };
  const lot = lotOfText(row.APN);
  if (lot) return lot;
  const address = text(row.STREET_ADDRESS);
  return address === '' ? null : { type: 'building', id: address };
}

interface Spec {
  id: string;
  /** Column to claim name, per dated claim: event, the date column, and the figure prefix. */
  dated: { event: EventKind; column: string; tiers?: string }[];
  status: {
    values: Record<string, string>;
    /** Figure name to column. */
    figures: Record<string, string>;
    /** The tier columns' prefix on the status claim, when the row's own homes are tiers. */
    tiers?: string;
  };
}

/** Every column the reader reads, so a renamed one stops the build instead of reading empty. */
function columnsOf(spec: Spec): string[] {
  const out = new Set(['JURIS_NAME', 'YEAR', 'JURS_TRACKING_ID', 'APN', 'STREET_ADDRESS']);
  const add = (cols: string[]) => cols.forEach((c) => out.add(c));
  add(Object.values(spec.status.values));
  add(Object.values(spec.status.figures));
  if (spec.status.tiers !== undefined) add(Object.values(tierColumns(spec.status.tiers)));
  for (const d of spec.dated) {
    out.add(d.column);
    if (d.tiers !== undefined) add(Object.values(tierColumns(d.tiers)));
  }
  return [...out];
}

function stateReader(spec: Spec): ReaderEntry {
  const required = columnsOf(spec);
  async function read(input: ReadInput): Promise<ReadResult> {
    const entry = entryOf(input);
    const { ctx } = input;
    const claims: SourceClaim[] = [];
    const skipped: Record<string, number> = {};
    const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1);
    let rows = 0;
    for (const file of entry.files) {
      let header: string[] = [];
      await streamCsv(rawPath(input.rawDir, file), (fields, index) => {
        if (index === 0) {
          header = fields;
          const missing = required.filter((c) => !header.includes(c));
          if (missing.length > 0) {
            throw new CannotRun(`${ctx.source}: ${file.name} lacks column ${missing.join(', ')}`);
          }
          return;
        }
        rows++;
        if (fields.length === 1 && fields[0] === '') return skip('blank');
        const at = header.indexOf('JURIS_NAME');
        if (fields[at] !== 'SAN FRANCISCO') return skip('other-jurisdiction');
        const row: Row = {};
        header.forEach((name, i) => (row[name] = fields[i] ?? ''));
        const about = aboutOf(row);
        if (!about) return skip('no-subject');
        const ref: RowRef = {
          source: ctx.source,
          file: file.sha256,
          row: index,
          key: `${text(row.YEAR)}:${text(row.JURS_TRACKING_ID)}`
        };
        // An empty YEAR is no year (as an empty date column is no day), never year 0.
        const year = text(row.YEAR) === '' ? NaN : Number(text(row.YEAR));
        const when: DayRead | null = Number.isInteger(year)
          ? { when: { year }, rawWhen: row.YEAR, implausible: null }
          : null;
        claims.push(
          sourceClaim({
            row: ref,
            tag: 'status',
            about,
            event: 'status',
            day: when,
            field: 'YEAR',
            measure: measureOf(ctx.measure, 'status'),
            figures: {
              ...figuresOf(row, spec.status.figures),
              ...(spec.status.tiers === undefined ? {} : tierFigures(row, spec.status.tiers))
            },
            values: valuesOf(row, spec.status.values)
          })
        );
        for (const d of spec.dated) {
          const day = readDay(
            row[d.column],
            { source: ctx.source, field: d.column, row, retrievedDay: ctx.retrievedDay },
            ctx.days
          );
          const figures = d.tiers === undefined ? {} : tierFigures(row, d.tiers);
          // No day but homes at this stage: the row says it, so the claim is kept, undated.
          const homes = Object.entries(figures).some(([k, v]) => k !== 'homes' && v !== 0);
          if (!day && !homes) continue;
          claims.push(
            sourceClaim({
              row: ref,
              tag: d.event,
              about,
              event: d.event,
              day,
              field: d.column,
              measure: measureOf(ctx.measure, d.event),
              figures
            })
          );
        }
        const lot = lotOfText(row.APN);
        if (lot && !(about.type === 'lot' && about.id === lot.id)) {
          claims.push(
            sourceClaim({
              row: ref,
              tag: 'link:lot',
              about,
              event: 'link',
              day: null,
              field: 'APN',
              measure: measureOf(ctx.measure, 'link'),
              link: lot
            })
          );
        }
      }).catch(csvCannotRun(ctx.source, file.name));
    }
    return { claims, rows, skipped };
  }
  return { id: spec.id, read };
}

export const stateA2Reader: ReaderEntry = stateReader({
  id: 'hcd-apr-table-a2',
  dated: [
    { event: 'entitled', column: 'ENT_APPROVE_DT1', tiers: '' },
    { event: 'issued', column: 'BP_ISSUE_DT1', tiers: 'BP_' },
    { event: 'certificate', column: 'CO_ISSUE_DT1', tiers: 'CO_' }
  ],
  status: {
    values: {
      unitCategory: 'UNIT_CAT',
      tenure: 'TENURE',
      apn: 'APN',
      priorApn: 'PRIOR_APN',
      address: 'STREET_ADDRESS',
      projectName: 'PROJECT_NAME',
      trackingId: 'JURS_TRACKING_ID',
      sb35: 'APPROVE_SB35',
      notes: 'NOTES'
    },
    figures: { demolished: 'DEM_DES_UNITS', densityBonus: 'DENSITY_BONUS_TOTAL' }
  }
});

export const stateAReader: ReaderEntry = stateReader({
  id: 'hcd-apr-table-a',
  dated: [{ event: 'filed', column: 'APP_SUBMIT_DT' }],
  status: {
    values: {
      applicationStatus: 'APPLICATION_STATUS',
      projectType: 'PROJECT_TYPE',
      sb35: 'APP_SUBMITTED_SB35',
      densityBonusReceived: 'DENSITY_BONUS_RECEIVED',
      densityBonusApproved: 'DENSITY_BONUS_APPROVED',
      unitCategory: 'UNIT_CAT',
      tenure: 'TENURE',
      apn: 'APN',
      address: 'STREET_ADDRESS',
      trackingId: 'JURS_TRACKING_ID',
      notes: 'NOTES'
    },
    figures: {
      proposedHomes: 'TOT_PROPOSED_UNITS',
      approvedHomes: 'TOT_APPROVED_UNITS',
      disapprovedHomes: 'TOT_DISAPPROVED_UNITS'
    },
    tiers: ''
  }
});
