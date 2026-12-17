import { describe, expect, it } from 'vitest';
import hand from './fixtures/hand.json';
import { dayOfText, type Day } from './days';
import { parseHistoryFile, type Alteration, type NewBuilding, type Thing } from './file';
import { building, demolition, historyFile } from './fixtures/build-file';
import {
  Headline,
  alterationChanges,
  buildingHomes,
  homesCounted,
  yearBefore,
  type Counted
} from './count';
import { planHistory } from './lots';
import { mainPermitOf, mergeOneBuilding, oneBuildingGroup } from './phases';
import { OPEN_DAY } from '$lib/timelapse/time';

// Each test reads the hand-built file's project for its rule (docs/dev/history-page.md, "How homes
// are counted"), or a small file where hand.json holds no such case.

const file = parseHistoryFile(hand);
const counted = homesCounted(file);
const history = planHistory(file);
const day = (text: string): Day => dayOfText(text);

function project(id: string) {
  const found = file.record.projects.find((p) => p.id === id);
  if (!found) throw new Error(`no project ${id}`);
  return found;
}
const buildingOf = (id: string) =>
  project(id).things.find((t): t is NewBuilding => t.kind === 'building')!;
const idsOf = (id: string) => project(id).things.map((t) => t.id);
const onDays = (changes: { day: Day; homes: number }[]) =>
  changes.map((c) => ({ day: c.day, homes: c.homes }));
const completedOf = (id: string, c: Counted = counted) =>
  onDays(c.completed.filter((x) => idsOf(id).includes(x.thing)));
const removedOf = (id: string, c: Counted = counted) =>
  onDays(c.removed.filter((x) => idsOf(id).includes(x.thing)));
const spansOf = (id: string, spans: Counted['underWay']) =>
  spans.filter((s) => idsOf(id).includes(s.thing)).map((s) => [s.from, s.to, s.homes]);
const tagsOn = (lot: string) => history.lots.get(lot)!.looks.filter((l) => l.homes !== undefined);

function alteration(id: string, lots: string[], fields: Partial<Alteration> = {}): Alteration {
  return {
    id,
    project: fields.project ?? id,
    lots,
    kind: 'alteration',
    before: null,
    after: null,
    ...fields
  };
}

