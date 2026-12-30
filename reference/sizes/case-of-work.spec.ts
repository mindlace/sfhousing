import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, kase, linkClaim, lot, permit } from '../group/fixture';
import type { BarCase } from '../history/bars';
import { groupHere, historyRepo } from '../history/history-repo';
import { HISTORY_RULE_PATHS } from '../history/rules';
import { writeHistory } from '../history/space-fixture';
import { repoRoot } from '../test/fixture';
import {
  CASE_OF_WORK,
  casePairs,
  casesOfWork,
  letInBar,
  putOutBar,
  type CaseJob
} from './case-of-work';
import { sizesItem, writeSizesAnswers } from './question';
import { readSizesTable } from './rules';

const PLANNING = 'datasf-planning-projects';
const measure = 'planning-cases' as const;
const LOT = '0001001';
/** The lot's number before it was merged into today's. */
const OLD_LOT = '0001009';

const [TOWER, REPAIR, SHOP] = ['201801010001', '201801010002', '201801010003'];
/** The shop's lot, and one the shop is not on. */
const [SHOP_LOT, FAR_LOT] = ['0002002', '0003003'];
const [OWN, ON_LOT, EARLY, NO_FLOOR, NAMES_SHOP, NAMES_SHOP_TOO] = [
  '2016-000001PRJ',
  '2017-000002PRJ',
  '2006.0003',
  '2017-000004PRJ',
  '2017-000005PRJ',
  '2005.0006'
];
const keys = {
  tower: `permit:${TOWER}`,
  shop: `permit:${SHOP}`,
  own: `case:${OWN}`,
  onLot: `case:${ON_LOT}`,
  namesShop: `case:${NAMES_SHOP}`,
  namesShopToo: `case:${NAMES_SHOP_TOO}`
};

function planningCase(
  id: string,
  o: { filed: string; approved?: string; lot: string; floor: Record<string, number> }
): Claim[] {
  return [
    claim(PLANNING, kase(id), 'filed', { day: o.filed, field: 'open_date', measure }),
    ...(o.approved
      ? [
          claim(PLANNING, kase(id), 'decided', {
            day: o.approved,
            field: 'project_decision_date',
            measure,
            values: { decision: 'Approved' }
          })
        ]
      : []),
    linkClaim(PLANNING, kase(id), lot(o.lot), 'blocklot', { measure }),
    claim('datasf-planning-floor-area', kase(id), 'status', {
      field: 'floor_area',
      measure,
      figures: o.floor
    })
  ];
}
function permitRow(id: string, permitType: string, on = LOT): Claim[] {
  const source = permitType === '1' ? 'datasf-permits-newcon' : 'datasf-permits-use';
  const values = { permitType };
  return [
    claim(source, permit(id), 'filed', { day: '2018-01-01', field: 'filed_date', values }),
    linkClaim(source, permit(id), lot(on), 'block', { values })
  ];
}
const office = { 'floorAreaBefore:office': 0, 'floorAreaAfter:office': 50_000 };

