import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Claim } from '../lib/claim';
import { claim, kase, linkClaim, lot, permit } from '../group/fixture';
import type { BarCase } from '../history/bars';
import { useRow } from '../history/space-fixture';
import { repoRoot } from '../test/fixture';
import { floorRepo } from './floor-fixture';
import { sizesItem, writeSizesAnswers } from './question';
import { readSizesTable } from './rules';
import { floorPairs, sameFloor, SAME_FLOOR, type FloorJob } from './same-floor';

const [LOT, OTHER, FAR] = ['0001001', '0002001', '0003001'];
const [TOWER, SECOND, FITOUT, LATE, REPAIR, ENDED] = [
  '201601010001',
  '201701010002',
  '201801010003',
  '202301020004',
  '201801010005',
  '201801010006'
];
/** One job, filed twelve years apart on a lot of its own. */
const [FIRST, AGAIN] = ['200501010007', '201701010008'];
const ALONE = '201801010009';
const CASE = '2015-000001PRJ';
const key = (id: string): string => `permit:${id}`;
const named = (a: string, b: string): string => `${key(a)}+${key(b)}`;

const newBuilding = (
  id: string,
  days: { filed: string; issued: string; completed?: string }
): Claim[] => {
  const values = { permitType: '1', description: 'NEW BUILDING' };
  const source = 'datasf-permits-newcon';
  return [
    claim(source, permit(id), 'filed', { day: days.filed, field: 'filed_date', values }),
    claim(source, permit(id), 'issued', { day: days.issued, field: 'issued_date', values }),
    ...(days.completed
      ? [claim(source, permit(id), 'completed', { day: days.completed, field: 'completed_date' })]
      : []),
    linkClaim(source, permit(id), lot(LOT), 'block', { values })
  ];
};
const work = (id: string, o: Parameters<typeof useRow>[1]): Claim[] =>
  useRow(id, { lot: LOT, status: 'issued', ...o });

const claims: Claim[] = [
  ...newBuilding(TOWER, { filed: '2016-01-01', issued: '2016-06-01', completed: '2019-06-01' }),
  ...newBuilding(SECOND, { filed: '2017-01-01', issued: '2017-06-01' }),
  ...work(FITOUT, { filed: '2018-01-01', description: 'ADD 400 SF AND A ROOF DECK' }),
  ...work(LATE, { filed: '2023-01-02', description: 'ADD A STORY' }),
  ...work(REPAIR, { filed: '2018-01-01', description: 'REPLACE WINDOWS' }),
  ...work(ENDED, { filed: '2018-01-01', status: 'cancelled', description: 'ADD A STORY' }),
  ...work(FIRST, { filed: '2005-01-01', lot: OTHER, description: 'ADD A STORY' }),
  ...work(AGAIN, { filed: '2017-01-01', lot: OTHER, description: 'ADD A STORY' }),
  ...work(ALONE, { filed: '2018-01-01', lot: FAR, description: 'ADD A STORY' }),
  claim('datasf-planning-projects', kase(CASE), 'filed', {
    day: '2015-01-01',
    field: 'open_date',
    measure: 'planning-cases'
  }),
  ...[TOWER, FITOUT].map((id) =>
    linkClaim('datasf-planning-projects', kase(CASE), permit(id), 'building_permits', {
      measure: 'planning-cases'
    })
  )
];
const adds = { adds_floor_area: 0.95 };