describe('homes of a new building', () => {
  it("counts each certificate's homes on its own day", () => {
    expect(buildingHomes(buildingOf('short-certificates-silent'))).toEqual([
      { day: day('2024-06-03'), homes: 20 },
      { day: day('2024-11-18'), homes: 4 }
    ]);
    expect(completedOf('short-certificates-silent')).toEqual([
      { day: day('2024-06-03'), homes: 20 },
      { day: day('2024-11-18'), homes: 4 }
    ]);
    // A shared lot's building counts like any other, though drawn only as a mark.
    expect(history.buildings.find((p) => p.project === 'two-lot-shared')!.shared).toBe(true);
    expect(completedOf('two-lot-shared')).toEqual([{ day: day('2018-06-25'), homes: 30 }]);
  });

  it('counts permitted homes on the delivery day when no certificate carries homes', () => {
    expect(buildingHomes(buildingOf('start-authorised-delivered'))).toEqual([
      { day: day('2011-01-14'), homes: 3 }
    ]);
    expect(completedOf('start-authorised-delivered')).toEqual([
      { day: day('2011-01-14'), homes: 3 }
    ]);
  });

  it("tops short certificates up to the City's net homes on the final certificate's day", () => {
    expect(buildingHomes(buildingOf('short-certificates-city-at-permit'))).toEqual([
      { day: day('2025-09-02'), homes: 10 },
      { day: day('2026-01-12'), homes: 5 },
      { day: day('2026-06-15'), homes: 5 }
    ]);
    // With no final certificate day, the rest counts on the last certificate's.
    const noFinal = building('b', ['A'], {
      delivered: '2020-01-10',
      certificates: [
        { day: '2020-01-10', homes: 6 },
        { day: '2020-08-03', homes: 2 }
      ],
      city: { netHomes: 10, day: '2020-01-10' }
    });
    expect(buildingHomes(noFinal)).toEqual([
      { day: day('2020-01-10'), homes: 6 },
      { day: day('2020-08-03'), homes: 2 },
      { day: day('2020-08-03'), homes: 2 }
    ]);
  });

  it("leaves short certificates alone when the City's list agrees with them or does not name the permit", () => {
    expect(buildingHomes(buildingOf('short-certificates-city-at-certificates'))).toEqual([
      { day: day('2025-05-05'), homes: 15 }
    ]);
    const silent = buildingHomes(buildingOf('short-certificates-silent'));
    expect(silent.reduce((sum, c) => sum + c.homes, 0)).toBe(24);
    // The list lower than the certificates takes nothing back.
    const lower = building('b', ['A'], {
      delivered: '2020-01-10',
      certificates: [{ day: '2020-01-10', homes: 40 }],
      city: { netHomes: 30, day: '2020-01-10' }
    });
    expect(buildingHomes(lower)).toEqual([{ day: day('2020-01-10'), homes: 40 }]);
  });

  it("counts the City's net homes for a building with no other homes", () => {
    expect(buildingHomes(buildingOf('homes-city-only'))).toEqual([
      { day: day('2009-05-12'), homes: 24 }
    ]);
    expect(completedOf('homes-city-only')).toEqual([{ day: day('2009-05-12'), homes: 24 }]);
  });

  it('counts a delivered thing with a stated ending as completed', () => {
    expect(buildingOf('ended-and-delivered').ended).toBeDefined();
    expect(completedOf('ended-and-delivered')).toEqual([{ day: day('2017-02-10'), homes: 9 }]);
  });

  it('counts a oneBuilding pair once', () => {
    expect(completedOf('one-building-paused-resumed')).toEqual([
      { day: day('2021-04-01'), homes: 60 },
      { day: day('2021-10-01'), homes: 40 }
    ]);
    // Each permit alone counts the whole building.
    const [first, second] = project('one-building-paused-resumed').things as NewBuilding[];
    expect(buildingHomes(first).reduce((sum, c) => sum + c.homes, 0)).toBe(100);
    expect(buildingHomes(second)).toEqual([{ day: day('2021-05-03'), homes: 100 }]);
    // Under way at 100 before the delivery, the 40 still to come after it, never 200.
    const span = (s: Counted['underWay']) => spansOf('one-building-paused-resumed', s);
    expect(span(counted.underWay).map(([, , homes]) => homes)).toEqual([100, 100, 40]);
  });

  it('does not count a building finished only on images', () => {
    const b = buildingOf('finished-on-images');
    expect(b.delivered).toBeUndefined();
    expect(buildingHomes(b)).toEqual([]);
    expect(completedOf('finished-on-images')).toEqual([]);
    // Under way from its start (work seen) until finished-seen, then not.
    expect(spansOf('finished-on-images', counted.underWay)).toEqual([
      [day('2016-06-20'), day('2018-06-15'), 8]
    ]);
  });
});

