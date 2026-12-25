// A read that stands outside every function.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MARKET: unknown = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../enrichment/market.json'), 'utf8')
);
