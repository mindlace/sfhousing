// A table read while the module loads: before any part of a build starts recording.
import * as files from 'node:fs';
import { join } from 'node:path';

const { readFileSync } = files;
const load = (): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../enrichment/market.json'), 'utf8'));

export const MARKET = load();