const root = mkdtempSync(join(tmpdir(), 'sizes-floor-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dataDir: string;
beforeAll(() => {
  dataDir = floorRepo(root, claims, {
    space: {
      ...Object.fromEntries(
        [FITOUT, LATE, ENDED, FIRST, AGAIN, ALONE].map((id) => [key(id), adds])
      ),
      [key(REPAIR)]: { adds_floor_area: 0.02 }
    },
    words: { [key(FITOUT)]: { '400 SF': { side: 'added', use: 'housing' } } },
    judged: { [`${key(FIRST)} ${key(AGAIN)}`]: 'same' }
  });
});

const table = readSizesTable(repoRoot, 'same-floor');
const withBars = { ...table, bars: { bar: 0.6, unsureFrom: 0.3 } };
const noBars = { ...table, bars: { bar: null, unsureFrom: null } };
const wanted = (): FloorJob[] => SAME_FLOOR.wanted(dataDir, table);
function answer(chances: Record<string, number>): void {
  const items = wanted().flatMap((job) => {
    const noul = chances[job.thing];
    if (noul === undefined) return [];
    const answers = { same_floor: { type: 'noul' as const, noul } };
    return [sizesItem('floor', job, answers, table, '2026-12-29', false)];
  });
  writeSizesAnswers(dataDir, 'floor', items);
}
beforeEach(() => answer({}));

describe('floorPairs', () => {
  it('pairs two permits of one job whatever their days', () => {
    expect(floorPairs(dataDir)).toContainEqual({ a: key(FIRST), b: key(AGAIN), kind: 'works' });
  });

  it('pairs an alteration with a building on its lot filed two years before', () => {
    expect(floorPairs(dataDir)).toContainEqual({
      a: key(TOWER),
      b: key(FITOUT),
      kind: 'building-and-work'
    });
  });

  it('pairs two buildings on one lot', () => {
    expect(floorPairs(dataDir)).toContainEqual({
      a: key(TOWER),
      b: key(SECOND),
      kind: 'buildings'
    });
  });

  it('leaves out pairs filed over five years apart, ended permits and work that moves no floor', () => {
    expect(floorPairs(dataDir).map((p) => `${p.a}+${p.b}`)).toEqual([
      named(FIRST, AGAIN),
      named(TOWER, SECOND),
      named(TOWER, FITOUT),
      named(SECOND, FITOUT)
    ]);
  });
});

describe('what is asked of a pair', () => {
  const jobOf = (thing: string): FloorJob => wanted().find((w) => w.thing === thing)!;

  it('shows both records and forms, the earlier first, and how the two lie in time', () => {
    const { request } = jobOf(named(TOWER, FITOUT));
    expect(request.state).toMatchObject({
      earlier: { id: TOWER },
      later: { id: FITOUT, form: [{ use: ['office', 'office'] }] },
      shared_sites: [LOT],
      later_filed:
        'about 2 years after the earlier permit was filed, once it was issued and before it was completed'
    });
    expect(request.questions.same_floor).toHaveProperty('criteria.false');
    expect(jobOf(named(SECOND, FITOUT)).request.state).toMatchObject({
      later_filed:
        'about 1 year after the earlier permit was filed, once it was issued; its completion is not on record'
    });
  });

  it('shows neither the case that names both nor that the two are judged one job', () => {
    for (const thing of [named(TOWER, FITOUT), named(FIRST, AGAIN)]) {
      const { guide: _, ...shown } = jobOf(thing).request.state as { guide: string };
      expect(Object.keys(shown)).toEqual(['earlier', 'later', 'shared_sites', 'later_filed']);
      expect(JSON.stringify(shown)).not.toContain(CASE);
    }
  });

  it('weighs a pair by the smaller of the two, or by the middle of its kind', () => {
    // The one work with a size stands for the works that state none.
    expect(jobOf(named(SECOND, FITOUT)).squareFeet).toBe(400);
    expect(jobOf(named(FIRST, AGAIN)).squareFeet).toBe(400);
  });
});

describe('sameFloor', () => {
  it('is yes from the bar, unsure from the lower one, and no under it, in either order', () => {
    const same = (chance: number): string => {
      answer({ [named(TOWER, FITOUT)]: chance });
      const of = sameFloor(dataDir, withBars);
      expect(of(key(FITOUT), key(TOWER))).toBe(of(key(TOWER), key(FITOUT)));
      return of(key(TOWER), key(FITOUT));
    };
    expect([0.6, 0.59, 0.3, 0.29].map(same)).toEqual(['yes', 'unsure', 'unsure', 'no']);
  });

  it('is unsure with no answer or no bar, and no for a pair that is never asked', () => {
    expect(sameFloor(dataDir, withBars)(key(FIRST), key(AGAIN))).toBe('unsure');
    answer({ [named(FIRST, AGAIN)]: 0.99 });
    expect(sameFloor(dataDir, noBars)(key(FIRST), key(AGAIN))).toBe('unsure');
    expect(sameFloor(dataDir, withBars)(key(FITOUT), key(ALONE))).toBe('no');
  });

  it('takes thing keys, not the bare numbers of permits', () => {
    expect(() => sameFloor(dataDir, withBars)(FIRST, AGAIN)).toThrow(/thing key/);
  });
});

describe('the bars', () => {
  it('sets the bar where floor lost and floor counted twice are nearest, and unsure under it', () => {
    const of = (chance: number, right: 'yes' | 'no', squareFeet: number): BarCase => ({
      chance,
      right,
      squareFeet
    });
    const cases = [of(0.9, 'yes', 900), of(0.5, 'yes', 60), of(0.2, 'yes', 40), of(0.7, 'no', 100)];
    const [bar, unsureFrom] = ['bar', 'unsureFrom'].map(
      (name) => SAME_FLOOR.bars.find((b) => b.name === name)!.choose(cases).chosen
    );
    expect(bar).toBe(0.7);
    expect(unsureFrom).toBe(0.5);
  });
});
