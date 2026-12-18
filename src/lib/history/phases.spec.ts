import { describe, expect, it } from 'vitest';
import hand from './fixtures/hand.json';
import { dayOfText, type Day } from './days';
import { parseHistoryFile, type NewBuilding, type PlanningCase } from './file';
import {
  BUILD_MEDIAN_DAYS,
  QUIET_DAYS,
  buildDays,
  buildingWorkBegun,
  floorsDrawn,
  planBuilding,
  planningWindows,
  stallsOf,
  startOf,
  type BuildingPlan
} from './phases';
import { lotContexts, planHistory, projectEndOf } from './lots';
import { building as permit, historyFile } from './fixtures/build-file';
import { evalPart } from '$lib/map/timelapse/state';
import { FLOOR_CAP } from '$lib/map/timelapse/constants';
import { TINT_GROUP } from '$lib/map/timelapse/encode';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { OPEN_DAY } from '$lib/timelapse/time';
import { STAGE_ORDER } from '$lib/timelapse/types';

// Each test reads the hand-built file's project for its rule (docs/dev/history-page.md) and looks
// at the day before, the day of and the day after each change.

const file = parseHistoryFile(hand);
const contexts = lotContexts(file);
const history = planHistory(file);
const day = (text: string): Day => dayOfText(text);
const around = (d: Day): [Day, Day, Day] => [d - 1, d, d + 1];
const recordDay = day(file.record.recordDate);

function project(id: string) {
  const found = file.record.projects.find((p) => p.id === id);
  if (!found) throw new Error(`no project ${id}`);
  return found;
}
const building = (id: string) =>
  project(id).things.find((t): t is NewBuilding => t.kind === 'building')!;
const planningCase = (id: string) =>
  project(id).things.find((t): t is PlanningCase => t.kind === 'case')!;
const clearedOn = (b: NewBuilding) => contexts.get(b.lots[0])!.clearedOn;
const plansOf = (id: string) => history.buildings.filter((p) => p.project === id);
const planOf = (id: string): BuildingPlan => {
  const plans = plansOf(id);
  if (plans.length !== 1) throw new Error(`${id} has ${plans.length} plans`);
  return plans[0];
};

/** What the map draws for a plan on a day: the part state and its solid floors (evalPart). */
function drawnAt(plan: BuildingPlan, at: Day, stories: number) {
  for (const slot of plan.slots) {
    const stage = (s: (typeof STAGE_ORDER)[number]) => slot.stages[s] ?? OPEN_DAY;
    const days = STAGE_ORDER.map(stage);
    const permit = STAGE_ORDER.filter((s) => TINT_GROUP[s] === 'permit').map(stage);
    const e = evalPart(
      {
        partFrom: slot.window[0],
        partTo: slot.window[1],
        ghostFrom: Math.min(...days),
        endDay: slot.end.day,
        permitDay: Math.min(...permit),
        readyDay: stage('permitIssued'),
        constructionDay: stage('construction'),
        completeDay: slot.end.kind === 1 ? slot.end.day : OPEN_DAY,
        endKind: slot.end.kind,
        constructionTypicalDays: slot.buildDays,
        stories,
        groundFtfM: GROUND_FTF_M
      },
      at
    );
    if (e.state === 'hidden') continue;
    const floors =
      e.state !== 'constructing' || e.zCutM === 0
        ? 0
        : Math.round((e.zCutM - GROUND_FTF_M) / FTF_M) + 1;
    return { state: e.state, floors };
  }
  return { state: 'hidden', floors: 0 };
}

const inWindows = (windows: [Day, Day][], at: Day) => windows.some(([a, b]) => at >= a && at < b);