describe('homes of an alteration', () => {
  it("counts a listed alteration's net homes on the City's completion day, gain as completed and loss as removed, not its after less before", () => {
    expect(completedOf('alterations-listed')).toEqual([{ day: day('2008-07-01'), homes: 4 }]);
    expect(removedOf('alterations-listed')).toEqual([{ day: day('2010-07-12'), homes: 1 }]);
    expect(
      alterationChanges(file).filter((c) => idsOf('alterations-listed').includes(c.thing))
    ).toEqual([
      { thing: 'permit:200801140023', day: day('2008-07-01'), homes: 4 },
      { thing: 'permit:201002010024', day: day('2010-07-12'), homes: -1 }
    ]);
  });

  it('counts nothing and tags nothing for an unlisted alteration', () => {
    const unlisted = ['permit:200903020027', 'permit:202106070019'];
    expect(alterationChanges(file).filter((c) => unlisted.includes(c.thing))).toEqual([]);
    expect(
      [...counted.completed, ...counted.removed].filter((c) => unlisted.includes(c.thing))
    ).toEqual([]);
    // The crane's lot has no tag; the pair's lot has only the listed permit's.
    expect(tagsOn('3512001')).toEqual([]);
    expect(tagsOn('3512013').map((t) => [t.from, t.homes])).toEqual([[day('2009-10-05'), 4]]);
  });

  it('counts the 3590117 pair as +4 once', () => {
    expect(completedOf('alteration-pair-3590117')).toEqual([{ day: day('2009-10-05'), homes: 4 }]);
    expect(removedOf('alteration-pair-3590117')).toEqual([]);
  });

  it('counts nothing for a "0 to N" alteration', () => {
    const crane = project('alteration-is-building').things.find((t) => t.kind === 'alteration')!;
    expect(crane).toMatchObject({ after: 40 });
    expect(alterationChanges(file).some((c) => c.thing === crane.id)).toBe(false);
    expect(counted.completed.some((c) => c.thing === crane.id)).toBe(false);
  });

  it('tags nothing for net 0', () => {
    expect(
      alterationChanges(file).some((c) => idsOf('alteration-net-zero').includes(c.thing))
    ).toBe(false);
    expect(completedOf('alteration-net-zero')).toEqual([]);
    expect(removedOf('alteration-net-zero')).toEqual([]);
    // Its lot's only tag-like look is none; the shared building on 3512015 carries no homes.
    expect(tagsOn('3512015')).toEqual([]);
  });

  it("counts a listed alteration beside its project's new building at the City's net, and an unlisted one not at all", () => {
    expect(completedOf('alteration-beside-building')).toEqual([
      { day: day('2017-05-15'), homes: 16 },
      { day: day('2019-03-11'), homes: 7 }
    ]);
    expect(tagsOn('3512019').map((t) => [t.from, t.homes])).toEqual([[day('2019-03-11'), 7]]);
    // A building known only from an alteration the City's list does not name: drawn, not counted
    // (ruling of 17 December 2026).
    expect(completedOf('alteration-is-building')).toEqual([]);
  });

  it('counts an alteration that is itself the new building as a building', () => {
    const b = buildingOf('alteration-is-building');
    expect(b.filedAs).toBe('alteration');
    expect(buildingHomes(b)).toEqual([{ day: day('2025-10-06'), homes: 40 }]);
    expect(alterationChanges(file).some((c) => c.thing === b.id)).toBe(false);
    // Known only from this alteration, which the City's list does not name: not counted.
    expect(counted.completed.filter((c) => c.thing === b.id)).toHaveLength(0);
    // Listed on the City's list, it counts once, as a building.
    const listed = { ...b, city: { netHomes: 40, day: '2025-10-06' } };
    const small = historyFile([listed], [{ id: '3512001' }]);
    expect(alterationChanges(small)).toEqual([]);
    expect(homesCounted(small).completed).toEqual([
      { thing: b.id, day: day('2025-10-06'), homes: 40 }
    ]);
  });
});

describe('homes removed', () => {
  it("counts a demolition's homes as removed, the City's loss when it has none, none when neither", () => {
    expect(removedOf('tape-cleared-start')).toEqual([{ day: day('2015-01-20'), homes: 1 }]);
    // Its own figure over the City's, on its completed day, not the City's.
    expect(removedOf('demolished-after-survey')).toEqual([{ day: day('2023-11-20'), homes: 3 }]);
    expect(removedOf('demolition-city-loss')).toEqual([{ day: day('2012-10-01'), homes: 2 }]);
    expect(removedOf('unknown-next-tile')).toEqual([]);
    expect(removedOf('demolition-never-completed')).toEqual([]);
    // A building the demolition ends keeps its homes in completed.
    expect(completedOf('demolished-after-survey')).toEqual([]);
    const ended = homesCounted(
      historyFile(
        [
          building('b', ['A'], {
            delivered: '2010-01-04',
            certificates: [{ day: '2010-01-04', homes: 10 }]
          }),
          demolition('d', ['A'], {
            issued: '2015-01-05',
            completed: '2015-06-01',
            homesRemoved: 10
          })
        ],
        [{ id: 'A' }]
      )
    );
    expect(ended.completed).toEqual([{ thing: 'b', day: day('2010-01-04'), homes: 10 }]);
    expect(ended.removed).toEqual([{ thing: 'd', day: day('2015-06-01'), homes: 10 }]);
  });
});

