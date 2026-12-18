import { fnv1a32 } from '../../src/lib/generator/seed';
import { ERAS, type RealBuilding } from './types';

/** Buildings per era drawn in each of the two smaller bands. */
export const PER_ERA = 600;
export const GROUPS = 5;

/** The hidden group of a block: every lot of a block in one group. */
export function groupOf(block: string): 0 | 1 | 2 | 3 | 4 {
  return (fnv1a32('massing-group:' + block) % GROUPS) as 0 | 1 | 2 | 3 | 4;
}

const sampleHash = (id: string): number => fnv1a32('massing-sample:' + id);

type Drawn = Pick<RealBuilding, 'id' | 'band' | 'era'>;

/** By hash, then by id, so the order never depends on the input's. */
const byHash = (a: Drawn, b: Drawn): number =>
  sampleHash(a.id) - sampleHash(b.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The sample: in bands 0 and 1 the first `perEra` of each era by `fnv1a32('massing-sample:' +
 * id)`; bands 2 and 3 whole. In hash order.
 */
export function drawSample<T extends Drawn>(all: T[], perEra: number = PER_ERA): T[] {
  const chosen: T[] = all.filter((b) => b.band >= 2);
  for (const band of [0, 1])
    for (const era of ERAS)
      chosen.push(
        ...all
          .filter((b) => b.band === band && b.era === era)
          .sort(byHash)
          .slice(0, perEra)
      );
  return chosen.sort(byHash);
}
