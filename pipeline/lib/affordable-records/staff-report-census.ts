/**
 * The staff-report census: the workbook's San Francisco new-construction awards of 2018 to 2025
 * (either credit) whose State staff report is neither held under the records folder nor named in
 * staff-reports.json's notFound.
 *
 * CLI: npx tsx pipeline/lib/affordable-records/staff-report-census.ts <ctcac csv>
 *        <staff-reports.json> <held dir>
 * Prints each missing application; exit 1 when any, 2 on bad arguments.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStaffReports } from '../../enrichment/staff-reports-schema';
import { workbookApplications, type WorkbookApplication } from './applications';

const FIRST_YEAR = 2018;
const LAST_YEAR = 2025;

/** The workbook's construction column names new construction. */
function isNewConstruction(a: WorkbookApplication): boolean {
  return /^new construction$/i.test(a.construction.trim());
}

/**
 * Awards the workbook holds (San Francisco, new construction, 2018 to 2025) with no held report
 * and no notFound entry, sorted.
 */
export function staffReportsMissing(
  apps: readonly WorkbookApplication[],
  held: ReadonlySet<string>,
  notFound: readonly string[]
): string[] {
  const named = new Set(notFound);
  return apps
    .filter((a) => a.year >= FIRST_YEAR && a.year <= LAST_YEAR && isNewConstruction(a))
    .map((a) => a.application)
    .filter((id) => !held.has(id) && !named.has(id))
    .sort();
}

/** The applications of `<dir>/staff-<application>/` folders that hold a PDF. */
export function heldStaffReports(dir: string): Set<string> {
  const out = new Set<string>();
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const m = /^staff-(.+)$/.exec(d.name);
    if (!d.isDirectory() || !m) continue;
    if (readdirSync(join(dir, d.name)).some((f) => f.toLowerCase().endsWith('.pdf'))) {
      out.add(m[1]);
    }
  }
  return out;
}

function main(args: string[]): number {
  if (args.length !== 3 || args.some((a) => !existsSync(a))) {
    console.error('usage: staff-report-census.ts <ctcac csv> <staff-reports.json> <held dir>');
    return 2;
  }
  const [csvPath, jsonPath, heldDir] = args;
  const apps = workbookApplications(readFileSync(csvPath, 'utf8'));
  const file = parseStaffReports(JSON.parse(readFileSync(jsonPath, 'utf8')), jsonPath);
  const missing = staffReportsMissing(
    apps,
    heldStaffReports(heldDir),
    file.notFound.map((n) => n.name)
  );
  for (const id of missing) console.log(`missing: ${id}`);
  console.log(`${missing.length} missing`);
  return missing.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