describe('homes under way and stalled', () => {
  it('counts under way from the start to delivery, less stalled days', () => {
    expect(spansOf('one-building-paused-resumed', counted.underWay)).toEqual([
      [day('2015-11-02'), day('2017-06-01'), 100],
      [day('2018-09-04'), day('2021-04-01'), 100],
      // After the delivery, the second certificate's 40 stay under way until their day.
      [day('2021-04-01'), day('2021-10-01'), 40]
    ]);
    expect(spansOf('one-building-paused-resumed', counted.stalled)).toEqual([
      [day('2017-06-01'), day('2018-09-04'), 100]
    ]);
    const h = new Headline(file);
    const at = (text: string) => h.at(day(text));
    expect(at('2017-05-31').underWay - at('2017-06-01').underWay).toBe(100);
    expect(at('2017-06-01').stalled - at('2017-05-31').stalled).toBe(100);
    expect(at('2018-09-04').underWay - at('2018-09-03').underWay).toBe(100);
    expect(at('2018-09-03').stalled - at('2018-09-04').stalled).toBe(100);
    // An open stall stays stalled.
    expect(spansOf('stalled-floors', counted.underWay)).toEqual([
      [day('2015-03-02'), day('2017-01-30'), 24]
    ]);
    expect(spansOf('stalled-floors', counted.stalled)).toEqual([[day('2017-01-30'), OPEN_DAY, 24]]);
    // Authorised is not a start: an undelivered building with no sign of work is not under way.
    expect(spansOf('approved-never-begun', counted.underWay)).toEqual([]);
  });

  it('counts a building under way or stalled only with homes known', () => {
    const unknown = homesCounted(
      historyFile(
        [building('b', ['A'], { workBegan: '2015-01-05', homes: null, homesPermitted: null })],
        [{ id: 'A' }]
      )
    );
    expect(unknown.underWay).toEqual([]);
    // Before delivery the permitted homes count, else the building's homes.
    const permitted = homesCounted(
      historyFile(
        [building('b', ['A'], { workBegan: '2015-01-05', homes: 12, homesPermitted: 9 })],
        [{ id: 'A' }]
      )
    );
    expect(permitted.underWay.map((s) => s.homes)).toEqual([9]);
    const homesOnly = homesCounted(
      historyFile(
        [building('b', ['A'], { workBegan: '2015-01-05', homes: 12, homesPermitted: null })],
        [{ id: 'A' }]
      )
    );
    expect(homesOnly.underWay.map((s) => s.homes)).toEqual([12]);
  });

  it('stops counting a never-completed building when another project arrives on its lot', () => {
    const c = homesCounted(
      historyFile(
        [
          building('a', ['A'], { workBegan: '2012-01-02' }),
          building('b', ['A'], { workBegan: '2018-03-05', delivered: '2020-01-06' })
        ],
        [{ id: 'A' }]
      )
    );
    expect(c.underWay.filter((s) => s.thing === 'a').map((s) => [s.from, s.to])).toEqual([
      [day('2012-01-02'), day('2018-03-05')]
    ]);
  });

  it('stops counting under way at a dated stated ending', () => {
    const c = homesCounted(
      historyFile(
        [
          building('a', ['A'], {
            workBegan: '2012-01-02',
            ended: { how: 'expired', day: '2014-02-03' }
          })
        ],
        [{ id: 'A' }]
      )
    );
    expect(c.underWay.map((s) => [s.from, s.to])).toEqual([[day('2012-01-02'), day('2014-02-03')]]);
  });
});

