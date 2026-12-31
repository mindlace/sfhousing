import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { claim, kase, linkClaim, permit } from '../group/fixture';
import { holds, useRow } from '../history/space-fixture';
import type { Claim } from '../lib/claim';
import { writeJson } from '../lib/store';
import { USE_HOLDS } from '../lib/uses';
import { repoRoot } from '../test/fixture';
import { floorRepo } from './floor-fixture';
import { sizesItem, writeSizesAnswers } from './question';
import { readSizesTable } from './rules';
import { run } from './sources-fixture';
import { writeRows } from './store';
import { wholeBuilding, WHOLE_BUILDING, type WholeBuildingJob } from './whole-building';

const [LOT, SHOP_LOT, NO_ROLL_LOT] = ['0001001', '0002001', '0003001'];
/** Three on one lot, filed in 2010, 2012 and 2017; a shop; what makes homes of a garage; an addition. */
const [TOWER, SUITE, LATER, SHOP, GARAGE, ADDITION] = [
  '201001010001',
  '201201010002',
  '201701010003',
  '200501010004',
  '201801010005',
  '201801010006'
];
/** One job of two permits. */
const [FIRST, AGAIN] = ['201801010007', '201901010008'];
/** On the lot of the first three, filed in December 2013: nearly four years after the tower. */
const NEXT = '201301010009';
/** Two sized cases that name the tower's permit, the second approved later, and one with no floor. */
const [EARLY_CASE, CASE, NO_FLOOR_CASE] = ['2009-000001PRJ', '2009-000002PRJ', '2009-000003PRJ'];
/** One of the shop, with no floor; one of the job's first permit, and two that name its second. */
const [SHOP_CASE, FIRST_CASE] = ['2005-000004PRJ', '2017-000005PRJ'];
const [AGAIN_CASE, AGAIN_CASE_TOO] = ['2017-000006PRJ', '2017-000007PRJ'];
/** Two more of the shop, approved later: one says nothing at all, one states parking and has no words. */
const [EMPTY_CASE, PARKING_CASE] = ['2005-000008PRJ', '2005-000009PRJ'];
const PLANNING = 'datasf-planning-projects';
const measure = 'planning-cases' as const;
const planningCase = (
  id: string,
  of: string,
  approved: string,
  floor: Record<string, number>,
  description?: string
): Claim[] => [
  claim(PLANNING, kase(id), 'filed', {
    ...{ day: '2009-01-01', field: 'open_date', measure },
    values: { description: description ?? `Offices to homes, ${id}.` }
  }),
  claim(PLANNING, kase(id), 'decided', {
    ...{ day: approved, field: 'project_decision_date', measure },
    values: { decision: 'Approved' }
  }),
  linkClaim(PLANNING, kase(id), permit(of), 'building_permits', { measure }),
  claim('datasf-planning-floor-area', kase(id), 'status', {
    ...{ field: 'floor_area', measure },
    figures: floor
  })
];
const key = (id: string): string => `permit:${id}`;
const row = (id: string, lot: string, description: string, day = '01-01') =>
  useRow(id, { filed: `${id.slice(0, 4)}-${day}`, lot, description });
const toHomes = { changes_use: 0.95, before: holds('office'), after: holds('housing') };

