import { describe, expect, it } from 'vitest';
import type { LargeJobReading } from '../history/large-jobs';
import { repoRoot } from '../test/fixture';
import type { BlindKnown } from './blind';
import {
  buildingKnown,
  heldOut,
  jobKnown,
  linesOfKnown,
  measuredOn,
  planKnown,
  readLargeBuildings,
  type LargeBuilding
} from './known-sizes';
import { ADDITION, BUILDING, madeCity } from './step-fixture';
import { building, buildingSources, OFFICES, planning, spreads } from './sources-fixture';
import { cleanBuildings } from './spreads';
import { sizesFrom } from './step';

const city = madeCity();
const shown = sizesFrom(city, spreads);
const { things } = city.things.history;

const read = (thing: string, more: Partial<LargeBuilding> = {}): LargeBuilding => ({
  ...{ thing, usesAfter: ['office', 'retail'] },
  sizes: [{ use: 'whole', squareFeet: 10_500, measure: 'gross', document: 'a' }],
  ...more
});

describe('a large building', () => {
  it('is held to the uses and to each size of the whole that its documents give', () => {
    expect(buildingKnown(read(BUILDING), shown)).toMatchObject({
      ...{ usesRight: true, inside: true, known: [10_500], source: ['planning'] },
      made: { squareFeet: 10_000 }
    });
    const sizes = [{ use: 'whole', squareFeet: 90_000, measure: 'gross', document: 'a' }];
    const far = buildingKnown(read(BUILDING, { usesAfter: ['office'], sizes }), shown);
    expect(far).toMatchObject({ usesRight: false, inside: false });
  });

  it('has no right uses while it lacks one that its documents name', () => {
    const shops = read(`permit:${ADDITION}`, { usesAfter: ['office', 'retail'] });
    expect(buildingKnown(shops, shown)).toMatchObject({ usesRight: false, uses: ['office'] });
  });

  it('is an alteration held to its net new floor and to its uses', () => {
    const sizes = [
      { use: 'whole', squareFeet: 90_000, measure: 'gross', document: 'a' },
      { use: 'whole', squareFeet: 720, measure: 'net new', document: 'a' }
    ];
    const own = read(`permit:${ADDITION}`, { sizes, usesAfter: ['office'] });
    expect(buildingKnown(own, shown)).toMatchObject({
      ...{ usesRight: true, uses: ['office'], known: [720], inside: true }
    });
  });

  it('has its size left out where none is made', () => {
    expect(buildingKnown(read('permit:201301010009'), shown)).toMatchObject({
      ...{ made: null, usesRight: false, inside: false }
    });
  });

  it('is one of the 15 that were read, each with a size of the whole', () => {
    const all = readLargeBuildings(repoRoot);
    expect(all).toHaveLength(15);
    for (const b of all)
      expect(
        b.sizes.some((s) => s.use === 'whole'),
        b.thing
      ).toBe(true);
  });
});

