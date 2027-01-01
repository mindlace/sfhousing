import { describe, expect, it } from 'vitest';
import type { ProjectFlag } from './form';
import { projectSizes } from './projects';
import { allSources } from './step-fixture';
import { building, spreads, type MadeThing } from './sources-fixture';
import { sizesFrom } from './step';

const LOT = '0001001';
interface Plan {
  id: string;
  office?: number;
  before?: number;
  lots?: string;
  filed?: string;
  approved?: string;
}
const plan = (o: Plan): [MadeThing, string] => [
  {
    key: `case:${o.id}`,
    values: { kind: 'planning-case', lots: o.lots ?? LOT },
    days: {
      'application-filed': o.filed ?? '2016-01-01',
      ...(o.approved ? { 'entitlement-approved': o.approved } : {})
    },
    figures: {
      'floorAreaAfter:office': o.office ?? 50_000,
      ...(o.before ? { 'floorAreaBefore:office': o.before } : {})
    }
  },
  `project ${o.id}`
];
const TAKEN = 'permit:201601010005';
const demolition = (project: string, uses = 'office'): [MadeThing, string] => [
  {
    key: TAKEN,
    values: { kind: 'demolition', state: 'open', lots: LOT, usesBefore: uses },
    days: { 'permit-filed': '2016-06-01' }
  },
  project
];
const BESIDE = 'permit:201301010002';
/** A building there of another project, by default finished in 2019. */
const beside = (o: Parameters<typeof building>[0] = {}) =>
  building({
    ...{ id: BESIDE.slice(7), uses: 'office', completed: '2019-01-01', project: 'another' },
    ...o
  });

type Made = Parameters<typeof allSources>;
function plansOf(members: Made[0], o: Made[1] = {}) {
  const from = allSources(members, { cases: {}, rolls: [], shapes: [], ...o });
  for (const p of from.things.history.projects) p.values.state = 'open';
  const { things } = sizesFrom(from, spreads);
  const { kept, leftOut } = projectSizes(from.things, spreads, things);
  const told = (rows: typeof kept): [string, ProjectFlag[]][] => rows.map((p) => [p.case, p.flags]);
  return { kept, told: told(kept), leftOut: told(leftOut) };
}

describe('a plan on the lot of a building', () => {
  const words = (squareFeet: number) =>
    beside({ state: 'open', completed: null, words: [['after', 'office', squareFeet]] });

  it('is left out where the building has the same floor within 2%', () => {
    expect(plansOf([plan({ id: '2016.0001' }), words(50_900)])).toMatchObject({
      ...{ told: [], leftOut: [['2016.0001', ['built-on-lot']]] }
    });
  });

  it("is left out where the building's own case has the same floor, whatever its total", () => {
    const old = plan({ id: '2010.0009', lots: '', filed: '2010-01-01' });
    const made = plansOf([plan({ id: '2016.0001' }), old, beside()], {
      cases: { [BESIDE]: ['case:2010.0009'] }
    });
    expect(made.leftOut).toEqual([['2016.0001', ['built-on-lot']]]);
  });

  it('is in doubt, with a low of 0 on each size, where the floor is another', () => {
    const { kept, told } = plansOf([plan({ id: '2016.0001', before: 9_000 }), words(30_000)]);
    expect(told).toEqual([['2016.0001', ['built-on-lot']]]);
    expect(kept[0].after.office).toMatchObject({ squareFeet: 50_000, low: 0 });
    expect(kept[0].before.office).toMatchObject({ squareFeet: 9_000, low: 0 });
  });

  it('stands as it is beside one finished before it was filed, one given up, or on another lot', () => {
    for (const other of [
      beside({ completed: '2015-12-31' }),
      beside({ state: 'ended', completed: null }),
      beside({ lots: '0002002' })
    ]) {
      const { kept, told } = plansOf([plan({ id: '2016.0001' }), other]);
      expect(told).toEqual([['2016.0001', []]]);
      expect(kept[0].after.office!.low).toBeGreaterThan(0);
    }
  });

  it('is in doubt beside a building that has no size', () => {
    expect(plansOf([plan({ id: '2016.0001' }), beside({ stories: null })]).told).toEqual([
      ['2016.0001', ['built-on-lot']]
    ]);
  });
});

