/**
 * What the committed sizes were held to when they were made. A session that changes a few of the
 * map's building models makes the sizes again, and must not fail here: what rests on shapes has a
 * tolerance, with the figure of 31 December 2026 beside it. The rest is a fact that has to stay.
 */
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readBuildingSources, type BuildingSources } from './buildings';
import type { Amount, JobSize, ThingSize } from './form';
import { keyOf } from './job-work';
import { knownSizes, type KnownReport } from './known-sizes';
import { projectSizes } from './projects';
import { readSizes, type Sizes } from './read';
import { reportOf } from './report';
import { completedOn, figureOf } from './spreads';

const repoRoot = resolve(import.meta.dirname, '../..');
const at = { repoRoot, dataDir: resolve(repoRoot, 'reference/data') };
const sizes: Sizes = readSizes(at.dataDir);
let from: BuildingSources;
/** By what, and by its uses: how many of 2005 to 2025 there are, and the % with a size and of cost. */
const covered: Record<string, [number: number, sized: number, ofCost: number]> = {};
beforeAll(() => {
  from = readBuildingSources(at);
  const { leftOut } = projectSizes(from, sizes.spreads, sizes.things);
  const report = reportOf(sizes, { things: from.history.things, costs: from.costs, leftOut });
  for (const [what, state, uses, number, , share, , ofCost] of report[0].body)
    if (state.endsWith('2005 to 2025'))
      covered[`${what}, ${uses}`] = [
        Number(number.replace(',', '')),
        parseFloat(share),
        parseFloat(ofCost)
      ];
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

/** How far a figure is from today's, as a share of it. */
const near = (own: number, today: number): number => Math.abs(own / today - 1);
/**
 * Whether the permits and Planning know it as a garage and nothing else, whatever its size says:
 * only garages on its form, no use listed, no home, and no floor of a known use. A garage that has
 * a use by its occupancy code alone is left out.
 */
const isPlainGarage = ({ thing, side, byUse, sameAs }: ThingSize): boolean => {
  const own = from.history.things.get(thing)!;
  const { usesBefore, usesAfter } = own.thing.values;
  const [uses, homes] =
    side === 'after' ? [usesAfter, 'homesPermitted'] : [usesBefore, 'homesRemoved'];
  const stated = from.formUsesOf(thing, side).filter((use) => use !== null);
  return (
    sameAs === undefined &&
    stated.length > 0 &&
    stated.every((use) => use.startsWith('prkng garage')) &&
    !uses &&
    !figureOf(own, homes) &&
    Object.keys(byUse).every((use) => use === 'unknown')
  );
};

describe('the committed sizes', () => {
  it('cover the work of 2005 to 2025: the share with a size and that of cost, less a point', () => {
    const today: typeof covered = {
      'buildings, homes only': [1_564, 92.8, 88.0],
      'buildings, homes and other uses': [427, 95.1, 92.6],
      'buildings, other uses only': [246, 77.2, 98.0],
      'buildings, no use found': [52, 65.4, 85.8],
      'demolitions, homes only': [524, 47.9, 39.5],
      'demolitions, homes and other uses': [34, 58.8, 43.3],
      'demolitions, other uses only': [610, 53.1, 57.4],
      'demolitions, no use found': [171, 73.7, 73.6]
    };
    expect(Object.keys(covered)).toEqual(Object.keys(today));
    for (const [name, [number, sized, ofCost]] of Object.entries(today)) {
      expect(covered[name][0], name).toBe(number);
      expect(covered[name][1], name).toBeGreaterThanOrEqual(sized - 1);
      expect(covered[name][2], `${name}, of cost`).toBeGreaterThanOrEqual(ofCost - 1);
    }
  });

  it('add, move and take out so many square feet by the jobs of 2005 to 2025, within 2%', () => {
    const jobs = sizes.jobs.filter(isOfRecord);
    const all = (of: (j: JobSize) => Amount[]): number =>
      Math.round(sum(jobs.map((j) => floorOf(of(j)))));
    expect(
      near(
        all((j) => Object.values(j.added)),
        8_532_263
      ),
      'added'
    ).toBeLessThan(0.02);
    expect(near(all(movedBy), 5_818_377), 'moved').toBeLessThan(0.02);
    expect(
      near(
        all((j) => Object.values(j.removed)),
        813_091
      ),
      'removed'
    ).toBeLessThan(0.02);
  });

  it('hold a garage to be parking: 1670 Owens Street, and no plain garage with floor', () => {
    expect(sizes.things.get(keyOf('200801243180'))).toMatchObject({
      total: { squareFeet: 0, source: 'form', from: [`form:${keyOf('200801243180')}`] },
      byUse: {},
      parking: { squareFeet: 252_167, source: 'roll' },
      flags: []
    });
    const garages = [...sizes.things.values()].filter((t) => t.total?.source === 'form');
    const [built, demolished] = (['after', 'before'] as const).map((side) =>
      garages.filter((t) => t.side === side)
    );
    // A shape can move a count: 201908290182 is a garage only while it has its lot alone. Beside
    // another building it takes a part of its case's floor, which has a use. So each of the three
    // counts is within 3.
    const isCount = (of: ThingSize[], today: number, name: string): void =>
      expect(Math.abs(of.length - today), `${of.length} ${name}`).toBeLessThanOrEqual(3);
    isCount(built, 281, 'built');
    isCount(demolished, 348, 'demolished');
    // How many have a size for their parking rests on shapes: within 15%. On 31 December 2026: 44 of
    // the buildings with 994,230 square feet, 65 of the demolitions with 407,091.
    const parked = (of: ThingSize[]): number => of.filter((t) => t.parking).length;
    expect(near(parked(built), 44), `${parked(built)} built`).toBeLessThan(0.15);
    expect(near(parked(demolished), 65), `${parked(demolished)} demolished`).toBeLessThan(0.15);

    const plain = [...sizes.things.values()].filter(isPlainGarage);
    isCount(plain, 540, 'plain garages');
    const isEmpty = (t: ThingSize): boolean =>
      t.total?.squareFeet === 0 && Object.keys(t.byUse).length === 0;
    expect(plain.filter((t) => !isEmpty(t)).map((t) => t.thing)).toEqual([]);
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

  it('give a new building none of the older one that stays beside it', () => {
    const of = (id: string) => {
      const { total, byUse } = sizes.things.get(keyOf(id))!;
      const uses = Object.entries(byUse).map(([use, a]) => [use, a.squareFeet]);
      return { total: [total!.squareFeet, total!.low, total!.high], uses, source: total!.source };
    };
    // 55 Ninth Street without 1275 Market Street, and 2558 Mission Street without its theater.
    expect(of('200408111247')).toEqual({
      total: [268_860, 241_974, 295_746],
      uses: [
        ['office', 268_160],
        ['retail', 700]
      ],
      source: 'by-hand'
    });
    expect(of('201301168124')).toEqual({
      total: [139_910, 107_600, 153_901],
      uses: [
        ['housing', 125_160],
        ['retail', 14_750]
      ],
      source: 'by-hand'
    });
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

describe('the rules that made them, run again without the sizes read by hand', () => {
  let known: KnownReport;
  beforeAll(() => {
    known = knownSizes(at);
  }, 120_000);

  it('have a known size of the large buildings in the low and high, but for two or three', () => {
    // On 31 December 2026 all 15 but 201112090400 (1,019,848) and 201211093897 (101,710).
    expect(known.buildings).toHaveLength(15);
    expect(known.buildings.filter((b) => b.inside).length).toBeGreaterThanOrEqual(12);
  });

  // No blind test: the rules were mended with these in hand. On the first sizes, which were read
  // blind, 27 of 33 buildings and 16 of 20 jobs were inside.
  it('have the most of the 80 buildings and jobs that were read in the low and high', () => {
    const inside = (kind: 'building' | 'job'): number =>
      known.blind.filter((b) => b.of === kind && b.result === 'inside').length;
    // 27 on 31 December 2026. Outside: 200411199736, 200604149027, 200607207084, 201206122368,
    // 201211284976. Of no size: 200504200398, 200609142299, 200804169818, 201508285547,
    // 201804095869, 201909121446.
    expect(inside('building')).toBeGreaterThanOrEqual(26);
    // 17. Outside: 200507147542, 201201242756, 201308073757, 201904188411. Of no size: 200601051530,
    // 200601091718, 200603106439, 200702164399, 200804078999, 200905077868, 201203216549,
    // 201511243456, 201512114904, 201608084486, 201804136287, 201907297193.
    expect(inside('job')).toBeGreaterThanOrEqual(15);
  });

  it("hold 75 to 85% of Planning's figures in the low and high, for each class", () => {
    for (const of of ['homes-only', 'other'] as const) {
      const own = known.heldOut.rows.filter((r) => r.class === of);
      const share = sum(own.map((r) => r.inside)) / sum(own.map((r) => r.n));
      expect(share, of).toBeGreaterThanOrEqual(0.75);
      expect(share, of).toBeLessThanOrEqual(0.85);
    }
  });
});
