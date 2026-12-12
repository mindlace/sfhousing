import { rawPath } from '../../pipeline/lib/lock';
import { measureOf } from '../lib/catalogue';
import { CannotRun } from '../lib/cannot-run';
import type { RowRef, SourceClaim } from '../lib/claim';
import { figuresOf, sourceClaim, valuesOf } from '../lib/claim';
import { csvCannotRun, streamCsv } from '../lib/csv';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { entryOf } from '../lib/reader';

/** The two header records of the 2007 file, each field trimmed; every later year repeats them. */
export const LAYOUT_2007: readonly [string[], string[]] = [
  [
    'Survey',
    'State',
    '6-Digit',
    'County',
    'Census Place',
    'FIPS Place',
    'FIPS MCD',
    'Pop',
    'CSA',
    'CBSA',
    'Footnote',
    'Central',
    'Zip',
    'Region',
    'Division',
    'Number of',
    'Place',
    '',
    '1-unit',
    '',
    '',
    '2-units',
    '',
    '',
    '3-4 units',
    '',
    '',
    '5+ units',
    '',
    '',
    '1-unit rep',
    '',
    '',
    '2-units rep',
    '',
    '',
    '3-4 units rep',
    '',
    '',
    '5+ units rep'
  ],
  [
    'Date',
    'Code',
    'ID',
    'Code',
    'Code',
    'Code',
    'Code',
    '',
    'Code',
    'Code',
    'Code',
    'City',
    'Code',
    'Code',
    'Code',
    'Months Rep',
    'Name',
    'Bldgs',
    'Units',
    'Value',
    'Bldgs',
    'Units',
    'Value',
    'Bldgs',
    'Units',
    'Value',
    'Bldgs',
    'Units',
    'Value',
    'Bldgs',
    'Units',
    'Value',
    'Bldgs',
    'Units',
    'Value',
    'Bldgs',
    'Units',
    'Value',
    'Bldgs',
    'Units',
    'Value'
  ]
];

const SIZE_CLASSES = ['1-unit', '2-units', '3-4 units', '5+ units'];

const trim = (v: string | undefined): string => (v ?? '').trim();

/** The columns the reader reads by position: the identifying ones. */
const COL = { year: 0, state: 1, key: 2, county: 3, months: 15, place: 16 } as const;

function sameRecord(got: string[], want: string[]): boolean {
  return got.length === want.length && got.every((f, i) => trim(f) === want[i]);
}

async function read(input: ReadInput): Promise<ReadResult> {
  const entry = entryOf(input);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1);
  let rows = 0;
  for (const file of entry.files) {
    const named = /^we(\d{4})a\.txt$/.exec(file.name);
    if (!named) throw new CannotRun(`${ctx.source}: ${file.name} is not a place file name`);
    const nameYear = Number(named[1]);
    let found = 0;
    await streamCsv(rawPath(input.rawDir, file), (fields, index) => {
      if (index < 2) {
        if (!sameRecord(fields, LAYOUT_2007[index])) {
          throw new CannotRun(
            `${ctx.source}: ${file.name} header record ${index} is not the 2007 layout`
          );
        }
        return;
      }
      if (index === 2) return;
      rows++;
      if (fields.every((f) => trim(f) === '')) return skip('blank');
      const isSf =
        trim(fields[COL.state]) === '06' &&
        trim(fields[COL.county]) === '075' &&
        trim(fields[COL.place]) === 'San Francisco';
      if (!isSf) return skip('other-place');
      found++;
      const year = Number(trim(fields[COL.year]));
      if (year !== nameYear) {
        throw new CannotRun(
          `${ctx.source}: ${file.name} holds year ${trim(fields[COL.year])}, not ${nameYear}`
        );
      }
      const key = trim(fields[COL.key]);
      const ref: RowRef = {
        source: ctx.source,
        file: file.sha256,
        row: index,
        key: `${year}:${key}`
      };
      const cells: Record<string, unknown> = Object.fromEntries(
        fields.map((f, i) => [String(i), f])
      );
      SIZE_CLASSES.forEach((sizeClass, k) => {
        const at = (n: number) => String(n);
        claims.push(
          sourceClaim({
            row: ref,
            tag: `size:${sizeClass}`,
            about: { type: 'city', id: 'san-francisco' },
            event: 'yearly-total',
            day: { when: { year }, rawWhen: trim(fields[COL.year]), implausible: null },
            field: at(17 + 3 * k),
            measure: measureOf(ctx.measure, 'yearly-total'),
            figures: figuresOf(cells, {
              buildings: at(17 + 3 * k),
              homes: at(18 + 3 * k),
              value: at(19 + 3 * k),
              reportedBuildings: at(29 + 3 * k),
              reportedHomes: at(30 + 3 * k),
              reportedValue: at(31 + 3 * k)
            }),
            values: {
              definition: 'census-bps-new-private-authorised',
              sizeClass,
              ...valuesOf(cells, { monthsReported: at(COL.months) })
            }
          })
        );
      });
    }).catch(csvCannotRun(ctx.source, file.name));
    if (found !== 1) {
      throw new CannotRun(
        `${ctx.source}: ${file.name} has ${found} San Francisco records, not one`
      );
    }
  }
  return { claims, rows, skipped };
}

export const censusReader: ReaderEntry = { id: 'census-bps-place-annual', read };