const root = mkdtempSync(join(tmpdir(), 'sizes-whole-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dataDir: string;
beforeAll(() => {
  dataDir = floorRepo(
    root,
    [
      ...row(TOWER, LOT, 'CONVERT OFFICE BUILDING TO 40 APARTMENTS'),
      ...row(SUITE, LOT, 'CHANGE SUITE 200 TO A GYM'),
      ...row(LATER, LOT, 'CHANGE LOBBY TO A CAFE'),
      ...row(SHOP, SHOP_LOT, 'CHANGE SHOP TO OFFICE'),
      ...row(GARAGE, SHOP_LOT, 'ADD A UNIT IN THE GARAGE'),
      ...row(ADDITION, SHOP_LOT, 'ADD A STORY'),
      ...row(FIRST, NO_ROLL_LOT, 'CHANGE OFFICE TO HOMES'),
      ...row(AGAIN, NO_ROLL_LOT, 'REVISION: STAIRS'),
      ...row(NEXT, LOT, 'CHANGE SHOP TO CLINIC', '12-01'),
      ...planningCase(EARLY_CASE, TOWER, '2009-05-01', { 'floorAreaAfter:housing': 5_000 }),
      ...planningCase(CASE, TOWER, '2009-06-01', {
        'floorAreaBefore:office': 12_000,
        'floorAreaAfter:office': 0,
        'floorAreaBefore:retail': 0,
        'floorAreaAfter:retail': 0,
        'floorAreaAfter:housing': 11_000,
        'floorAreaAfter:parking': 1_000
      }),
      ...planningCase(NO_FLOOR_CASE, TOWER, '2009-07-01', { 'floorAreaAfter:housing': 0 }),
      ...planningCase(SHOP_CASE, SHOP, '2005-03-01', {}),
      ...planningCase(EMPTY_CASE, SHOP, '2005-05-01', {}, ''),
      ...planningCase(PARKING_CASE, SHOP, '2005-04-01', { 'floorAreaAfter:parking': 900 }, ''),
      ...planningCase(FIRST_CASE, FIRST, '2017-05-01', { 'floorAreaAfter:housing': 5_000 }),
      ...planningCase(AGAIN_CASE, AGAIN, '2017-06-01', { 'floorAreaAfter:housing': 6_000 }),
      ...planningCase(AGAIN_CASE_TOO, AGAIN, '2017-04-01', { 'floorAreaAfter:housing': 7_000 })
    ],
    {
      space: {
        ...Object.fromEntries([TOWER, SHOP, FIRST].map((id) => [key(id), toHomes])),
        [key(SUITE)]: { changes_use: 0.95, before: holds('office'), after: holds('retail') },
        [key(LATER)]: { changes_use: 0.95, after: holds('retail') },
        [key(NEXT)]: { changes_use: 0.95 },
        [key(GARAGE)]: { homes_from_garage: 0.95 },
        [key(ADDITION)]: { adds_floor_area: 0.95 },
        [key(AGAIN)]: { adds_floor_area: 0.95 }
      },
      judged: { [`${key(FIRST)} ${key(AGAIN)}`]: 'same' }
    }
  );
  const rolls = [
    run(LOT, 12_000, {
      ...{ first: 2008, last: 2010, built: 1920, stories: 4, homes: 0 },
      useCodes: { COMO: 9_000, COMR: 3_000 }
    }),
    run(LOT, 0, { first: 2011, last: 2011, useCodes: {} }),
    run(LOT, 14_000, { first: 2012, last: 2025, homes: 40, useCodes: { MRES: 14_000 } }),
    run(SHOP_LOT, 10_000, { first: 2007, last: 2025, stories: 798, useCodes: { COMO: 10_000 } })
  ];
  const files = writeRows(join(dataDir, 'sizes/rolls'), rolls, (r) => `${r.lot}#${r.first}`, []);
  writeJson(join(dataDir, 'sizes/extract.json'), { rolls: { files } });
  const caseRules = 'reference/rules/sizes-case-of-work.json';
  copyFileSync(join(repoRoot, caseRules), join(root, caseRules));
});

const table = readSizesTable(repoRoot, 'whole-building');
const wanted = (): WholeBuildingJob[] => WHOLE_BUILDING.wanted(dataDir, table);
interface Shown {
  permits: { id: string }[];
  roll?: object;
  planning_case?: { id: string };
  other_changes: object[];
}
const shownOf = (job: WholeBuildingJob) => job.request.state as unknown as Shown;
const stateOf = (id: string) => shownOf(wanted().find((w) => w.thing === key(id))!);
function answer(chances: Record<string, number>): void {
  const items = wanted().flatMap((job) => {
    const noul = chances[job.thing];
    if (noul === undefined) return [];
    const answers = { whole_building: { type: 'noul' as const, noul } };
    return [sizesItem('whole', job, answers, table, '2026-12-30', false)];
  });
  writeSizesAnswers(dataDir, 'whole', items);
}

describe('what is asked', () => {
  it('asks once of each job with a change of use, and not of homes from a garage alone', () => {
    const jobOf = wanted().map((w) => w.thing);
    expect(jobOf).toHaveLength(6);
    expect(jobOf).toEqual([...jobOf].sort());
    expect(jobOf).toEqual(expect.arrayContaining([TOWER, SUITE, LATER, SHOP, NEXT].map(key)));
    expect([key(FIRST), key(AGAIN)].filter((k) => jobOf.includes(k))).toHaveLength(1);
  });

  it('shows every permit of the job whole, with its form', () => {
    const { permits } = stateOf(TOWER);
    expect(permits).toHaveLength(1);
    expect(permits[0]).toMatchObject({
      id: TOWER,
      descriptions: [{ text: 'CONVERT OFFICE BUILDING TO 40 APARTMENTS' }],
      form: [{ use: ['office', 'office'] }]
    });
    const joined = wanted().find((w) => w.permits.length === 2)!;
    const shown = shownOf(joined).permits.map((p) => p.id);
    expect(shown.sort()).toEqual([FIRST, AGAIN]);
  });

  it('shows no answer of a program: none of the uses that the history gives a work', () => {
    for (const job of wanted()) {
      const state = shownOf(job);
      expect(Object.keys(state)).not.toContain('change');
      // The form's uses are all `office`; `housing` is what the history was told.
      const shown = { ...state, planning_case: null, guide: null };
      expect(JSON.stringify(shown)).not.toMatch(/housing|usesBefore|changesUse/);
    }
  });

  it('shows the last roll before the work that lists floor, in words', () => {
    expect(stateOf(TOWER).roll).toEqual({
      year: 2010,
      when: 'before the work',
      square_feet: 12_000,
      by_use: { offices: 9_000, 'shops and restaurants': 3_000 },
      stories: 4,
      homes: 0,
      built: 1920
    });
    expect(stateOf(LATER).roll).toMatchObject({ year: 2017, square_feet: 14_000 });
  });

  it('leaves out more stories than any building of the city has', () => {
    expect(stateOf(SHOP).roll).toMatchObject({ year: 2007 });
    expect(stateOf(SHOP).roll).not.toHaveProperty('stories');
  });

  it("names the seven uses in the record's own words", () => {
    const guide = table.guide.toLowerCase();
    for (const holds of Object.values(USE_HOLDS)) expect(guide).toContain(holds.toLowerCase());
  });

  it('shows the first roll after the filing where none is before it, and says so', () => {
    expect(stateOf(SHOP).roll).toMatchObject({ year: 2007, when: 'after the permit was filed' });
    const none = wanted().find((w) => w.permits.length === 2)!;
    expect(none.request.state).not.toHaveProperty('roll');
  });

  it('shows the other changes on the lot filed within three years, by the days', () => {
    expect(stateOf(TOWER).other_changes).toEqual([
      {
        permits: [SUITE],
        filed: 'about 2 years after the permit',
        descriptions: ['CHANGE SUITE 200 TO A GYM']
      }
    ]);
    expect(stateOf(LATER).other_changes).toEqual([]);
    expect(stateOf(SHOP).other_changes).toEqual([]);
  });

  it('shows a Planning case of the job by its records, and how many others there are', () => {
    const day = (event: string, on: string) => expect.objectContaining({ event, day: on });
    expect(stateOf(TOWER).planning_case).toEqual({
      id: CASE,
      descriptions: [`Offices to homes, ${CASE}.`],
      days: [day('filed', '2009-01-01'), day('decided', '2009-06-01')],
      floor: { housing: [null, 11_000], office: [12_000, 0], parking: [null, 1_000] },
      other_cases: 2
    });
    // It is on the same lot, and no case names it.
    expect(stateOf(SUITE)).not.toHaveProperty('planning_case');
  });

  it('shows one with words where none states floor, and counts none that says nothing', () => {
    expect(stateOf(SHOP).planning_case).toEqual({
      id: SHOP_CASE,
      descriptions: [`Offices to homes, ${SHOP_CASE}.`],
      days: [expect.anything(), expect.anything()],
      other_cases: 1
    });
  });

  it('shows of several the one approved last, whichever permit of the job it is of', () => {
    const joined = wanted().find((w) => w.permits.length === 2)!;
    expect(shownOf(joined).planning_case).toMatchObject({ id: AGAIN_CASE, other_cases: 2 });
  });

  it('draws half from the buildings of over 10,000 square feet on the roll', () => {
    const [large, rest] = WHOLE_BUILDING.draws;
    expect([large.take, rest.take]).toEqual([40, 40]);
    expect(large.ids(wanted())).toEqual([TOWER, SUITE, NEXT, LATER].map(key));
    expect(rest.ids(wanted())).toHaveLength(2);
    expect(WHOLE_BUILDING.counts(wanted())).toBe(
      'over 10,000 square feet on the roll 4 up to that 1 with no roll 1'
    );
  });
});

describe('wholeBuilding', () => {
  const bars = (whole: number | null, part: number | null) => ({ ...table, bars: { whole, part } });
  const said = (id: string, of = bars(0.8, 0.3)) => wholeBuilding(dataDir, of)(key(id));
  beforeEach(() => answer({}));

  it('is unsure of everything while there is no answer, and needs no rules then', () => {
    expect(wholeBuilding(dataDir)(key(TOWER))).toBe('unsure');
    expect(wholeBuilding(join(root, 'nothing'))(key(TOWER))).toBe('unsure');
  });

  it('is yes at the bar of the whole, no under that of a part, and unsure between', () => {
    answer({ [key(TOWER)]: 0.8, [key(SUITE)]: 0.29, [key(LATER)]: 0.3 });
    expect([said(TOWER), said(SUITE), said(LATER)]).toEqual(['yes', 'no', 'unsure']);
    expect(said(SHOP)).toBe('unsure');
    expect(said(GARAGE)).toBe('unsure');
  });

  it('is unsure between the two bars where the one of the whole is the lower', () => {
    answer({ [key(TOWER)]: 0.8, [key(SUITE)]: 0.29, [key(LATER)]: 0.5 });
    const crossed = bars(0.3, 0.8);
    expect([TOWER, SUITE, LATER].map((id) => said(id, crossed))).toEqual(['yes', 'no', 'unsure']);
  });

  it('says what its one bar decides while the other has none', () => {
    answer({ [key(TOWER)]: 0.99, [key(SUITE)]: 0.01 });
    expect([TOWER, SUITE].map((id) => said(id, bars(null, 0.3)))).toEqual(['unsure', 'no']);
    expect([TOWER, SUITE].map((id) => said(id, bars(0.8, null)))).toEqual(['yes', 'unsure']);
    expect(said(TOWER, bars(null, null))).toBe('unsure');
  });

  it('is no under the bar of a part and unsure from it on, with no bar of the whole', () => {
    answer({ [key(TOWER)]: 0.99, [key(SUITE)]: 0.65, [key(LATER)]: 0.64 });
    const all = [TOWER, SUITE, LATER].map((id) => said(id, bars(null, 0.65)));
    expect(all).toEqual(['unsure', 'unsure', 'no']);
  });

  it('takes any permit of a job', () => {
    const { thing } = wanted().find((w) => w.permits.length === 2)!;
    answer({ [thing]: 0.9 });
    expect([said(FIRST), said(AGAIN)]).toEqual(['yes', 'yes']);
  });

  it('sets the bars as those of a case are set', () => {
    const [whole, part] = WHOLE_BUILDING.bars;
    const cases = (chance: number, yes: number, no: number) => [
      ...Array.from({ length: yes }, () => ({ chance, right: 'yes' as const, squareFeet: 1 })),
      ...Array.from({ length: no }, () => ({ chance, right: 'no' as const, squareFeet: 1 }))
    ];
    const read = [...cases(0.9, 19, 1), ...cases(0.5, 1, 1), ...cases(0.12, 1, 19)];
    expect([whole.name, whole.choose(read).chosen]).toEqual(['whole', 0.55]);
    expect([part.name, part.choose(read).chosen]).toEqual(['part', 0.5]);
    // Clean at a high bar, but on too few readings to let a job in by.
    const few = whole.choose([...cases(0.92, 14, 0), ...cases(0.5, 0, 9)]);
    expect(few.chosen).toBeNull();
    expect(few.rows.at(-1)).toBe(
      'no bar: 0.55 rests on 14 readings that are right, and must on 15 or more'
    );
    const enough = whole.choose([...cases(0.92, 15, 0), ...cases(0.5, 0, 9)]);
    expect(enough.chosen).toBe(0.55);
    expect(enough.rows.join()).not.toContain('no bar');
  });
});
