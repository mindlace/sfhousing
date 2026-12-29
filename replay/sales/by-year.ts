import { join } from 'node:path';
import { readData } from '../lib/files';
import { SALES_FOLDER, type HomeSales } from './from-roll';

/** The sales of homes by year, committed beside the sales by lot: for the market. */

export type { HomeSales };

export function readHomeSales(repoRoot: string): HomeSales[] {
  return readData<HomeSales>(join(repoRoot, SALES_FOLDER), 'by-year').sort(
    (a, b) => a.year - b.year
  );
}
