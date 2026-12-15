import { readLotItems } from '../lots/run';
import type { How } from '../lots/map';

/** What the lots step made of a lot id as a claim wrote it. */
export interface LotOf {
  current: string;
  how: How;
}

/** The lots step's mapping: the id as written -> today's lot and how it was reached. */
export function readLotHows(dataDir: string): Map<string, LotOf> {
  const out = new Map<string, LotOf>();
  for (const item of readLotItems(dataDir))
    out.set(item.about.id, { current: item.link!.id, how: item.values.how as How });
  return out;
}
