/** What the committed sizes were held to when they were made, as facts that a change has to keep. */
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { keyOf } from './job-work';
import { knownSizes, type HeldOut, type KnownReport } from './known-sizes';
import { projectSizes } from './projects';
import { readSizes, type Sizes } from './read';
import { reportOf } from './report';
import { readSources } from './spreads';

const repoRoot = resolve(import.meta.dirname, '../..');
const at = { repoRoot, dataDir: resolve(repoRoot, 'reference/data') };
const sizes: Sizes = readSizes(at.dataDir);
let known: KnownReport;
/** By what, and by its uses: how many of 2005 to 2025 there are, with a size, and of their cost. */
const covered: Record<string, string[]> = {};
beforeAll(() => {
  known = knownSizes(at);
  const from = readSources(at);
  const { leftOut } = projectSizes(from, sizes.spreads, sizes.things);
  const report = reportOf(sizes, { things: from.history.things, costs: from.costs, leftOut });
  for (const [what, state, uses, number, sized, share, , ofCost] of report[0].body)
    if (state.endsWith('2005 to 2025'))
      covered[`${what}, ${uses}`] = [number, sized, share, ofCost];
}, 120_000);

describe('the committed sizes', () => {
  it('cover the work of 2005 to 2025: how many, with a size, their share and that of cost', () => {
    expect(covered).toEqual({
      'buildings, homes only': ['1,564', '1,450', '92.7%', '87.9%'],
      'buildings, homes and other uses': ['427', '406', '95.1%', '92.6%'],
      'buildings, other uses only': ['246', '187', '76.0%', '96.8%'],
      'buildings, no use found': ['52', '28', '53.8%', '30.9%'],
      'demolitions, homes only': ['524', '253', '48.3%', '39.5%'],
      'demolitions, homes and other uses': ['34', '20', '58.8%', '43.3%'],
      'demolitions, other uses only': ['610', '325', '53.3%', '57.4%'],
      'demolitions, no use found': ['171', '68', '39.8%', '70.2%']
    });
  });

  it("hold 75 to 85% of Planning's figures with Planning hidden, for each class", () => {
    const share = (of: HeldOut['class']): number => {
      const own = known.heldOut.rows.filter((r) => r.class === of);
      const all = (key: 'n' | 'inside'): number => own.reduce((n, r) => n + r[key], 0);
      return all('inside') / all('n');
    };
    for (const of of ['homes-only', 'other'] as const) {
      expect(share(of), of).toBeGreaterThanOrEqual(0.75);
      expect(share(of), of).toBeLessThanOrEqual(0.85);
    }
  });

  it('have a known size of each large building in the low and high, but for two', () => {
    const made = known.buildings.map((b) => [b.thing.slice(7), b.made?.squareFeet, b.inside]);
    expect(made).toEqual([
      ['200110130668', 561_000, true],
      ['200208154137', 771_407, true],
      ['201108011461', 510_300, true],
      ['201112090400', 1_019_848, false],
      ['201211093897', 101_710, false],
      ['201303132080', 1_743_000, true],
      ['201305015894', 552_507, true],
      ['201312204747', 756_100, true],
      ['201406239136', 214_065, true],
      ['201409045458', 750_370, true],
      ['201410209377', 355_863, true],
      ['201606200387', 1_372_500, true],
      ['201806293425', 649_376, true],
      ['201808066535', 205_808, true],
      ['201910073785', 319_119, true]
    ]);
  });

  // The bar was met on the first data, 27 of 33 and 16 of 20 inside; the rules were mended after.
  it('are held to the 80 buildings and jobs that were read blind', () => {
    const of = (kind: 'building' | 'job') => {
      const own = known.blind.filter((b) => b.of === kind);
      const count = (result: string) => own.filter((b) => b.result === result).length;
      return { inside: count('inside'), outside: count('outside'), none: count('no-size') };
    };
    expect(of('building')).toEqual({ inside: 28, outside: 4, none: 6 });
    expect(of('job')).toEqual({ inside: 18, outside: 4, none: 11 });
  });

  it('add no floor by the revisions of 1345 Turk and 98 Pennsylvania', () => {
    const revisions = ['200911131168', '202305087336'];
    expect(sizes.jobs.filter((j) => j.permits.some((id) => revisions.includes(id)))).toEqual([]);
    for (const id of revisions) expect(sizes.things.has(keyOf(id)), id).toBe(false);
  });
});
