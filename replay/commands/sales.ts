import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashFiles } from '../../reference/lib/key';
import type { Io } from '../cli';
import { dataProblems, writeData } from '../lib/files';
import { lockedEntry } from '../lib/sources';
import { landLotOf, readParcelRows } from '../lots/parcels';
import { rollPages, type RawRoll } from '../lots/roll';
import { readSales, SALES_FOLDER } from '../sales/by-lot';
import { readHomeSales } from '../sales/by-year';
import { homeSales, salesOf, type RollSale, type Sale } from '../sales/from-roll';

const SOURCES = ['replay-assessor-roll', 'datasf-parcel-attrs'];
const CODE = [
  'replay/sales/from-roll.ts',
  'replay/commands/sales.ts',
  'replay/lots/roll.ts',
  'replay/lots/parcels.ts'
];

/** The roll's row with two columns of the file that RawRoll does not name. */
type SoldRow = RawRoll & { current_sales_date?: string; assessed_land_value?: string };

/** What the files under replay/data/sales/ are made from. */
export function salesInputs(repoRoot: string) {
  return {
    sources: SOURCES.map((id) => ({
      id,
      files: lockedEntry(repoRoot, id).files.map((f) => f.sha256)
    })),
    code: hashFiles(repoRoot, CODE)
  };
}

/** [] when the committed sales were made from what is committed now. It needs no raw file. */
export function salesProblems(repoRoot: string): string[] {
  const dir = join(repoRoot, SALES_FOLDER);
  const again = 'run npx tsx replay/cli.ts sales';
  if (!existsSync(join(dir, 'manifest.json')))
    return [`${SALES_FOLDER}: nothing written; ${again}`];
  return dataProblems(dir, salesInputs(repoRoot)).map((problem) =>
    problem.endsWith('its inputs changed')
      ? `${SALES_FOLDER}: made from other sources or code; ${again}`
      : problem
  );
}

/** What each roll says of each parcel's latest sale, a page of the raw cache at a time. */
function rollSales(repoRoot: string): RollSale[] {
  const rows: RollSale[] = [];
  for (const page of rollPages(repoRoot))
    for (const row of page as SoldRow[]) {
      rows.push({
        roll: Number(row.closed_roll_year),
        parcel: row.parcel_number,
        day: row.current_sales_date?.slice(0, 10) ?? null,
        use: row.use_code ?? '',
        propertyClass: row.property_class_code ?? '',
        homes: Number(row.number_of_units ?? 0),
        value: Number(row.assessed_land_value ?? 0) + Number(row.assessed_improvement_value ?? 0)
      });
    }
  return rows;
}

const count = (sales: Sale[], keep: (s: Sale) => boolean): number => sales.filter(keep).length;

/** Writes replay/data/sales/ from the raw cache. */
export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('sales takes nothing');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const inputs = salesInputs(repoRoot);
  const rows = rollSales(repoRoot);
  const made = salesOf(rows, landLotOf(readParcelRows(repoRoot)));
  writeData(join(repoRoot, SALES_FOLDER), { 'by-lot': made, 'by-year': homeSales(made) }, inputs);

  const sales = readSales(repoRoot);
  const after = (s: Sale) => s.day >= '2025';
  const rest = sales.filter((s) => !s.undercounted && !after(s));
  io.out(`sales ${sales.length}`);
  io.out(`before 2007 ${count(sales, (s) => s.undercounted)}, after 2024 ${count(sales, after)}`);
  io.out(
    `of the rest, moved the value ${count(rest, (s) => s.moved === true)}, ` +
      `did not ${count(rest, (s) => s.moved === false)}, ` +
      `cannot say ${count(rest, (s) => s.moved === null)}`
  );
  for (const y of readHomeSales(repoRoot)) {
    io.out(`${y.year} sales ${y.sales}, valued ${y.valued}, middle ${y.middleValue}`);
  }
  return 0;
}