describe('a job that was read', () => {
  const job = (more: Partial<LargeJobReading>): LargeJobReading =>
    ({
      ...{ list: 'largest', rank: 1, counted: ADDITION, squareFeet: 'no' },
      ...{ squareFeetRight: null, ...more }
    }) as LargeJobReading;

  it('is right within a tenth of the square feet that the reading gives', () => {
    expect(jobKnown(job({ squareFeetRight: 750 }), 0, shown)).toMatchObject({
      ...{ read: 750, right: true, inside: true },
      made: { squareFeet: 700 }
    });
    expect(jobKnown(job({ squareFeetRight: 1_000 }), 0, shown)).toMatchObject({
      ...{ right: false, inside: true }
    });
    expect(jobKnown(job({ squareFeetRight: 9_000 }), 0, shown)).toMatchObject({
      ...{ right: false, inside: false }
    });
  });

  it('takes what the history states where that was read to be right', () => {
    expect(jobKnown(job({ squareFeet: 'yes' }), 700, shown).right).toBe(true);
    expect(jobKnown(job({ squareFeet: 'yes' }), 5_000, shown).right).toBe(false);
  });

  it('is apart where the reading is that no floor is stated', () => {
    const none = job({ squareFeet: 'yes' });
    expect(jobKnown(none, 0, shown)).toMatchObject({ of: 'no-floor', read: 0, right: false });
    const estimated = sizesFrom(city, spreads);
    estimated.jobs[0].added.office!.mark = 'estimated';
    expect(jobKnown(none, 0, estimated)).toMatchObject({
      ...{ of: 'no-floor', right: true, made: { squareFeet: 700 } }
    });
  });

  it('is missing, and never right, where no job of the sizes has it', () => {
    const lost = { ...shown, jobs: [] };
    for (const reading of [job({ squareFeet: 'yes' }), job({ squareFeetRight: 750 })])
      for (const stated of [0, 700])
        expect(jobKnown(reading, stated, lost)).toMatchObject({
          ...{ of: 'no-job', made: null, right: false, inside: false },
          together: { right: false, inside: false }
        });
  });

  it('settles nothing where the reading was unsure', () => {
    expect(jobKnown(job({ squareFeet: 'unsure' }), 700, shown)).toMatchObject({
      ...{ of: 'unsettled', read: null, right: false }
    });
  });

  it('is held to the nearest of four sums, and to added with moved apart', () => {
    const sizes = sizesFrom(city, spreads);
    const [own] = sizes.jobs;
    const amount = own.added.office!;
    own.moved = [{ from: 'office', to: 'retail', amount: { ...amount, squareFeet: 300 } }];
    const known = jobKnown(job({ squareFeetRight: 700 }), 0, sizes);
    expect(known).toMatchObject({ right: true, together: { right: false } });
    expect(jobKnown(job({ squareFeetRight: 1_000 }), 0, sizes)).toMatchObject({
      ...{ right: true, together: { right: true } }
    });
  });

  it('is counted by what the reading says, with the rule of each count', () => {
    const lost = { ...shown, jobs: [] };
    const jobs = [
      jobKnown(job({ squareFeetRight: 750 }), 0, shown),
      jobKnown(job({ rank: 2, squareFeetRight: 9_000 }), 0, shown),
      jobKnown(job({ rank: 3, squareFeet: 'yes' }), 0, shown),
      jobKnown(job({ rank: 4, squareFeet: 'yes' }), 0, lost),
      jobKnown(job({ rank: 5, squareFeet: 'unsure' }), 0, shown)
    ];
    const none = { rows: [], unsized: { 'homes-only': 0, other: 0 } };
    const lines = linesOfKnown({
      buildings: [],
      jobs,
      heldOut: none,
      plan: [],
      energy: [],
      blind: []
    });
    const at = lines.findIndex((l) => l.startsWith('jobs read'));
    expect(lines.slice(at, at + 10)).toEqual([
      'jobs read 5: a number of square feet 2, no floor stated 1, in no job of the sizes 1, not settled 1',
      'of the 2 with a number, held to the nearest of what is added, removed, moved, and added with moved:',
      '  right, within a tenth, 1; inside the low and high 1',
      'and held to what is added with moved alone:',
      '  right, within a tenth, 1; inside the low and high 1',
      expect.stringMatching(/^ {2}largest 2 permit:201001010001: 700 .*, read 9,000$/),
      'of the 1 with no floor stated, the sizes call none stated 0',
      expect.stringMatching(/^ {2}largest 3 permit:201001010001: 700 .*, stated$/),
      'in no job of the sizes, so of no count above:',
      '  largest 4 permit:201001010001: no floor stated'
    ]);
  });
});

describe('the held-out check', () => {
  it("holds Planning's figures to the low and high of the next source, by class and source", () => {
    const hidden = sizesFrom(city, spreads, { hide: 'planning' });
    const { rows, unsized } = heldOut(shown, hidden, things, new Set());
    expect(rows).toEqual([
      { class: 'other', source: 'roll', n: 1, inside: 1, apart: 1, apartInside: 1 }
    ]);
    expect(unsized).toEqual({ 'homes-only': 0, other: 0 });
    expect(heldOut(shown, hidden, things, new Set([BUILDING])).rows[0].apart).toBe(0);
  });

  it('counts as measured on every building that a spread of buildings rests on', () => {
    // One on a lot of its own; two on one lot, of which one has a figure of Planning's alone.
    const [one, two] = ['201301010001', '201301010002'];
    const from = buildingSources(
      [
        building({ stories: 3 }),
        building({ id: two, project: 'two', stories: 1 }),
        planning(OFFICES)
      ],
      { rolls: [] }
    );
    expect([...measuredOn(from, [], spreads)]).toEqual([`permit:${one}`]);
    const [clean] = cleanBuildings(buildingSources([building(), planning(OFFICES)]));
    expect([...measuredOn(from, [{ ...clean, thing: 'permit:3' }], spreads)]).toEqual([
      ...['permit:3', `permit:${one}`]
    ]);
    // Not one that the spread leaves out: its cost is far under what its part of the shape costs.
    const costs = { [`permit:${one}`]: 1_000 };
    expect([
      ...measuredOn({ ...from, costs: new Map(Object.entries(costs)) }, [], spreads)
    ]).toEqual([]);
  });
});