describe('phases of a building', () => {
  it('starts by inspections, else images, else authorised only when delivered', () => {
    const inspected = building('before-ended-by-start');
    expect(startOf(inspected, clearedOn(inspected))).toMatchObject({
      day: day('2015-03-02'),
      by: 'inspections'
    });

    const imaged = building('start-images');
    expect(startOf(imaged, clearedOn(imaged))).toMatchObject({
      day: day('2016-06-20'),
      by: 'images'
    });

    const authorised = building('start-authorised-delivered');
    const start = startOf(authorised, clearedOn(authorised));
    expect(start).toEqual({ day: day('2009-03-20'), by: 'authorised' });
    const [before, on, after] = around(day('2009-03-20')).map(
      (d) => drawnAt(planOf('start-authorised-delivered'), d, 3).state
    );
    expect([before, on, after]).toEqual(['ready', 'constructing', 'constructing']);

    const never = building('approved-never-begun');
    expect(startOf(never, clearedOn(never))).toBeNull();
  });

  it('keeps an undelivered building authorised years ago as Permit issued', () => {
    const b = building('approved-never-begun');
    const plan = planOf('approved-never-begun');
    expect(plan.start).toBeNull();
    expect(plan.slots).toHaveLength(1);
    expect(plan.slots[0].stages.construction).toBeUndefined();
    expect(around(day('2016-05-04')).map((d) => drawnAt(plan, d, 4).state)).toEqual([
      'permit',
      'ready',
      'ready'
    ]);
    for (const d of [...around(day(b.authorised!)), recordDay])
      expect(drawnAt(plan, d, 4).state).toBe('ready');
  });

  it('stalls only after building work began', () => {
    const floors = building('stalled-floors');
    expect(buildingWorkBegun(floors, day('2017-01-30'), null)).toBe(true);
    expect(buildingWorkBegun(floors, day('2015-03-01'), null)).toBe(false);
    const floorsStart = startOf(floors, clearedOn(floors));
    expect(stallsOf(floors, floorsStart, clearedOn(floors))).toEqual([
      { from: day('2017-01-30'), to: OPEN_DAY }
    ]);
    const plan = planOf('stalled-floors');
    expect(around(day('2017-01-30')).map((d) => drawnAt(plan, d, 6).state)).toEqual([
      'constructing',
      'hidden',
      'hidden'
    ]);
    expect(plan.stalled.map((s) => s.from)).toEqual([day('2017-01-30')]);

    const slab = building('stalled-slab');
    expect(stallsOf(slab, startOf(slab, clearedOn(slab)), clearedOn(slab))).toEqual([
      { from: day('2018-02-28'), to: OPEN_DAY }
    ]);

    const noWork = building('cleared-no-work');
    expect(startOf(noWork, clearedOn(noWork))).toBeNull();
    expect(buildingWorkBegun(noWork, day('2016-06-20'), clearedOn(noWork))).toBe(false);
    expect(stallsOf(noWork, null, clearedOn(noWork))).toEqual([]);
    expect(planOf('cleared-no-work').stalled).toEqual([]);

    // Authorised stands in for the start of a delivered building, but it is not building work: a
    // pause stated before any sign of work is no stall.
    const authorised = building('start-authorised-delivered');
    const paused: NewBuilding = {
      ...authorised,
      documents: [{ stated: 'paused', by: { day: '2010-01-15' } }]
    };
    const pausedStart = startOf(paused, null);
    expect(pausedStart?.by).toBe('authorised');
    expect(buildingWorkBegun(paused, day('2010-01-15'), null)).toBe(false);
    expect(stallsOf(paused, pausedStart, null)).toEqual([]);
  });

  it("ends a stall at a resumption and moves the second slot's construction later by the pause", () => {
    const plan = planOf('one-building-paused-resumed');
    const pause = day('2018-09-04') - day('2017-06-01');
    expect(plan.stalled).toHaveLength(1);
    expect(plan.stalled[0]).toMatchObject({ from: day('2017-06-01'), to: day('2018-09-04') });
    expect(plan.slots).toHaveLength(2);
    expect(plan.slots[0].window[1]).toBe(day('2017-06-01'));
    expect(plan.slots[1].window[0]).toBe(day('2018-09-04'));
    expect(plan.slots[1].stages.construction).toBe(day('2015-11-02') + pause);
    expect(plan.slots[0].stages.construction).toBe(day('2015-11-02'));

    const frozen = plan.stalled[0].floors;
    expect(frozen).toBeGreaterThan(0);
    expect(drawnAt(plan, day('2017-05-31'), 12)).toEqual({ state: 'constructing', floors: frozen });
    expect(drawnAt(plan, day('2017-06-01'), 12).state).toBe('hidden');
    expect(drawnAt(plan, day('2018-09-03'), 12).state).toBe('hidden');
    expect(drawnAt(plan, day('2018-09-04'), 12)).toEqual({ state: 'constructing', floors: frozen });
    expect(drawnAt(plan, day('2018-09-05'), 12).floors).toBe(frozen);
    // Without the shift the second slot would start 460 days further on.
    const b = building('one-building-paused-resumed');
    const start = { day: day('2015-11-02'), by: 'inspections' as const };
    const days = buildDays(b, start, plan.stalled);
    expect(days).toBeCloseTo((day('2021-04-01') - day('2015-11-02') - pause) / FLOOR_CAP, 3);
    expect(floorsDrawn(b, day('2021-03-31'), start, plan.stalled)).toBe(
      Math.floor(((day('2021-03-31') - day('2015-11-02') - pause) / days) * 12)
    );
    expect(drawnAt(plan, day('2021-04-01'), 12).state).toBe('complete');
  });

  it('draws no floors on an image-read building never delivered', () => {
    const b = building('stalled-slab');
    const start = startOf(b, clearedOn(b))!;
    expect(start).toMatchObject({ day: day('2016-11-30'), by: 'images' });
    const plan = planOf('stalled-slab');
    for (const d of [...around(day('2017-05-31')), day('2018-02-27')]) {
      expect(floorsDrawn(b, d, start)).toBe(0);
      expect(drawnAt(plan, d, 4)).toEqual({ state: 'constructing', floors: 0 });
    }
    expect(plan.stalled).toEqual([{ from: day('2018-02-28'), to: OPEN_DAY, floors: 0 }]);
  });

  it('draws no floors before structure-seen on an image-read delivered building', () => {
    const b = building('before-ended-by-start');
    const start = startOf(b, clearedOn(b))!;
    const plan = planOf('before-ended-by-start');
    const structure = day('2016-06-20');
    for (const d of [day('2015-03-02'), structure - 1, structure]) {
      expect(floorsDrawn(b, d, start)).toBe(0);
      expect(drawnAt(plan, d, 4).floors).toBe(0);
    }
    expect(floorsDrawn(b, structure + 1, start)).toBe(drawnAt(plan, structure + 1, 4).floors);
    // It fills from the structure to the cap on its delivery day.
    expect(buildDays(b, start)).toBeCloseTo((day('2016-11-30') - structure) / FLOOR_CAP, 3);
    expect(floorsDrawn(b, day('2016-11-29'), start)).toBe(3);
    expect(drawnAt(plan, day('2016-11-29'), 4)).toEqual({ state: 'constructing', floors: 3 });

    const other = building('start-images');
    const otherStart = startOf(other, clearedOn(other))!;
    expect(floorsDrawn(other, day('2017-01-14'), otherStart)).toBe(0);
    expect(floorsDrawn(other, day('2019-03-03'), otherStart)).toBe(1);
  });

  it('fills a delivered building evenly to the cap on its delivery day', () => {
    const b = building('tape-cleared-start');
    const start = startOf(b, clearedOn(b))!;
    const run = day('2017-12-11') - day('2016-02-01');
    expect(buildDays(b, start)).toBeCloseTo(run / FLOOR_CAP, 3);
    const plan = planOf('tape-cleared-start');
    expect(plan.slots[0].buildDays).toBeCloseTo(run / FLOOR_CAP, 3);
    expect(floorsDrawn(b, day('2016-02-01') + 400, start)).toBe(1);
    expect(drawnAt(plan, day('2016-02-01') + 400, 3).floors).toBe(1);
    const [before, on, after] = around(day('2017-12-11')).map((d) => drawnAt(plan, d, 3));
    expect(before).toEqual({ state: 'constructing', floors: 2 });
    expect(on.state).toBe('complete');
    expect(after.state).toBe('complete');
    expect(around(day('2016-02-01')).map((d) => drawnAt(plan, d, 3).state)).toEqual([
      'ready',
      'constructing',
      'constructing'
    ]);
  });

  it('fills an undelivered one at the median for its height and stops at the cap', () => {
    expect(BUILD_MEDIAN_DAYS.map((m) => m.days)).toEqual([570, 662, 763, 963]);
    const rising = building('rising-at-band-edge');
    const risingStart = startOf(rising, null)!;
    expect(buildDays(rising, risingStart)).toBe(763);
    for (const d of around(day('2025-04-07'))) expect(floorsDrawn(rising, d, risingStart)).toBe(0);
    expect(floorsDrawn(rising, recordDay, risingStart)).toBe(6);
    expect(drawnAt(planOf('rising-at-band-edge'), recordDay, 8).floors).toBe(6);

    const stalled = building('stalled-floors');
    const stalledStart = startOf(stalled, null)!;
    expect(buildDays(stalled, stalledStart)).toBe(662);
    expect(floorsDrawn(stalled, day('2017-01-29'), stalledStart)).toBe(5);
    expect(floorsDrawn(stalled, day('2017-01-29') + 3000, stalledStart)).toBe(5);
    expect(planOf('stalled-floors').stalled[0].floors).toBe(5);
  });

  it('starts a look on the last day of a month-only image and keeps the month for the panel', () => {
    const b = building('month-only-image');
    const start = startOf(b, clearedOn(b));
    expect(start).toEqual({ day: day('2017-02-28'), by: 'images', recorded: { month: '2017-02' } });
    expect(b.images[0].by).toEqual({ month: '2017-02' });
    const plan = planOf('month-only-image');
    expect(plan.start?.day).toBe(day('2017-02-28'));
    // The month-only stop of the stalled slab starts its stall on the month's last day.
    expect(planOf('stalled-slab').stalled[0].from).toBe(day('2018-02-28'));
    expect(building('stalled-slab').images.at(-1)?.by).toEqual({ month: '2018-02' });
  });

  it('shows a Planning outline from filing, drops it after 730 quiet days and brings it back at the next event', () => {
    expect(QUIET_DAYS).toBe(730);
    const quiet = planningWindows(planningCase('planning-quiet-return'), null);
    expect(quiet).toEqual([
      [day('2006-04-10'), day('2009-01-31')],
      [day('2011-09-15'), day('2014-03-01')]
    ]);
    const shown = (d: Day) => inWindows(quiet, d);
    expect(around(day('2006-04-10')).map(shown)).toEqual([false, true, true]);
    expect(around(day('2009-01-31')).map(shown)).toEqual([true, false, false]);
    expect(around(day('2011-09-15')).map(shown)).toEqual([false, true, true]);
    expect(around(day('2014-03-01')).map(shown)).toEqual([true, false, false]);

    const withdrawn = planningCase('planning-withdrawn');
    const withdrawnEnd = projectEndOf(project('planning-withdrawn'));
    expect(withdrawnEnd).toBe(day('2017-08-14'));
    const left = planningWindows(withdrawn, withdrawnEnd);
    expect(left).toEqual([[day('2016-03-07'), day('2017-08-14')]]);
    expect(around(day('2017-08-14')).map((d) => inWindows(left, d))).toEqual([true, false, false]);

    // A case beside its project's building leaves when the building has a stage of its own.
    const beside = project('alteration-beside-building');
    expect(projectEndOf(beside)).toBe(day('2015-03-02'));
    const besideWindows = planningWindows(
      planningCase('alteration-beside-building'),
      projectEndOf(beside)
    );
    expect(besideWindows).toEqual([[day('2012-05-07'), day('2015-03-02')]]);
    const ghost = planOf('alteration-beside-building');
    expect(ghost.slots[0].window[0]).toBe(day('2015-03-02'));
    expect(
      history.outlines.find((o) => o.project === 'alteration-beside-building')?.windows
    ).toEqual(besideWindows);
  });

  it('draws a building finished only on images as completed from finished-seen', () => {
    const plan = planOf('finished-on-images');
    expect(plan.slots.at(-1)!.end).toEqual({ day: day('2018-06-15'), kind: 1 });
    const [before, on, after] = around(day('2018-06-15')).map((d) => drawnAt(plan, d, 3));
    expect(before.state).toBe('constructing');
    expect(on.state).toBe('complete');
    expect(after.state).toBe('complete');
    expect(plan.drawnUntil).toBe(day('2018-06-15') + 90);
  });

  it('draws a stated ending with a delivery as completed', () => {
    const plan = planOf('ended-and-delivered');
    expect(plan.slots.map((s) => s.end)).toEqual([{ day: day('2017-02-10'), kind: 1 }]);
    expect(around(day('2017-02-10')).map((d) => drawnAt(plan, d, 5).state)).toEqual([
      'constructing',
      'complete',
      'complete'
    ]);
    for (const d of around(day('2018-01-05'))) expect(drawnAt(plan, d, 5).state).not.toBe('dying');
  });

  it("draws 30 Van Ness's oneBuilding pair once", () => {
    const plans = plansOf('one-building-paused-resumed');
    expect(plans).toHaveLength(1);
    const plan = plans[0];
    expect(plan.id).toBe('permit:201508030033');
    expect(file.shapes.buildings[plan.id]).toBeDefined();
    expect(plan.start?.day).toBe(day('2015-11-02'));
    expect(plan.completed).toBe(day('2021-04-01'));
    expect(plan.slots.every((s) => s.end.day === day('2021-04-01') && s.end.kind === 1)).toBe(true);
    expect(plan.slots[0].window[0]).toBe(day('2015-07-01'));
    // Planned on its own, the second permit is still the group's one building.
    const second = project('one-building-paused-resumed').things[1] as NewBuilding;
    const alone = planBuilding(second, contexts.get('3512023')!);
    expect(alone.completed).toBe(day('2021-04-01'));
    expect(alone.slots).toHaveLength(2);
  });
});

