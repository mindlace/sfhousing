/** What the committed sizes were held to when they were made, as facts that a change has to keep. */
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { blindKnown, readBlind } from './blind';
import type { Amount, JobSize } from './form';
import { keyOf } from './job-work';
import { buildingKnown, knownSizes, readLargeBuildings, type HeldOut } from './known-sizes';
import { projectSizes } from './projects';
import { readSizes, type Sizes } from './read';
import { reportOf } from './report';
import { completedOn, readSources, type SizeSources } from './spreads';

const repoRoot = resolve(import.meta.dirname, '../..');
const at = { repoRoot, dataDir: resolve(repoRoot, 'reference/data') };
const sizes: Sizes = readSizes(at.dataDir);
let from: SizeSources;
/** By what, and by its uses: how many of 2005 to 2025 there are, with a size, and of their cost. */
const covered: Record<string, string[]> = {};
beforeAll(() => {
  from = readSources(at);
  const { leftOut } = projectSizes(from, sizes.spreads, sizes.things);
  const report = reportOf(sizes, { things: from.history.things, costs: from.costs, leftOut });
  for (const [what, state, uses, number, sized, share, , ofCost] of report[0].body)
    if (state.endsWith('2005 to 2025'))
      covered[`${what}, ${uses}`] = [number, sized, share, ofCost];
}, 120_000);

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const floorOf = (amounts: Amount[]): number => sum(amounts.map((a) => a.squareFeet));
const movedBy = (j: JobSize): Amount[] => j.moved.flatMap((m) => m.amount ?? []);
/** Whether the last of its permits was finished in 2005 to 2025. */
const isOfRecord = (j: JobSize): boolean => {
  const days = j.permits.flatMap((id) => completedOn(from.history.things.get(keyOf(id))!) ?? []);
  const last = days.sort().at(-1);
  return j.state === 'delivered' && last !== undefined && last >= '2005' && last < '2026';
};

