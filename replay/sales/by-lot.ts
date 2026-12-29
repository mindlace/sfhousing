import { join } from 'node:path';
import { readData } from '../lib/files';
import { SALES_FOLDER, type Sale } from './from-roll';

/**
 * The sales by lot, committed in replay/data/sales/: for learning rules from the record. No engine
 * may import it (replay/boundary.spec.ts).
 */

export { SALES_FOLDER, type Sale };

export function readSales(repoRoot: string): Sale[] {
  return readData<Sale>(join(repoRoot, SALES_FOLDER), 'by-lot');
}
