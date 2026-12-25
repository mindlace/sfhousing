// Tables read once and kept: the part of a build that asks second reads no file.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (name: string): unknown =>
  JSON.parse(readFileSync(join(import.meta.dirname, '../../../enrichment', name), 'utf8'));

let funding: unknown;
export const fundingOnce = (): unknown => (funding ??= read('funding.json'));

const byName = new Map<string, unknown>();
export function table(name: string): unknown {
  if (!byName.has(name)) byName.set(name, read(name));
  return byName.get(name);
}