describe('the outside lists', () => {
  const row = {
    ...{ name: 'A tower', year: 2015, squareFeet: 9_500, stated: 9_000 },
    ...{ approved: null, within: true, why: null },
    things: [{ thing: BUILDING, held: '', stated: 9_000, basis: '' }]
  };
  const plan = planKnown(row as unknown as Parameters<typeof planKnown>[0], shown);

  it("holds a building's offices to the Downtown Plan's", () => {
    expect(plan).toMatchObject({ plan: 9_500, history: 9_000, made: { squareFeet: 9_000 } });
  });

  it('has 0 offices of a building with no office floor, not its total', () => {
    const sizes = sizesFrom(madeCity(), spreads);
    const own = sizes.things.get(BUILDING)!;
    own.byUse = { retail: own.total! };
    const made = planKnown(row as unknown as Parameters<typeof planKnown>[0], sizes).made;
    expect(made).toMatchObject({ squareFeet: 0, low: 0, high: 0 });
    sizes.things.set(BUILDING, { ...own, total: null, byUse: {} });
    expect(planKnown(row as unknown as Parameters<typeof planKnown>[0], sizes).made).toBeNull();
  });

  it('says where the history has what was approved, not what was built', () => {
    const known = { rows: [], unsized: { 'homes-only': 0, other: 0 } };
    const lines = linesOfKnown({
      ...{ buildings: [], jobs: [], heldOut: known, energy: [], blind: [] },
      plan: [{ ...plan, made: null, approved: true }]
    });
    expect(lines).toContain(
      '  2015 A tower: plan 9,500; sizes none, off -; history 9,000 as approved, off 5.3%'
    );
  });

  it('is printed with the misses named', () => {
    const lines = linesOfKnown({
      buildings: [buildingKnown(read(BUILDING), shown)],
      jobs: [],
      heldOut: { rows: [], unsized: { 'homes-only': 0, other: 0 } },
      plan: [plan],
      energy: [{ thing: BUILDING, made: 10_000, reports: [60_000], far: true }],
      blind: []
    });
    expect(lines).toContain(
      'large buildings 1: uses right, those its documents name and no other, 1; a size of the ' +
        "whole, or an alteration's net new floor, inside the low and high 1"
    );
    expect(lines).toContain(
      'buildings with an energy report 1: over three times the size, or under a third, 1'
    );
    expect(lines).toContain(`  ${BUILDING}: 10,000, reports 60,000`);
    expect(lines.some((l) => l.includes('A tower: plan 9,500; sizes 9,000'))).toBe(true);
  });
});

describe('the blind readings', () => {
  it('are counted by buildings and by jobs, with those that miss by name', () => {
    const none = { rows: [], unsized: { 'homes-only': 0, other: 0 } };
    const made = { squareFeet: 700, low: 500, high: 900 };
    const row = (id: string, result: BlindKnown['result'], parts: BlindKnown['parts'] = []) => ({
      ...{ id: `permit:${id}`, of: 'job' as const, result, parts }
    });
    const lines = linesOfKnown({
      ...{ buildings: [], jobs: [], heldOut: none, plan: [], energy: [] },
      blind: [
        row('1', 'inside', [{ name: 'added', read: 750, made }]),
        row('2', 'outside', [{ name: 'added', read: 2_000, made }]),
        row('3', 'no-size', [{ name: 'moved', read: 300, made: null }]),
        row('4', 'none-read'),
        row('5', 'not-read')
      ]
    });
    const at = lines.findIndex((l) => l.startsWith('read blind'));
    expect(lines.slice(at)).toEqual([
      'read blind 5, held to the low and high; the rules were mended after these were read, so this ' +
        'is no blind test. On the first sizes, which were read blind: buildings 27 of 33 and 5 of ' +
        'no size, jobs 16 of 20 and 13 of no size',
      '  buildings 0: inside 0 of 0 - that both size; no size here 0, none read 0, not told 0',
      '  jobs 5: inside 1 of 2 50.0% that both size; no size here 1, none read 1, not told 1',
      '  outside permit:2: added 700 (500 to 900), read 2,000',
      '  no-size permit:3: moved none, read 300',
      '  none-read permit:4: '.trimEnd()
    ]);
  });
});
