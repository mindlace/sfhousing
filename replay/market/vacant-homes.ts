import { strFromU8, unzipSync } from 'fflate';

/**
 * A county's homes, vacant homes and homes for rent from the one-year American Community Survey,
 * and a metro area's rental vacancy from the Census Housing Vacancy Survey.
 */

export interface VacantHomes {
  homes: number;
  vacant: number;
  forRent: number;
}

/** A figure of a file, which must be a number. */
function figure(text: string | null | undefined, what: string): number {
  const value = text?.trim() ? Number(text) : NaN;
  if (!Number.isFinite(value)) throw new Error(`${what}: no figure`);
  return value;
}

/** The homes of a county, once its two tables give the same number of them vacant. */
function agreeing(
  county: string,
  { vacantOfAll, ...homes }: VacantHomes & { vacantOfAll: number }
): VacantHomes {
  if (homes.vacant !== vacantOfAll) {
    throw new Error(
      `county ${county}: ${vacantOfAll} homes vacant in B25002, ${homes.vacant} in B25004`
    );
  }
  return homes;
}

/** The estimates of a year's zip: `e2006…txt`, or 2005's `….e.2005-1yr`. */
const isEstimates = (path: string): boolean => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.startsWith('e') || name.includes('e.2005');
};

/** A year of 2005 to 2019: the zip of the estimates and the file that gives each place's record number. */
export function sequenceYear(zip: Buffer, places: string, county: string): VacantHomes {
  const place = places.split('\n').find((line) => line.includes(`05000US${county}`));
  if (!place) throw new Error(`the places hold no county ${county}`);
  // Characters 14 to 20 of the geography line.
  const record = place.slice(13, 20);
  const [bytes] = Object.values(unzipSync(zip, { filter: (file) => isEstimates(file.name) }));
  if (!bytes) throw new Error('the zip holds no estimates');
  const fields = strFromU8(bytes, true)
    .split('\n')
    .map((line) => line.trim().split(','))
    .find((row) => row[5] === record);
  if (!fields) throw new Error(`the estimates hold no row of county ${county}`);
  const field = (number: number) =>
    figure(fields[number - 1], `county ${county}, field ${number} of the estimates`);
  // Fields 8 to 10 are B25002 (homes, occupied, vacant); 41 starts B25004 (vacant, for rent).
  return agreeing(county, {
    homes: field(8),
    vacantOfAll: field(10),
    vacant: field(41),
    forRent: field(42)
  });
}

/** The county's row of a table, its figures by their column heads. */
function countyFigures(table: string, county: string): (column: string) => number {
  const [head, ...lines] = table.split('\n').map((line) => line.trim().split('|'));
  const row = lines.find((fields) => fields[0] === `0500000US${county}`);
  if (!row) throw new Error(`a table holds no row of county ${county}`);
  return (column) => figure(row[head.indexOf(column)], `county ${county}, column ${column}`);
}

/** A year from 2021 on: the tables B25002 and B25004. */
export function tableYear(b25002: string, b25004: string, county: string): VacantHomes {
  const all = countyFigures(b25002, county);
  const vacant = countyFigures(b25004, county);
  return agreeing(county, {
    homes: all('B25002_E001'),
    vacantOfAll: all('B25002_E003'),
    vacant: vacant('B25004_E001'),
    forRent: vacant('B25004_E002')
  });
}

/** A year at a column's head, whatever mark of a note or revision follows it. */
const YEAR_HEAD = /^\s*((?:19|20)\d\d)(?:\\r?\d+|\*+)?\s*$/;

/** The metro's rental vacancy by year from the rows of one sheet. The last column of a year that was revised. */
export function metroVacancy(rows: (string | null)[][]): { year: number; percent: number }[] {
  const byYear = new Map<number, number>();
  let years: (number | undefined)[] = [];
  for (const row of rows) {
    // A sheet has several blocks, each under its own row of years.
    const head = row.map((cell) => {
      const year = YEAR_HEAD.exec(cell ?? '')?.[1];
      return year ? Number(year) : undefined;
    });
    if (head.some((year) => year !== undefined)) years = head;
    else if (row[1]?.startsWith('San Francisco')) {
      years.forEach((year, column) => {
        if (year === undefined) return;
        const percent = figure(row[column], `San Francisco's rental vacancy of ${year}`);
        // The file holds binary fractions of a figure of one decimal.
        byYear.set(year, Math.round(percent * 10) / 10);
      });
    }
  }
  if (!byYear.size) throw new Error('the sheet has no San Francisco row under a row of years');
  return [...byYear].map(([year, percent]) => ({ year, percent }));
}
