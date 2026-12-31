import { describe, expect, it } from 'vitest';
import type { Amount } from './form';
import type { Sizes } from './read';
import { ADDITION, allSources, BARE, BUILDING, CASE, DEMOLITION, madeCity } from './step-fixture';
import { building, OFFICES, planning, spreads } from './sources-fixture';
import type { ProjectSize } from './form';
import { sizesFrom } from './step';
import { namedIn, traceAgainst } from './trace';

const city = madeCity();
const faultsOf = (sizes: Sizes, from = city, hand: string[] = []): string[] =>
  traceAgainst(sizes, from.things.history, namedIn(from.things, hand));
/** The faults of the made sizes once they are changed. */
const after = (change: (sizes: Sizes) => void): string[] => {
  const sizes = sizesFrom(madeCity(), spreads);
  change(sizes);
  return faultsOf(sizes);
};
const total = (sizes: Sizes, thing = BUILDING): Amount => sizes.things.get(thing)!.total!;

describe('traceSizes', () => {
  it('finds nothing wrong with the sizes as they are made', () => {
    expect(after(() => {})).toEqual([]);
  });

  it('fails a size whose source id is in no input', () => {
    expect(after((s) => (total(s).from = ['figure#made up']))).toEqual([
      `${BUILDING}: is from figure#made up, which no input holds`
    ]);
    expect(after((s) => (s.jobs[0].added.office!.from = ['lot:9999999']))).toEqual([
      `permit:${ADDITION}: is from lot:9999999, which no input holds`
    ]);
  });

  it('takes the id of a hand size that is there, and of no other', () => {
    const sizes = sizesFrom(madeCity(), spreads);
    total(sizes).from = [`hand:${BUILDING}`];
    expect(faultsOf(sizes, city, [`hand:${BUILDING}`])).toEqual([]);
    expect(faultsOf(sizes)).toHaveLength(1);
  });

  it('takes the form of a building or a demolition for a source, and of nothing else', () => {
    const of = (id: string): string[] => after((s) => (total(s).from = [`form:${id}`]));
    for (const id of [BUILDING, DEMOLITION]) expect(of(id), id).toEqual([]);
    for (const id of [CASE, `permit:${ADDITION}`, 'permit:none'])
      expect(of(id), id).toEqual([`${BUILDING}: is from form:${id}, which no input holds`]);
  });

  it('fails uses that do not add up', () => {
    const faults = after((s) => (s.things.get(BUILDING)!.byUse.office!.squareFeet = 8_999.5));
    expect(faults).toEqual([]);
    expect(after((s) => (s.things.get(BUILDING)!.byUse.office!.squareFeet = 8_000))).toEqual([
      `${BUILDING}: the uses add up to 9000, the total is 10000`
    ]);
  });

  it('fails a thing left out, and one that is no building', () => {
    expect(after((s) => s.things.delete(BARE))).toEqual([`${BARE}: left out`]);
    expect(after((s) => s.things.set(CASE, { ...s.things.get(BARE)!, thing: CASE }))).toEqual([
      `${CASE}: no building or demolition of the history`
    ]);
  });

  it('fails a permit that repeats one with no size of its own', () => {
    const faults = after((s) => {
      const { thing, side } = s.things.get(BARE)!;
      const repeat = { thing, side, total: null, byUse: {}, parking: null, flags: [] };
      s.things.set(BARE, { ...repeat, sameAs: 'permit:none' });
    });
    expect(faults).toEqual([`${BARE}: repeats permit:none, which has no size of its own`]);
  });

  it('fails a job counted twice, and one left out', () => {
    const twice = after((s) => s.jobs.push(s.jobs[0]));
    expect(twice).toHaveLength(2);
    expect(twice[0]).toContain('in two jobs');
    expect(after((s) => (s.jobs = []))).toEqual([
      `permit:${ADDITION}: its job is left out`,
      'permit:201001010002: its job is left out'
    ]);
  });

  it('fails a case that gives out more than its figure, but not over a plan given up', () => {
    const two = (state: string) =>
      allSources(
        [building(), planning(OFFICES), building({ id: '201301010002', lots: '0001002', state })],
        { cases: { [BUILDING]: [CASE] }, rolls: [], shapes: [] }
      );
    const sizesOf = (state: string): Sizes => {
      const sizes = sizesFrom(two(state), spreads);
      const [own, other] = [sizes.things.get(BUILDING)!, 'permit:201301010002'];
      sizes.things.set(other, { ...own, thing: other });
      return sizes;
    };
    expect(sizesOf('open').things.get(BUILDING)?.total?.squareFeet).toBe(10_000);
    expect(faultsOf(sizesOf('open'), two('open'))).toEqual([
      `${CASE}: 20000 given out of its 10000 square feet after the work`
    ]);
    expect(faultsOf(sizesOf('ended'), two('ended'))).toEqual([]);
  });

  it("fails a lot's floor that two standing buildings have whole", () => {
    const from = allSources([building(), building({ id: '201301010002', project: 'two' })], {
      cases: {}
    });
    const sizes = sizesFrom(from, spreads);
    const own = { ...sizes.things.get(BUILDING)! };
    const amount = { squareFeet: 11_000, low: 9_000, high: 13_000 };
    own.total = { ...amount, mark: 'stated', source: 'roll', from: ['lot:0001001'] };
    own.byUse = { office: { ...own.total, source: 'one-use', basis: 'roll' } };
    delete own.none;
    own.flags = [];
    const other = 'permit:201301010002';
    sizes.things.set(BUILDING, own);
    sizes.things.set(other, { ...own, thing: other });
    expect(faultsOf(sizes, from)).toEqual([
      `lot:0001001: its floor is given to ${BUILDING} and ${other}`
    ]);
    const part = { ...own.total!, source: 'shape-share' as const };
    sizes.things.set(other, { ...own, thing: other, total: part });
    expect(faultsOf(sizes, from)).toEqual([]);
  });

  it('fails a plan on the lot of a building, or of a later plan, that does not say so', () => {
    const plan = (id: string, office: number) => {
      const made = planning({ 'floorAreaAfter:office': office }, { id, project: id });
      made[0].values.lots = '0001001';
      made[0].days = { 'application-filed': `${id.slice(0, 4)}-01-01` };
      return made;
    };
    const two = [plan('2012.0002', 50_000), plan('2014.0003', 80_000)];
    const from = allSources([...two, building()], { cases: {} });
    for (const p of from.things.history.projects) p.values.state = 'open';
    const sizes = sizesFrom(from, spreads);
    expect([...sizes.projects.values()].map((p) => p.flags)).toEqual([
      ['built-on-lot', 'later-plan-on-lot'],
      ['built-on-lot']
    ]);
    expect(faultsOf(sizes, from)).toEqual([]);
    const without = (id: string, flags: ProjectSize['flags']): string[] => {
      const projects = new Map(sizes.projects);
      projects.set(id, { ...projects.get(id)!, flags });
      return faultsOf({ ...sizes, projects }, from);
    };
    expect(without('2014.0003', [])).toEqual([
      `2014.0003: ${BUILDING} is on its lot too, and it has no flag of it`
    ]);
    expect(without('2012.0002', ['built-on-lot'])).toEqual([
      '2012.0002: the later 2014.0003 is on its lot too, and it has no flag of it'
    ]);
  });
});
