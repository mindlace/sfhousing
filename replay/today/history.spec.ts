import { beforeAll, describe, expect, it } from 'vitest';
import {
  END_EXIT,
  END_ALIVE,
  NO_DAY,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type World
} from '../../src/lib/sim/world/types';
import { STAGE_ORDER, type Stage } from '../../src/lib/timelapse/types';
import type { EngineState, ReplayedHistory, Thing, UnderWay } from '../lib/form';
import { cityOf } from './city';
import { dayOf } from './days';
import { historyOfRun } from './history';
import { lotOf, miniCity, startOf, thingOf, underWayOf } from './mini';
import { projectsOf } from './projects';

/** One project of a world as a run leaves it. */
interface Made {
  /** The place of the project under way it is, or the lot the engine began it on. */
  from: number | string;
  days: Partial<Record<Stage, string>>;
  exit?: string;
  homes: number;
  /** The size the engine changed it to. */
  changed?: { homes: number; stories: number };
  affordable?: boolean;
  existing?: number;
}

function worldOf(made: Made[], rowOf: (lot: string) => number): World {
  const day = (iso: string | undefined) => (iso === undefined ? NO_DAY : dayOf(iso));
  const changed = made.flatMap((m) => m.changed ?? []);
  const projects = {
    n: made.length,
    entered: made.flatMap((m) => STAGE_ORDER.map((stage) => day(m.days[stage]))),
    endKind: made.map((m) => (m.exit ? END_EXIT : END_ALIVE)),
    endDay: made.map((m) => day(m.exit)),
    units: made.map((m) => m.homes),
    stories: made.map(() => 3),
    revLast: made.map((m) => (m.changed ? changed.indexOf(m.changed) : -1)),
    revUnits: changed.map((c) => c.homes),
    revStories: changed.map((c) => c.stories),
    kind: made.map((m) => (m.affordable ? 1 : 0)),
    existing: made.map((m) => m.existing ?? 0),
    origin: made.map((m) => (typeof m.from === 'number' ? ORIGIN_PIPELINE : ORIGIN_SIM)),
    src: made.map((m) => (typeof m.from === 'number' ? m.from : rowOf(m.from))),
    sub: made.map(() => 0)
  };
  return { projects } as unknown as World;
}

const LOT = '3512014';

describe('a run of the engine read back', () => {
  let today: Awaited<ReturnType<typeof miniCity>>['today'];
  beforeAll(async () => {
    ({ today } = await miniCity());
  });

  function read(made: Made[], underWay: UnderWay[] = []): ReplayedHistory {
    const start: EngineState = startOf([lotOf(LOT), lotOf('3512015')], underWay);
    const city = cityOf(start, today.parcels, []);
    const { projects, loaded } = projectsOf(start, city);
    return historyOfRun({
      world: worldOf(made, (lot) => city.parcels.index.get(lot)!),
      parcels: city.parcels,
      before: city.before,
      rowsOn: city.rowsOn,
      projects,
      loaded,
      asOf: dayOf('2004-12-31'),
      from: '2005-01-01',
      until: '2025-12-31'
    });
  }
  const named = (h: ReplayedHistory, id: string): Thing =>
    h.projects.flatMap((p) => p.things).find((t) => t.id === id)!;
  const eventsOf = (thing: Thing) => thing.events.map((e) => [e.name, e.when]);
  const figuresOf = (thing: Thing) => thing.figures.map((f) => [f.name, f.value, f.when]);

  it('ends a building that filed for a permit, and the Planning case of one that did not', () => {
    const case1 = { filed: '2006-01-01', entitled: '2007-01-01' };
    const history = read([
      { from: LOT, homes: 5, days: { ...case1, permitFiled: '2007-02-01' }, exit: '2009-03-01' },
      { from: '3512015', homes: 6, days: case1, exit: '2008-05-01' }
    ]);
    expect(eventsOf(named(history, `today:${LOT}:0/planning-case`))).toEqual([
      ['filed', '2006-01-01'],
      ['entitled', '2007-01-01']
    ]);
    expect(eventsOf(named(history, `today:${LOT}:0/building`))).toEqual([
      ['permit-filed', '2007-02-01'],
      ['ended', '2009-03-01']
    ]);
    expect(eventsOf(named(history, 'today:3512015:0/planning-case')).at(-1)).toEqual([
      'ended',
      '2008-05-01'
    ]);
    expect(named(history, 'today:3512015:0/building')).toBeUndefined();
  });

  it('leaves out what happened after the last day', () => {
    const days = {
      permitFiled: '2024-02-01',
      permitIssued: '2025-12-31',
      construction: '2026-01-01'
    };
    const history = read([{ from: LOT, homes: 5, days, exit: '2026-02-01', existing: 2 }]);
    expect(eventsOf(named(history, `today:${LOT}:0/building`))).toEqual([
      ['permit-filed', '2024-02-01'],
      ['issued', '2025-12-31']
    ]);
    expect(history.projects[0].things).toHaveLength(1);
  });

  it('gives an affordable building all its homes as affordable, at the size the engine changed it to', () => {
    const days = {
      permitFiled: '2006-01-01',
      permitIssued: '2006-06-01',
      construction: '2007-01-01'
    };
    const changed = { homes: 80, stories: 7 };
    const history = read([{ from: LOT, homes: 60, days, affordable: true, changed }]);
    expect(figuresOf(named(history, `today:${LOT}:0/building`))).toEqual([
      ['homes', 80, '2007-01-01'],
      ['stories', 7, '2007-01-01'],
      ['affordable-homes', 80, '2007-01-01']
    ]);
  });

  it('finishes the demolition the start had, and adds none beside it', () => {
    const building = thingOf('building', 'permit:a', [LOT], { 'permit-filed': '2004-02-01' });
    const razed = thingOf('demolition', 'permit:b', [LOT], { 'permit-filed': '2004-02-01' });
    const days = {
      permitFiled: '2004-02-01',
      permitIssued: '2005-02-01',
      construction: '2005-03-01'
    };
    const history = read(
      [{ from: 0, homes: 12, days, existing: 2 }],
      [underWayOf('project:a', [building, razed], { 'permit:a': 12 })]
    );
    expect(history.projects.map((p) => [p.id, p.things.map((t) => t.id)])).toEqual([
      ['project:a', ['permit:a', 'permit:b']]
    ]);
    expect(eventsOf(named(history, 'permit:b'))).toEqual([
      ['permit-filed', '2004-02-01'],
      ['completed', '2005-03-01']
    ]);
    expect(figuresOf(named(history, 'permit:b'))).toEqual([['homes-removed', 2, '2005-03-01']]);
  });

  it('leaves a demolition the start had finished as it was', () => {
    const building = thingOf('building', 'permit:a', [LOT], { 'permit-filed': '2004-02-01' });
    const razed = thingOf('demolition', 'permit:b', [LOT], { completed: '2004-06-01' });
    const days = {
      permitFiled: '2004-02-01',
      permitIssued: '2005-02-01',
      construction: '2005-03-01'
    };
    const history = read(
      [{ from: 0, homes: 12, days, existing: 2 }],
      [underWayOf('project:a', [building, razed], { 'permit:a': 12 })]
    );
    expect(history.projects[0].things).toHaveLength(2);
    expect(named(history, 'permit:b')).toEqual(razed);
  });
});