describe('two plans on one lot', () => {
  it('are one floor where they are within 2%: the later one stands', () => {
    const first = plan({ id: '2016.0001' });
    const made = plansOf([first, plan({ id: '2017.0002', office: 50_500, filed: '2017-01-01' })]);
    expect(made).toMatchObject({
      told: [['2017.0002', []]],
      leftOut: [['2016.0001', ['later-plan-on-lot']]]
    });
  });

  it('put the earlier one in doubt where they are not', () => {
    const later = plan({ id: '2017.0002', office: 80_000, filed: '2017-01-01' });
    const { kept, told } = plansOf([plan({ id: '2016.0001' }), later]);
    expect(told).toEqual([
      ['2016.0001', ['later-plan-on-lot']],
      ['2017.0002', []]
    ]);
    expect(kept.map((p) => p.after.office!.low === 0)).toEqual([true, false]);
  });

  it('go by the approval, or the filing of one with none, then by the number', () => {
    const laterOf = (a: Partial<Plan>, b: Partial<Plan>): string => {
      const two = [
        plan({ id: '2016.0001', ...a }),
        plan({ id: '2016.0002', office: 80_000, ...b })
      ];
      return plansOf(two).told.find(([, flags]) => flags.length === 0)![0];
    };
    const approved = '2018-01-01';
    expect(laterOf({ approved }, { filed: '2017-01-01' })).toBe('2016.0001');
    expect(laterOf({ approved }, { filed: '2026-01-01' })).toBe('2016.0002');
    expect(laterOf({ approved: '2019-01-01' }, { approved })).toBe('2016.0001');
    expect(laterOf({ approved, filed: '2017-01-01' }, { approved })).toBe('2016.0001');
    expect(laterOf({ filed: '2017-01-01' }, {})).toBe('2016.0001');
    expect(laterOf({}, {})).toBe('2016.0002');
  });

  it('leave a plan in no doubt for one of under a quarter of its floor', () => {
    const toldBeside = (office: number) => {
      const small = plan({ id: '2017.0002', office, filed: '2017-01-01' });
      const { kept, told } = plansOf([plan({ id: '2016.0001' }), small]);
      return [told[0], kept[0].after.office!.low > 0];
    };
    expect(toldBeside(12_400)).toEqual([['2016.0001', []], true]);
    expect(toldBeside(12_600)).toEqual([['2016.0001', ['later-plan-on-lot']], false]);
  });

  it('are not one floor for having none', () => {
    const none = (id: string) => plan({ id, office: 0, before: 9_000 });
    expect(plansOf([none('2016.0001'), none('2016.0002')])).toMatchObject({
      ...{
        leftOut: [],
        told: [
          ['2016.0001', ['later-plan-on-lot']],
          ['2016.0002', []]
        ]
      }
    });
  });
});

describe('the old floor of a plan', () => {
  const before = (o: Made[1], uses?: string) => {
    const taken = demolition('project 2016.0001', uses);
    const own = [plan({ id: '2016.0001', before: 9_000 }), taken];
    return plansOf(own, o).kept[0].before;
  };

  it('is left to the demolition that has a size', () => {
    const rolls = [{ ...{ lot: LOT, first: 2007, last: 2015, floor: 9_000, built: 1950 } }];
    const more = { builtFirst: 1950, stories: 0, homes: 0, parcels: 1, useCodes: {} };
    expect(before({ rolls: rolls.map((r) => ({ ...r, ...more })) })).toEqual({});
  });

  it('is kept where no demolition of the project has one', () => {
    expect(before({}).office).toMatchObject({ squareFeet: 9_000, source: 'planning' });
  });

  it('is kept beside a garage, whose size is of none of it', () => {
    const formUses = { [TAKEN]: { before: ['prkng garage/public'] } };
    expect(before({ formUses }, '').office).toMatchObject({ squareFeet: 9_000 });
  });
});