describe('every home in one figure', () => {
  const twoDeliveries = (aFirst: boolean) =>
    historyFile(
      [
        building('a', ['A'], {
          project: 'p',
          filed: '2007-06-01',
          workBegan: '2008-01-01',
          delivered: aFirst ? '2010-01-01' : '2011-01-01',
          certificates: [{ day: aFirst ? '2010-01-01' : '2011-01-01', homes: 5 }],
          homesPermitted: 100,
          oneBuilding: ['b']
        }),
        building('b', ['A'], {
          project: 'p',
          filed: '2007-01-01',
          workBegan: '2008-01-01',
          delivered: aFirst ? '2011-01-01' : '2010-01-01',
          certificates: [{ day: aFirst ? '2011-01-01' : '2010-01-01', homes: 100 }],
          homesPermitted: 100,
          oneBuilding: ['a']
        })
      ],
      [{ id: 'A' }]
    );

  it("keeps a oneBuilding group's homes under way until the later permit counts them", () => {
    const h = new Headline(twoDeliveries(true));
    const at = (text: string) => h.at(day(text));
    expect(at('2009-06-01')).toMatchObject({ completed: 0, underWay: 100 });
    expect(at('2010-06-01')).toMatchObject({ completed: 0, underWay: 100 });
    expect(at('2011-01-01')).toMatchObject({ completed: 100, underWay: 0 });
    // The own permit (filed first) delivered first: counted on the delivery.
    const first = new Headline(twoDeliveries(false));
    expect(first.at(day('2010-01-01'))).toMatchObject({ completed: 100, underWay: 0 });
  });

  it("keeps a later certificate's homes under way from the delivery to their day", () => {
    const h = new Headline(
      historyFile(
        [
          building('b', ['A'], {
            workBegan: '2008-01-01',
            delivered: '2010-01-04',
            homesPermitted: 100,
            certificates: [
              { day: '2010-01-04', homes: 10 },
              { day: '2010-07-05', homes: 90 }
            ]
          })
        ],
        [{ id: 'A' }]
      )
    );
    const at = (text: string) => h.at(day(text));
    expect(at('2010-01-03')).toMatchObject({ completed: 0, underWay: 100 });
    expect(at('2010-01-04')).toMatchObject({ completed: 10, underWay: 90 });
    expect(at('2010-07-04')).toMatchObject({ completed: 10, underWay: 90 });
    expect(at('2010-07-05')).toMatchObject({ completed: 100, underWay: 0 });
  });

  it('asks the next source when a homes figure is 0 or less', () => {
    const delivered = { delivered: '2010-01-04', certificates: [] };
    const homesOf = (fields: Partial<NewBuilding>) =>
      buildingHomes(building('b', ['A'], { ...delivered, ...fields })).map((c) => c.homes);
    expect(homesOf({ homesPermitted: 0, city: { netHomes: 30, day: '2010-01-04' } })).toEqual([30]);
    expect(
      homesOf({
        homesPermitted: 0,
        city: { netHomes: 0, day: '2010-01-04' },
        filedAs: 'alteration',
        before: 2,
        after: 12
      })
    ).toEqual([10]);
    expect(homesOf({ homesPermitted: null, filedAs: 'alteration', before: 5, after: 5 })).toEqual(
      []
    );
    const before = homesCounted(
      historyFile(
        [building('b', ['A'], { workBegan: '2015-01-05', homesPermitted: 0, homes: 12 })],
        [{ id: 'A' }]
      )
    );
    expect(before.underWay.map((s) => s.homes)).toEqual([12]);
    const removed = homesCounted(
      historyFile(
        [
          demolition('d', ['A'], {
            completed: '2012-10-01',
            homesRemoved: 0,
            city: { netHomes: -2, day: '2012-10-01' }
          })
        ],
        [{ id: 'A' }]
      )
    );
    expect(removed.removed).toEqual([{ thing: 'd', day: day('2012-10-01'), homes: 2 }]);
  });

  it('tops up on the last certificate of any kind when there is no final certificate', () => {
    const b = building('b', ['A'], {
      delivered: '2010-01-01',
      certificates: [
        { day: '2010-01-01', homes: 8 },
        { day: '2012-01-02', homes: 0 }
      ],
      city: { netHomes: 12, day: '2010-01-01' }
    });
    expect(buildingHomes(b)).toEqual([
      { day: day('2010-01-01'), homes: 8 },
      { day: day('2012-01-02'), homes: 4 }
    ]);
  });

  it('counts 2004 deliveries in the first 12 months of 2005', () => {
    const h = new Headline(
      historyFile(
        [
          building('b', ['A'], {
            delivered: '2004-03-01',
            certificates: [{ day: '2004-03-01', homes: 7 }]
          })
        ],
        [{ id: 'A' }]
      )
    );
    expect(h.at(day('2005-01-01')).completed).toBe(7);
    expect(h.at(day('2005-03-01')).completed).toBe(0);
  });

  it('counts each home of a building in exactly one figure from its start to its last count', () => {
    const plan = planHistory(file);
    const c = homesCounted(file, plan);
    for (const p of plan.buildings) {
      const ids = new Set(
        oneBuildingGroup(buildingOf(p.project), project(p.project).things).map((b) => b.id)
      );
      const done = c.completed.filter((x) => ids.has(x.thing));
      if (done.length === 0 || p.start === null || p.completed === null) continue;
      const totalHomes = done.reduce((s, x) => s + x.homes, 0);
      const last = Math.max(...done.map((x) => x.day));
      for (let t = Math.max(p.start.day, p.completed); t <= last; t++) {
        const sum = (spans: Counted['underWay']) =>
          spans
            .filter((s) => s.thing === p.id && t >= s.from && t < s.to)
            .reduce((a, s) => a + s.homes, 0);
        const soFar = done.filter((x) => x.day <= t).reduce((s, x) => s + x.homes, 0);
        expect(soFar + sum(c.underWay) + sum(c.stalled), `${p.id} on ${t}`).toBe(totalHomes);
      }
    }
  });
});