describe("a oneBuilding group's start (ruling of 17 December 2026, R58)", () => {
  it("begins on the earliest day any of its permits' work began (230 7th St)", () => {
    // The main permit's own inspections say 2021-03-31; an altered site permit's START WORK was
    // inspected on 2020-09-14 and the shoring permit's on 2021-01-15.
    const main = permit('permit:main', ['L'], {
      project: 'p',
      filed: '2019-01-10',
      authorised: '2020-12-01',
      workBegan: '2021-03-31',
      delivered: '2023-06-01',
      oneBuilding: ['permit:site', 'permit:shoring']
    });
    const site = permit('permit:site', ['L'], {
      project: 'p',
      filedAs: 'alteration',
      filed: '2019-03-29',
      authorised: '2020-08-01',
      workBegan: '2020-09-14',
      delivered: '2022-01-01',
      oneBuilding: ['permit:main', 'permit:shoring']
    });
    const shoring = permit('permit:shoring', ['L'], {
      project: 'p',
      filedAs: 'alteration',
      filed: '2020-06-01',
      workBegan: '2021-01-15',
      oneBuilding: ['permit:main', 'permit:site']
    });
    const [plan] = planHistory(historyFile([main, site, shoring], [{ id: 'L' }])).buildings;
    expect(plan.start).toEqual({ day: day('2020-09-14'), by: 'inspections' });
    // Delivery stays the main permit's.
    expect(plan.completed).toBe(day('2023-06-01'));
  });
});