describe('the committed sizes', () => {
  it('cover the work of 2005 to 2025: how many, with a size, their share and that of cost', () => {
    expect(covered).toEqual({
      'buildings, homes only': ['1,564', '1,450', '92.7%', '87.9%'],
      'buildings, homes and other uses': ['427', '406', '95.1%', '92.6%'],
      'buildings, other uses only': ['246', '187', '76.0%', '96.8%'],
      'buildings, no use found': ['52', '28', '53.8%', '30.9%'],
      'demolitions, homes only': ['524', '252', '48.1%', '39.5%'],
      'demolitions, homes and other uses': ['34', '20', '58.8%', '43.3%'],
      'demolitions, other uses only': ['610', '323', '53.0%', '57.4%'],
      'demolitions, no use found': ['171', '67', '39.2%', '70.1%']
    });
  });

  it('add, move and take out so many square feet by the jobs of 2005 to 2025', () => {
    const jobs = sizes.jobs.filter(isOfRecord);
    const all = (of: (j: JobSize) => Amount[]): number =>
      Math.round(sum(jobs.map((j) => floorOf(of(j)))));
    expect({
      added: all((j) => Object.values(j.added)),
      moved: all(movedBy),
      removed: all((j) => Object.values(j.removed))
    }).toEqual({ added: 8_497_515, moved: 5_620_003, removed: 813_091 });
  });

  it('have each job that was read by hand or by its records as it was read', () => {
    const of = (id: string) => {
      const job = sizes.jobs.find((j) => j.permits.includes(id))!;
      const uses = (by: JobSize['added']) =>
        Object.entries(by).map(([use, a]) => [use, a.squareFeet]);
      const moved = job.moved.map((m) => [m.from, m.to, m.amount?.squareFeet ?? null]);
      return { added: uses(job.added), removed: uses(job.removed), moved, flags: job.flags };
    };
    const none = { added: [], removed: [], moved: [], flags: [] };
    // The Emporium's site, the St. Regis and 462 Bryant, each by its documents.
    expect(of('9925552S')).toEqual({
      ...none,
      added: [['unknown', 1_000_000]],
      removed: [['retail', 775_000]]
    });
    expect(of('200008309233')).toEqual({
      ...none,
      added: [['unknown', 742_570]],
      moved: [['office', 'unknown', 42_000]]
    });
    expect(of('202212057694')).toEqual({
      ...none,
      added: [['office', 49_995]],
      removed: [['office', 3_540]]
    });
    // 921,371 square feet of a campus, at $10 each, are no permit's.
    expect(of('202212087876')).toEqual({ ...none, flags: ['planning-set-aside', 'cost-too-low'] });
    // One studio made of a garage and storage, once.
    expect(of('201409247183')).toEqual({
      ...none,
      moved: [
        ['industrial', 'housing', 416],
        ['parking', 'housing', null]
      ]
    });
    // Two sheds of the Produce Market have no part of its 336,774 square feet.
    for (const id of ['202603187846', '202603187847'])
      expect(sizes.things.get(keyOf(id)), id).toMatchObject({ total: null });
  });

  it('have a known size of each large building in the low and high, but for two', () => {
    const made = readLargeBuildings(repoRoot)
      .map((b) => buildingKnown(b, sizes))
      .map((b) => [b.thing.slice(7), b.made?.squareFeet, b.inside]);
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

  // No blind test: the rules were mended with these in hand. On the first sizes, which were read
  // blind, 27 of 33 buildings and 16 of 20 jobs were inside.
  it('miss these of the 80 buildings and jobs that were read, and no others', () => {
    const results = readBlind(repoRoot).map((r) => blindKnown(r, sizes));
    const of = (kind: 'building' | 'job', result: string) =>
      results
        .filter((b) => b.of === kind && b.result === result)
        .map((b) => b.id.slice(7))
        .sort();
    expect([of('building', 'inside').length, of('job', 'inside').length]).toEqual([28, 17]);
    expect(of('building', 'outside')).toEqual([
      '200604149027',
      '200607207084',
      '201206122368',
      '201211284976'
    ]);
    expect(of('building', 'no-size')).toEqual([
      '200504200398',
      '200609142299',
      '200804169818',
      '201508285547',
      '201804095869',
      '201909121446'
    ]);
    expect(of('job', 'outside')).toEqual([
      '200507147542',
      '201201242756',
      '201308073757',
      '201904188411'
    ]);
    expect(of('job', 'no-size')).toEqual([
      '200601051530',
      '200601091718',
      '200603106439',
      '200702164399',
      '200804078999',
      '200905077868',
      '201203216549',
      '201511243456',
      '201512114904',
      '201608084486',
      '201804136287',
      '201907297193'
    ]);
    expect([...of('building', 'none-read'), ...of('job', 'none-read')]).toEqual(['202111152384']);
  });

  it('add no floor by the revisions of 1345 Turk and 98 Pennsylvania', () => {
    const revisions = ['200911131168', '202305087336'];
    expect(sizes.jobs.filter((j) => j.permits.some((id) => revisions.includes(id)))).toEqual([]);
    for (const id of revisions) expect(sizes.things.has(keyOf(id)), id).toBe(false);
    // The building of 98 Pennsylvania itself is there, once.
    const own = [...sizes.things.values()].filter(
      (t) => t.thing === keyOf('201612235806') || t.sameAs === keyOf('201612235806')
    );
    expect(own).toMatchObject([{ thing: keyOf('201612235806'), total: { squareFeet: 38_538 } }]);
  });
});

describe('the rules that made them, run again with Planning hidden', () => {
  let rows: HeldOut[];
  beforeAll(() => {
    rows = knownSizes(at).heldOut.rows;
  }, 120_000);

  it("hold 75 to 85% of Planning's figures in the low and high, for each class", () => {
    for (const of of ['homes-only', 'other'] as const) {
      const own = rows.filter((r) => r.class === of);
      const share = sum(own.map((r) => r.inside)) / sum(own.map((r) => r.n));
      expect(share, of).toBeGreaterThanOrEqual(0.75);
      expect(share, of).toBeLessThanOrEqual(0.85);
    }
  });
});