describe('the headline', () => {
  it('counts the 12 months to the day, the day included', () => {
    const things: Thing[] = [
      building('leap', ['A'], {
        delivered: '2024-02-29',
        certificates: [{ day: '2024-02-29', homes: 10 }]
      }),
      building('march', ['B'], {
        delivered: '2023-03-01',
        certificates: [{ day: '2023-03-01', homes: 3 }]
      }),
      building('february', ['C'], {
        delivered: '2023-02-28',
        certificates: [{ day: '2023-02-28', homes: 5 }]
      }),
      demolition('gone', ['D'], { completed: '2024-02-29', homesRemoved: 2 }),
      alteration('loss', ['D'], { city: { netHomes: -1, day: '2024-02-29' } })
    ];
    const h = new Headline(
      historyFile(things, [{ id: 'A' }, { id: 'B' }, { id: 'C' }, { id: 'D' }])
    );
    const at = (text: string) => h.at(day(text));
    expect(at('2024-02-28')).toMatchObject({ completed: 3, removed: 0 });
    // To 29 February 2024: from 1 March 2023 (28 February 2023 is the same day a year before).
    expect(at('2024-02-29')).toMatchObject({ completed: 13, removed: 3 });
    // To 28 February 2025: 29 February 2024 is inside, 28 February 2024 is not.
    expect(at('2025-02-28')).toMatchObject({ completed: 10, removed: 3 });
    expect(at('2025-03-01')).toMatchObject({ completed: 0, removed: 0 });
    expect(yearBefore(day('2024-02-29'))).toBe(day('2023-02-28'));
    expect(yearBefore(day('2025-02-28'))).toBe(day('2024-02-28'));
    expect(yearBefore(day('2024-03-01'))).toBe(day('2023-03-01'));
    // On hand.json: the City's 24 homes leave the year after.
    const hand12 = new Headline(file);
    const handAt = (text: string) => hand12.at(day(text));
    expect(handAt('2009-05-12').completed - handAt('2009-05-11').completed).toBe(24);
    expect(handAt('2010-05-11').completed - handAt('2010-05-12').completed).toBe(24);
  });

  it('never counts below 0', () => {
    const h = new Headline(file);
    for (let d = day('2004-06-01'); d <= day('2026-12-04'); d += 7) {
      const at = h.at(d);
      expect(Math.min(at.completed, at.removed, at.underWay, at.stalled)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('one building in several permits', () => {
  // A new-construction permit and two later permits that name it: shoring done early, a revision.
  const main = building('main', ['A'], {
    project: 'P',
    filed: '2015-07-16',
    workBegan: '2016-12-05',
    delivered: '2018-07-19',
    certificates: [{ day: '2018-07-19', homes: 37 }],
    oneBuilding: ['shoring', 'revision']
  });
  const shoring = building('shoring', ['A'], {
    project: 'P',
    filedAs: 'alteration',
    homesPermitted: null,
    homes: 37,
    filed: '2016-12-01',
    workBegan: '2016-11-01',
    delivered: '2017-01-18',
    before: 0,
    after: 37,
    oneBuilding: ['main', 'revision']
  });
  const revision = building('revision', ['A'], {
    project: 'P',
    filedAs: 'alteration',
    homesPermitted: null,
    homes: 40,
    filed: '2016-06-01',
    delivered: '2018-01-02',
    before: 0,
    after: 40,
    oneBuilding: ['main', 'shoring']
  });

  it('takes the new-construction permit as the main one, else the earliest filed', () => {
    expect(mainPermitOf([shoring, revision, main]).id).toBe('main');
    expect(mainPermitOf([shoring, revision]).id).toBe('revision');
  });

  it("keeps the main permit's start and delivery; a later permit gives only what it lacks", () => {
    const merged = mergeOneBuilding([shoring, revision, main], 'shoring');
    expect(merged).toMatchObject({ workBegan: '2016-12-05', delivered: '2018-07-19' });
    // The main permit gives no delivery: the others' first.
    const undelivered = { ...main, delivered: undefined, certificates: [] };
    expect(mergeOneBuilding([undelivered, shoring], 'main').delivered).toBe('2017-01-18');
  });

  it("counts the main permit's homes, on its days", () => {
    const counted = homesCounted(historyFile([main, shoring, revision], [{ id: 'A' }]));
    expect(onDays(counted.completed)).toEqual([{ day: day('2018-07-19'), homes: 37 }]);
  });

  it("counts a building known only from alterations only where the City's list names one of its permits", () => {
    const alterationsOnly = (city?: NewBuilding['city']) =>
      homesCounted(
        historyFile(
          [
            { ...shoring, workBegan: '2016-12-05', oneBuilding: ['revision'] },
            { ...revision, oneBuilding: ['shoring'], ...(city ? { city } : {}) }
          ],
          [{ id: 'A' }]
        )
      );
    const unlisted = alterationsOnly();
    expect([unlisted.completed, unlisted.underWay, unlisted.stalled]).toEqual([[], [], []]);
    const listed = alterationsOnly({ netHomes: 40, day: '2018-01-02' });
    expect(onDays(listed.completed)).toEqual([{ day: day('2018-01-02'), homes: 40 }]);
  });

  it("counts the City's net homes before the permit's where no certificate carries homes", () => {
    const delivered = building('b', ['A'], {
      delivered: '2020-03-01',
      homesPermitted: 7,
      stories: 44,
      city: { netHomes: 44, day: '2020-03-01' }
    });
    expect(buildingHomes(delivered)).toEqual([{ day: day('2020-03-01'), homes: 44 }]);
  });
});
