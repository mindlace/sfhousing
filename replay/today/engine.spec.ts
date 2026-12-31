import { beforeAll, describe, expect, it } from 'vitest';
import type { Dataset } from '../../src/lib/sim/world/runner/dataset';
import { eventOf, figureOf, type EngineState, type ReplayedHistory, type Thing } from '../lib/form';
import { NO_LAWS, type ListedEngine } from '../engines';
import { givenOf, pricedInput, readMarket, sourceOf, todayEngine } from './engine';
import { FIXTURE, lotOf, miniCity, startOf, steadyMarket, thingOf, underWayOf } from './mini';

const MONTHS = 252;
const LOT = '3512014';

describe("today's engine started in 2005", () => {
  let ds: Dataset;
  let records: Awaited<ReturnType<typeof miniCity>>['records'];
  let engine: ListedEngine;
  let start: EngineState;
  let histories: ReplayedHistory[];

  beforeAll(async () => {
    ({ ds, records } = await miniCity());
    engine = await todayEngine(FIXTURE);
    const building = thingOf(
      'building',
      'permit:a',
      [LOT],
      { 'permit-filed': '2003-02-01', issued: '2004-12-20' },
      { homes: 12, stories: 4 }
    );
    const planning = thingOf(
      'planning-case',
      'case:a',
      [LOT],
      { filed: '2001-03-01', entitled: '2002-05-01' },
      { homes: 12 }
    );
    const lone = thingOf(
      'planning-case',
      'case:b',
      ['3512015'],
      { filed: '2004-01-01' },
      { homes: 9 }
    );
    const lots = ds.loaded.fzp.parcels.id.map((id) => lotOf(id));
    start = startOf(lots, [
      underWayOf('project:a', [planning, building], { 'permit:a': 12 }),
      underWayOf('case:b', [lone])
    ]);
    histories = Array.from({ length: 20 }, (_, i) => i + 1).map((seed) =>
      engine.run(start, steadyMarket, MONTHS, seed, NO_LAWS)
    );
  });

  const thingsOf = (h: ReplayedHistory) => h.projects.flatMap((p) => p.things);
  const all = () => histories.flatMap(thingsOf);
  const sites = () => new Set(ds.loaded.fzp.parcels.id);

  it('covers the window and says what it cannot say', () => {
    for (const h of histories)
      expect([h.from, h.until, h.cannotSay]).toEqual([
        '2005-01-01',
        '2025-12-31',
        [
          'event:work-began',
          'kind:alteration',
          'buildings-without-homes',
          'site:combined',
          'floor-area',
          'floor-jobs',
          'office-approvals',
          'demolitions-without-homes',
          'projects'
        ]
      ]);
  });

  it('calls the construction day authorised and says nothing of work begun', () => {
    const built = all().filter((t) => t.kind === 'building');
    expect(built.some((t) => eventOf(t, 'authorised'))).toBe(true);
    expect(all().filter((t) => eventOf(t, 'work-began'))).toEqual([]);
  });

  it('continues a project under way instead of starting it twice', () => {
    for (const h of histories) {
      const own = h.projects.filter((p) => p.things.some((t) => t.id === 'permit:a'));
      expect(own.map((p) => p.id)).toEqual(['project:a']);
      const [planning, building] = own[0].things;
      expect(planning.events).toEqual(start.underWay[0].project.things[0].events);
      expect(building.events.slice(0, 2)).toEqual(start.underWay[0].project.things[1].events);
      const names = building.events.map((e) => e.name);
      expect(new Set(names).size).toBe(names.length);
      expect(own[0].things.filter((t) => t.kind === 'building')).toHaveLength(1);
      for (const e of building.events.slice(2)) expect(e.when >= '2005-01-01').toBe(true);
    }
    const ended = histories.map((h) => thingsOf(h).find((t) => t.id === 'permit:a')!.events.length);
    expect(Math.max(...ended)).toBeGreaterThan(2);
  });

  it('gives a Planning case under way the building it leads to, in its own project', () => {
    const own = histories.map((h) => h.projects.find((p) => p.id === 'case:b')!);
    const built = own.flatMap((p) => p.things.filter((t) => t.kind === 'building'));
    expect(built.length).toBeGreaterThan(0);
    expect(new Set(built.map((t) => t.id))).toEqual(new Set(['case:b/building']));
    expect(built.every((t) => eventOf(t, 'permit-filed') && figureOf(t, 'homes')! > 0)).toBe(true);
  });

  it('dates everything in the window, in order, on lots there are', () => {
    const own = (t: Thing) => t.id.startsWith('today:');
    expect(all().filter(own).length).toBeGreaterThan(0);
    for (const thing of all()) {
      const days = thing.events.map((e) => e.when);
      expect(days).toEqual([...days].sort());
      expect(days.at(-1)! <= '2025-12-31').toBe(true);
      expect(thing.lots.every((lot) => sites().has(lot))).toBe(true);
      if (own(thing)) expect(days[0] >= '2005-01-01').toBe(true);
    }
    for (const h of histories) {
      const ids = thingsOf(h).map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('takes down the homes of a site once, the day its building is authorised', () => {
    const down = histories.map((h) =>
      h.projects
        .find((p) => p.id === 'project:a')!
        .things.filter((t) => t.kind === 'demolition')
        .map((t) => [t.events.map((e) => e.when), figureOf(t, 'homes-removed')])
    );
    const day = histories.map((h) => {
      const building = thingsOf(h).find((t) => t.id === 'permit:a')!;
      return eventOf(building, 'authorised')?.when;
    });
    expect(day.some((d) => d)).toBe(true);
    expect(down).toEqual(day.map((d) => (d ? [[[d], 2]] : [])));
  });

  it('knows what the site of a building was', () => {
    const building = thingsOf(histories[0]).find((t) => t.id === 'permit:a')!;
    expect(building.site).toEqual({ combined: null, earlierUse: 'housing', lotAreaSqft: 2497 });
  });

  it('gives the same history for the same seed', () => {
    // In another order than before, on a start and a market given anew.
    for (const seed of [3, 1])
      expect(engine.run(structuredClone(start), steadyMarket, MONTHS, seed, NO_LAWS)).toEqual(
        histories[seed - 1]
      );
    expect(histories[0]).not.toEqual(histories[1]);
  });

  it('hands the engine no market shift', () => {
    const { fzp } = ds.loaded;
    expect(fzp.market).toBeDefined();
    const given = givenOf(start, fzp, [], records);
    const input = pricedInput(given, readMarket(steadyMarket, start, MONTHS));
    expect(input.market).toBeUndefined();
    expect('market' in input).toBe(false);
    expect(input.asOf).toBe(input.calibration.asOf);
    expect(input.calibration.heightTime!.steps[0].from).toBe(input.asOf);
    expect(input.calibration.choice!.prices).toHaveLength(21);
  });

  it('leaves no day of today in what the engine is given', () => {
    const { fzp } = ds.loaded;
    const input = pricedInput(
      givenOf(start, fzp, [], records),
      readMarket(steadyMarket, start, MONTHS)
    );
    const DAYS = ['day', 'from', 'to', 'recorded', 'asOf'];
    const daysIn = (value: unknown, path = '', isDay = false): [string, number][] => {
      if (typeof value === 'number') return isDay ? [[path, value]] : [];
      if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) return [];
      return Object.entries(value).flatMap(([key, held]) =>
        // A day of the month, not of a year.
        key === 'yearly' ? [] : daysIn(held, `${path}/${key}`, isDay || DAYS.includes(key))
      );
    };
    const read = ({ parcels: _p, options: _o, projects: _q, ...rest }: typeof input) => rest;
    const was = new Map(daysIn(read(fzp)));
    const now = daysIn(read(input));
    expect(now.filter(([path]) => path.startsWith('/calibration/rounds/')).length).toBeGreaterThan(
      1
    );
    expect(now.filter(([path, day]) => was.get(path) === day)).toEqual([]);
    expect(Math.max(...now.map(([, day]) => day))).toBeLessThan(Math.max(...was.values()) - 8000);
    // The City's site call reads the one, the rounds the other.
    expect(input.calibration.rounds).toBe(input.finance!.rounds);
  });

  it('runs as well with no Planning case that has no building', async () => {
    const without = await todayEngine(FIXTURE, { cases: false });
    expect(without.id).toBe('today-without-cases');
    const h = without.run(start, steadyMarket, MONTHS, 1, NO_LAWS);
    expect(h.projects.some((p) => p.id === 'project:a')).toBe(true);
    expect(h.projects.some((p) => p.id === 'case:b')).toBe(false);
    const said = without.notes!.concessions.join('\n');
    expect(said).toContain('None of the 1 Planning cases');
    expect(said).not.toContain('today-without-cases');
    expect(without.reads).toEqual(engine.reads);
  });

  it('says what it is helped by and what was left out', () => {
    const { concessions, setToMatchPace } = engine.notes!;
    expect(concessions[0]).toBe('Its rules, rates and lots are those of dataset fixture-0.');
    const said = concessions.join('\n');
    expect(said).toContain('went in: 1 of 1 buildings, and 1 Planning cases');
    for (const words of [
      "no list of the City's pipeline of that day is held",
      'measured on buildings finished since 2015',
      "City Controller's of April 2026",
      '100 in 2025',
      'On 0 of them, with 0 homes, the start does not know the homes on a lot of theirs',
      "The engine 'today-without-cases' is the same without these Planning cases. Read the two",
      'filed in 2005 to 2011, authorised in 2005 to 2013 and completed in 2007 to 2016',
      'each more than a fifth higher here'
    ])
      expect(said).toContain(words);
    expect(setToMatchPace).toHaveLength(2);
  });

  it('reads the dataset it is asked for, and says when there is none', async () => {
    expect(sourceOf({ dir: '/somewhere' })).toEqual({ dir: '/somewhere' });
    expect(sourceOf({ version: 'v' })).toMatchObject({ version: 'v' });
    await expect(todayEngine({ dir: '/nowhere' })).rejects.toThrow(
      "today's engine has no data: no dataset at /nowhere"
    );
  });

  it('runs in a start moved to other years', () => {
    const moved = { ...start, day: '1990-01-01', rollYear: 1992, underWay: [] };
    const h = engine.run(moved, steadyMarket, 180, 1, NO_LAWS);
    expect([h.from, h.until]).toEqual(['1990-01-01', '2004-12-31']);
    const days = thingsOf(h).flatMap((t) => t.events.map((e) => e.when));
    expect(days.length).toBeGreaterThan(0);
    expect(days.every((d) => d >= '1990-01-01' && d <= '2004-12-31')).toBe(true);
  });
});
