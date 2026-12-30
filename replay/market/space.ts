import { strFromU8, unzipSync } from 'fflate';
import type { Use } from '../../reference/lib/uses';

/**
 * A county's jobs by the kind of building space they use, from a year of the federal quarterly
 * census of employment and wages.
 */

/** The record's uses but housing. */
export type SpaceUse = Exclude<Use, 'housing'>;
export type JobGroup = SpaceUse | 'government' | 'unplaced';

/** The federal industry codes of each use, private jobs only. `less` is taken off. */
export const SPACE_INDUSTRIES: Record<SpaceUse, { codes: string[]; less?: string[] }> = {
  // Information, finance, property, professional, head offices, support services.
  office: { codes: ['51', '52', '53', '54', '55', '56'] },
  // Shops, restaurants and bars, personal services.
  retail: { codes: ['44-45', '722', '812'] },
  hotel: { codes: ['721'] },
  // Manufacturing; wholesale, transport, warehouses and utilities. Transport and utilities are
  // hidden to 2016, but the group 1021 less shops always gives them.
  industrial: { codes: ['1013', '1021'], less: ['44-45'] },
  // Clinics, private hospitals, nursing homes.
  medical: { codes: ['621', '622', '623'] },
  // Private schools, arts and recreation, associations.
  institutional: { codes: ['61', '71', '813'] }
};

export const JOB_GROUPS: JobGroup[] = [
  ...(Object.keys(SPACE_INDUSTRIES) as SpaceUse[]),
  'government',
  'unplaced'
];

/** The owners in the file: all of them together, private, and the public ones. */
const ALL_OWNERS = '0';
const PRIVATE = '5';
/** Federal, state and local government. */
const PUBLIC_OWNERS = ['1', '2', '3'];
const ALL_INDUSTRIES = '10';

/** The columns read. Without the disclosure code, a hidden industry would read as 0 jobs. */
const COLUMNS = ['own_code', 'industry_code', 'disclosure_code', 'annual_avg_emplvl'] as const;

/** The fields of a line of a comma-separated file, their quotes taken off. */
export const csvFields = (line: string): string[] =>
  [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1].replace(/^"|"$/g, ''));

/** The sum, or null when any part is unknown. */
const sumOf = (values: (number | null)[]): number | null =>
  values.reduce<number | null>(
    (sum, value) => (sum === null || value === null ? null : sum + value),
    0
  );

/**
 * The county's jobs by owner and industry. A hidden row is null: the file writes 0 beside its
 * disclosure code 'N'.
 */
function countyRows(zip: Buffer, county: string): (own: string, code: string) => number | null {
  const held = unzipSync(zip, {
    filter: (file) => file.name.slice(file.name.lastIndexOf('/') + 1).includes(` ${county} `)
  });
  const [bytes] = Object.values(held);
  if (!bytes) throw new Error(`no jobs file of county ${county}`);
  const [head, ...lines] = strFromU8(bytes).split('\n');
  const heads = csvFields(head.trim());
  const [own, industry, disclosure, employment] = COLUMNS.map((column) => {
    const at = heads.indexOf(column);
    if (at < 0) throw new Error(`the jobs file of county ${county} has no column ${column}`);
    return at;
  });
  const rows = new Map(
    lines.map((line) => {
      const fields = csvFields(line.trim());
      return [
        `${fields[own]} ${fields[industry]}`,
        { hidden: fields[disclosure] === 'N', jobs: fields[employment] }
      ];
    })
  );
  return (own, code) => {
    const row = rows.get(`${own} ${code}`);
    if (!row || row.hidden) return null;
    const jobs = row.jobs?.trim() ? Number(row.jobs) : NaN;
    if (!Number.isFinite(jobs)) {
      throw new Error(`county ${county}, owner ${own}, industry ${code}: no number of jobs`);
    }
    return jobs;
  };
}

/** A year's jobs by group. A group with a hidden industry is null, and then so is `unplaced`. */
export function jobsBySpace(zip: Buffer, county: string): Record<JobGroup, number | null> {
  const jobs = countyRows(zip, county);
  const total = jobs(ALL_OWNERS, ALL_INDUSTRIES);
  if (total === null) throw new Error(`no total of jobs of county ${county}`);
  const privateSum = (codes: string[]) => sumOf(codes.map((code) => jobs(PRIVATE, code)));
  const use = (space: SpaceUse): number | null => {
    const { codes, less = [] } = SPACE_INDUSTRIES[space];
    const [held, taken] = [privateSum(codes), privateSum(less)];
    return held === null || taken === null ? null : held - taken;
  };
  const groups = {
    office: use('office'),
    retail: use('retail'),
    hotel: use('hotel'),
    industrial: use('industrial'),
    medical: use('medical'),
    institutional: use('institutional'),
    government: sumOf(PUBLIC_OWNERS.map((own) => jobs(own, ALL_INDUSTRIES)))
  };
  const values = Object.values(groups);
  const known = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (known > total) {
    throw new Error(`county ${county}: the groups hold more jobs than the total, ${total}`);
  }
  return { ...groups, unplaced: values.includes(null) ? null : total - known };
}
