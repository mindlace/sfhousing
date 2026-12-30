import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, kase, linkClaim, lot, permit } from '../group/fixture';
import { answersFor } from '../group/grouping-fixture';
import { judgmentItem, writeJudgments } from '../group/judgments';
import { load } from '../group/run';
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
/** A permit no case is of or names, one whose case states no floor, and one such cases only name. */
const [ALONE, HAS_CASE, IS_NAMED] = ['201801010004', '201801010005', '201801010006'];
const [ALONE_LOT, HAS_CASE_LOT, IS_NAMED_LOT] = ['0004004', '0005005', '0006006'];
const [ON_ALONE, ON_ALONE_LATER, ON_HAS_CASE, ON_IS_NAMED] = [
  '2016-000011PRJ',
  '2016-000012PRJ',
  '2016-000013PRJ',
  '2016-000014PRJ'
];
/** A permit that a judgment joins to a case with no floor; no case names it. */
const [JOINED, JOINED_LOT] = ['201801010007', '0007007'];
const [ON_JOINED, OF_JOINED] = ['2016-000015PRJ', '2017-000024PRJ'];
const [OF_HAS_CASE, NAMES_IT, NAMES_IT_TOO] = [
  '2017-000021PRJ',
  '2017-000022PRJ',
  '2017-000023PRJ'
];
const keys = {
  tower: `permit:${TOWER}`,
  shop: `permit:${SHOP}`,
  own: `case:${OWN}`,
  onLot: `case:${ON_LOT}`,
  namesShop: `case:${NAMES_SHOP}`,
  namesShopToo: `case:${NAMES_SHOP_TOO}`,
  alone: `permit:${ALONE}`,
  hasCase: `permit:${HAS_CASE}`,
  isNamed: `permit:${IS_NAMED}`,
  onAlone: `case:${ON_ALONE}`,
  onAloneLater: `case:${ON_ALONE_LATER}`,
  onHasCase: `case:${ON_HAS_CASE}`,
  onIsNamed: `case:${ON_IS_NAMED}`,
  joined: `permit:${JOINED}`,
  ofJoined: `case:${OF_JOINED}`,
  onJoined: `case:${ON_JOINED}`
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
const noFloor = { 'floorAreaAfter:office': 0, 'floorAreaAfter:parking': 9_000 };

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
        floor: noFloor
      }),
      // Two cases name the shop's permit, so the grouping joins it to neither.
      ...permitRow(SHOP, '1', SHOP_LOT),
      ...planningCase(NAMES_SHOP, { filed: '2017-01-01', lot: SHOP_LOT, floor: office }),
      ...planningCase(NAMES_SHOP_TOO, { filed: '2005-01-01', lot: FAR_LOT, floor: office }),
      linkClaim(PLANNING, kase(NAMES_SHOP), permit(SHOP), 'building_permits', { measure }),
      linkClaim(PLANNING, kase(NAMES_SHOP_TOO), permit(SHOP), 'building_permits', { measure }),
      ...permitRow(ALONE, '1', ALONE_LOT),
      ...planningCase(ON_ALONE, {
        filed: '2016-01-01',
        approved: '2016-12-01',
        lot: ALONE_LOT,
        floor: office
      }),
      ...planningCase(ON_ALONE_LATER, {
        filed: '2016-01-01',
        approved: '2017-06-01',
        lot: ALONE_LOT,
        floor: office
      }),
      ...permitRow(HAS_CASE, '1', HAS_CASE_LOT),
      ...planningCase(ON_HAS_CASE, { filed: '2016-01-01', lot: HAS_CASE_LOT, floor: office }),
      ...planningCase(OF_HAS_CASE, { filed: '2017-01-01', lot: HAS_CASE_LOT, floor: noFloor }),
      linkClaim(PLANNING, kase(OF_HAS_CASE), permit(HAS_CASE), 'building_permits', { measure }),
      ...permitRow(IS_NAMED, '1', IS_NAMED_LOT),
      ...planningCase(ON_IS_NAMED, { filed: '2016-01-01', lot: IS_NAMED_LOT, floor: office }),
      ...[NAMES_IT, NAMES_IT_TOO].flatMap((id) => [
        ...planningCase(id, { filed: '2017-01-01', lot: FAR_LOT, floor: noFloor }),
        linkClaim(PLANNING, kase(id), permit(IS_NAMED), 'building_permits', { measure })
      ]),
      ...permitRow(JOINED, '1', JOINED_LOT),
      ...planningCase(ON_JOINED, { filed: '2016-01-01', lot: JOINED_LOT, floor: office }),
      ...planningCase(OF_JOINED, { filed: '2017-01-01', lot: JOINED_LOT, floor: noFloor })
    ],
    {
      [LOT]: LOT,
      [OLD_LOT]: LOT,
      [SHOP_LOT]: SHOP_LOT,
      [FAR_LOT]: FAR_LOT,
      [ALONE_LOT]: ALONE_LOT,
      [HAS_CASE_LOT]: HAS_CASE_LOT,
      [IS_NAMED_LOT]: IS_NAMED_LOT,
      [JOINED_LOT]: JOINED_LOT
    }
  );
  for (const path of Object.values(HISTORY_RULE_PATHS))
    copyFileSync(join(repoRoot, path), join(root, path));
  const { input, q } = load(root, dataDir);
  const pair = input.pairs.find((p) => p.a === keys.ofJoined && p.b === keys.joined)!;
  writeJudgments(dataDir, [
    judgmentItem({
      a: kase(OF_JOINED),
      b: permit(JOINED),
      rules: pair.rules,
      hash: input.hashOf(pair),
      answers: answersFor('same'),
      q,
      day: '2026-12-29',
      from: [pair.a, pair.b].map((key) => input.index.things.get(key)!.firstClaim)
    })
  ]);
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
      named: true,
      hasOwnCase: true
    });
  });

  it("pairs it with a sized case on its lot in another project, by today's lot", () => {
    expect(casePairs(dataDir)).toContainEqual({
      thing: keys.tower,
      case: keys.onLot,
      sameProject: false,
      named: false,
      hasOwnCase: true
    });
  });

  it('says whether the permit has a case of its own, in its project or naming it, sized or not', () => {
    const pairs = casePairs(dataDir);
    // The grouping joins a permit that two cases name to neither.
    expect(pairs.filter((p) => p.thing === keys.isNamed)).toEqual([
      {
        thing: keys.isNamed,
        case: keys.onIsNamed,
        sameProject: false,
        named: false,
        hasOwnCase: true
      }
    ]);
    const marks = pairs.filter((p) => !p.named).map((p) => [p.thing, p.case, p.hasOwnCase]);
    expect(marks).toEqual([
      [keys.tower, keys.onLot, true],
      [keys.alone, keys.onAlone, false],
      [keys.alone, keys.onAloneLater, false],
      [keys.hasCase, keys.onHasCase, true],
      [keys.isNamed, keys.onIsNamed, true],
      [keys.joined, keys.onJoined, true]
    ]);
  });

  it('pairs it with a case that names it, though filed 13 years before and on another lot', () => {
    const shop = { thing: keys.shop, sameProject: false, named: true, hasOwnCase: true };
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
      new Set([keys.tower, keys.shop, keys.alone, keys.hasCase, keys.isNamed, keys.joined])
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
  it('takes a case on the lot at the bar, and none under it or with no answer', () => {
    answer({ [keys.onAlone]: 0.7 });
    expect(casesOfWork(dataDir, withBars).get(keys.alone)).toEqual([keys.onAlone]);
    answer({ [keys.onAlone]: 0.69 });
    expect(casesOfWork(dataDir, withBars).has(keys.alone)).toBe(false);
  });

  it('takes no other case for its lot when the permit has a sized case of its own', () => {
    answer({ [keys.own]: 0.9, [keys.onLot]: 0.99 });
    expect(casesOfWork(dataDir, withBars).get(keys.tower)).toEqual([keys.own]);
    answer({ [keys.own]: 0.1, [keys.onLot]: 0.99 });
    expect(casesOfWork(dataDir, withBars).has(keys.tower)).toBe(false);
  });

  it("nor when the permit's own case states no floor", () => {
    answer({ [keys.onHasCase]: 0.99 });
    expect(casesOfWork(dataDir, withBars).has(keys.hasCase)).toBe(false);
  });

  it('nor when a case with no floor is of its project and does not name it', () => {
    answer({ [keys.onJoined]: 0.99 });
    expect(casesOfWork(dataDir, withBars).has(keys.joined)).toBe(false);
  });

  it("nor when only a case's statement names the permit", () => {
    answer({ [keys.onIsNamed]: 0.99 });
    expect(casesOfWork(dataDir, withBars).has(keys.isNamed)).toBe(false);
  });

  it('keeps an in-project case with no answer', () => {
    answer({ [keys.onLot]: 0.1 });
    expect(casesOfWork(dataDir, withBars).get(keys.tower)).toEqual([keys.own]);
  });

  it('puts the later approval first', () => {
    answer({ [keys.onAlone]: 0.9, [keys.onAloneLater]: 0.7 });
    expect(casesOfWork(dataDir, withBars).get(keys.alone)).toEqual([
      keys.onAloneLater,
      keys.onAlone
    ]);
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
    answer({ [keys.own]: 0.01, [keys.onAlone]: 0.99 });
    const none = { ...table, bars: { bar: null, noBar: null } };
    expect(casesOfWork(dataDir, none).get(keys.tower)).toEqual([keys.own]);
    expect(casesOfWork(dataDir, none).has(keys.alone)).toBe(false);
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
    // Of a case on the lot alone, only where the permit has none of its own.
    const decided = [keys.onAlone, keys.onAloneLater].map((key) => `${keys.alone}+${key}`);
    expect(pairsOf('bar')).toEqual(decided);
    expect(pairsOf('noBar')).toHaveLength(3);
    const [joined, , onLot] = CASE_OF_WORK.draws;
    const wanted = CASE_OF_WORK.wanted(dataDir, table);
    expect(joined.ids(wanted)).toEqual(pairsOf('noBar'));
    // The lists were drawn before that was a rule, and hold the pairs no bar decides too.
    expect(onLot.ids(wanted)).toEqual([
      `${keys.tower}+${keys.onLot}`,
      ...decided,
      `${keys.hasCase}+${keys.onHasCase}`,
      `${keys.isNamed}+${keys.onIsNamed}`,
      `${keys.joined}+${keys.onJoined}`
    ]);
  });

  it('puts out under the highest bar at which 5 of 100 are right', () => {
    expect(putOutBar([...cases(0.1, 1, 19), ...cases(0.32, 1, 0)]).chosen).toBe(0.3);
    expect(putOutBar(cases(0.1, 1, 1)).chosen).toBeNull();
  });
});