const root = mkdtempSync(join(tmpdir(), 'sizes-case-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dataDir: string;
beforeAll(() => {
  dataDir = historyRepo(
    root,
    [
      ...permitRow(TOWER, '1'),
      ...permitRow(REPAIR, '3'),
      ...planningCase(OWN, {
        filed: '2016-01-01',
        approved: '2016-12-01',
        lot: LOT,
        floor: office
      }),
      linkClaim(PLANNING, kase(OWN), permit(TOWER), 'building_permits', { measure }),
      ...planningCase(ON_LOT, {
        filed: '2017-01-01',
        approved: '2017-06-01',
        lot: OLD_LOT,
        floor: office
      }),
      ...planningCase(EARLY, { filed: '2006-12-01', lot: LOT, floor: office }),
      ...planningCase(NO_FLOOR, {
        filed: '2017-01-01',
        lot: LOT,
        floor: { 'floorAreaAfter:office': 0, 'floorAreaAfter:parking': 9_000 }
      }),
      // Two cases name the shop's permit, so the grouping joins it to neither.
      ...permitRow(SHOP, '1', SHOP_LOT),
      ...planningCase(NAMES_SHOP, { filed: '2017-01-01', lot: SHOP_LOT, floor: office }),
      ...planningCase(NAMES_SHOP_TOO, { filed: '2005-01-01', lot: FAR_LOT, floor: office }),
      linkClaim(PLANNING, kase(NAMES_SHOP), permit(SHOP), 'building_permits', { measure }),
      linkClaim(PLANNING, kase(NAMES_SHOP_TOO), permit(SHOP), 'building_permits', { measure })
    ],
    { [LOT]: LOT, [OLD_LOT]: LOT, [SHOP_LOT]: SHOP_LOT, [FAR_LOT]: FAR_LOT }
  );
  for (const path of Object.values(HISTORY_RULE_PATHS))
    copyFileSync(join(repoRoot, path), join(root, path));
  groupHere(root, dataDir);
  writeHistory(root, dataDir);
});

const table = readSizesTable(repoRoot, 'case-of-work');
const withBars = { ...table, bars: { bar: 0.7, noBar: 0.2 } };
/** Stores a chance for each case named. */
function answer(chances: Record<string, number>): void {
  const items = CASE_OF_WORK.wanted(dataDir, table).flatMap((job) => {
    const noul = chances[job.thing.split('+')[1]];
    if (noul === undefined) return [];
    const answers = { same_work: { type: 'noul' as const, noul } };
    return [sizesItem('case', job, answers, table, '2026-12-29', false)];
  });
  writeSizesAnswers(dataDir, 'case', items);
}
beforeEach(() => answer({}));

describe('casePairs', () => {
  it('pairs a permit with each sized case of its project', () => {
    expect(casePairs(dataDir)).toContainEqual({
      thing: keys.tower,
      case: keys.own,
      sameProject: true,
      named: true
    });
  });

  it("pairs it with a sized case on its lot in another project, by today's lot", () => {
    expect(casePairs(dataDir)).toContainEqual({
      thing: keys.tower,
      case: keys.onLot,
      sameProject: false,
      named: false
    });
  });

  it('pairs it with a case that names it, though filed 13 years before and on another lot', () => {
    const shop = { thing: keys.shop, sameProject: false, named: true };
    expect(casePairs(dataDir).filter((p) => p.thing === keys.shop)).toEqual([
      { ...shop, case: keys.namesShopToo },
      { ...shop, case: keys.namesShop }
    ]);
  });

  it('leaves out a case filed 11 years before the permit', () => {
    expect(casePairs(dataDir).map((p) => p.case)).not.toContain(`case:${EARLY}`);
  });

  it('leaves out a case that states no floor', () => {
    expect(casePairs(dataDir).map((p) => p.case)).not.toContain(`case:${NO_FLOOR}`);
  });

  it('leaves out a permit that changes no floor', () => {
    expect(new Set(casePairs(dataDir).map((p) => p.thing))).toEqual(
      new Set([keys.tower, keys.shop])
    );
  });
});

describe('what is asked of a pair', () => {
  const jobOf = (key: string): CaseJob =>
    CASE_OF_WORK.wanted(dataDir, table).find((w) => w.thing === `${keys.tower}+${key}`)!;

  it('shows both records, their lots in common and how far apart they were filed', () => {
    const { request } = jobOf(keys.onLot);
    expect(request.state).toMatchObject({
      permit: { id: TOWER },
      planning_case: { id: ON_LOT, lots: [OLD_LOT] },
      shared_sites: [LOT],
      case_filed: 'about 1 year before the permit'
    });
    expect(Object.keys(request.questions)).toEqual(['same_work']);
  });

  it('does not show that a source ties the case to the permit', () => {
    const { planning_case: shown } = jobOf(keys.own).request.state as { planning_case: object };
    expect(JSON.stringify(shown)).not.toContain(TOWER);
  });

  it('asks whether the case is about the work, not whether it was approved', () => {
    const { same_work: asked } = table.questions;
    expect(asked.instructions).not.toMatch(/approv/i);
    expect(asked).toHaveProperty('criteria.true');
    expect(asked).toHaveProperty('criteria.false');
    expect(table.guide).toContain('Many cases record no decision');
  });
});

describe('casesOfWork', () => {
  it('does not take a case on the lot with no answer', () => {
    answer({ [keys.own]: 0.9 });
    expect(casesOfWork(dataDir, withBars).get(keys.tower)).toEqual([keys.own]);
  });

  it('keeps an in-project case with no answer', () => {
    answer({ [keys.onLot]: 0.1 });
    expect(casesOfWork(dataDir, withBars).get(keys.tower)).toEqual([keys.own]);
  });

  it('puts the later approval first', () => {
    answer({ [keys.own]: 0.9, [keys.onLot]: 0.7 });
    expect(casesOfWork(dataDir, withBars).get(keys.tower)).toEqual([keys.onLot, keys.own]);
  });

  it('puts out an in-project case under the lower bar, and keeps one between the two', () => {
    answer({ [keys.own]: 0.19 });
    expect(casesOfWork(dataDir, withBars).has(keys.tower)).toBe(false);
    answer({ [keys.own]: 0.2 });
    expect(casesOfWork(dataDir, withBars).get(keys.tower)).toEqual([keys.own]);
  });

  it('takes a case that names the permit unless its answer is under the lower bar', () => {
    expect(casesOfWork(dataDir, withBars).get(keys.shop)).toEqual([
      keys.namesShopToo,
      keys.namesShop
    ]);
    answer({ [keys.namesShop]: 0.3, [keys.namesShopToo]: 0.1 });
    expect(casesOfWork(dataDir, withBars).get(keys.shop)).toEqual([keys.namesShop]);
  });

  it('takes only in-project cases while there is no bar', () => {
    answer({ [keys.own]: 0.01, [keys.onLot]: 0.99 });
    const none = { ...table, bars: { bar: null, noBar: null } };
    expect(casesOfWork(dataDir, none).get(keys.tower)).toEqual([keys.own]);
  });
});

describe('the bars', () => {
  const cases = (chance: number, yes: number, no: number, squareFeet = 1): BarCase[] => [
    ...Array.from({ length: yes }, () => ({ chance, right: 'yes' as const, squareFeet })),
    ...Array.from({ length: no }, () => ({ chance, right: 'no' as const, squareFeet }))
  ];

  it('lets in at the lowest bar at which 95 of 100 are right', () => {
    // From 0.75 up 19 of 20 are right; 0.7 lets in one more that is wrong.
    expect(letInBar([...cases(0.8, 19, 1), ...cases(0.72, 0, 1)]).chosen).toBe(0.75);
    expect(letInBar(cases(0.9, 9, 1)).chosen).toBeNull();
    expect(letInBar([]).chosen).toBeNull();
  });

  it('counts a case by what it stands for', () => {
    expect(letInBar([...cases(0.9, 1, 0, 95), ...cases(0.9, 0, 5, 1)]).chosen).toBe(0.05);
  });

  it('is not moved off a share of exactly 95 or 5 of 100 by fractions of a weight', () => {
    expect(letInBar(cases(0.9, 38, 2, 40 / 3)).chosen).toBe(0.05);
    expect(putOutBar(cases(0.1, 2, 38, 21 / 20)).chosen).toBe(0.95);
  });

  it('rests on the pairs it decides, those a case names with those of the project', () => {
    const pairsOf = (name: string): string[] => {
      const { over } = CASE_OF_WORK.bars.find((b) => b.name === name)!;
      return CASE_OF_WORK.wanted(dataDir, table)
        .filter((w) => over!(w, 'same_work'))
        .map((w) => w.thing);
    };
    expect(pairsOf('bar')).toEqual([`${keys.tower}+${keys.onLot}`]);
    expect(pairsOf('noBar')).toHaveLength(3);
    const [joined, , onLot] = CASE_OF_WORK.draws;
    const wanted = CASE_OF_WORK.wanted(dataDir, table);
    expect(joined.ids(wanted)).toEqual(pairsOf('noBar'));
    expect(onLot.ids(wanted)).toEqual(pairsOf('bar'));
  });

  it('puts out under the highest bar at which 5 of 100 are right', () => {
    expect(putOutBar([...cases(0.1, 1, 19), ...cases(0.32, 1, 0)]).chosen).toBe(0.3);
    expect(putOutBar(cases(0.1, 1, 1)).chosen).toBeNull();
  });
});
