import { describe, expect, it } from 'vitest';
import { dayOfText, type Day } from './days';
import type { LotFacts, NewBuilding, Thing } from './file';
import { building, demolition, historyFile } from './fixtures/build-file';
import {
  QUIET_DAYS,
  floorsDrawn,
  mergeOneBuilding,
  stallsOf,
  startOf,
  stopIsStall,
  type BuildingPlan
} from './phases';
import { planHistory, type HistoryPlan } from './lots';
import { evalPart } from '$lib/map/timelapse/state';
import { TINT_GROUP } from '$lib/map/timelapse/encode';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { LOT_LOOK, type LotLookKind } from '$lib/map/types';
import { OPEN_DAY } from '$lib/timelapse/time';
import { STAGE_ORDER } from '$lib/timelapse/types';

// Orders of events hand.json does not hold, each from task 6's review (its Criticals,
// Importants and Minors) or a ruling of 17 December 2026.

const day = (text: string): Day => dayOfText(text);
const R = day('2005-01-01');

function plan(things: Thing[], lots: { id: string; tile?: boolean }[], facts: LotFacts[] = []) {
  return planHistory(historyFile(things, lots, facts));
}
const buildingPlan = (h: HistoryPlan, id: string): BuildingPlan =>
  h.buildings.find((b) => b.id === id)!;
const flatAt = (h: HistoryPlan, lot: string, at: Day): LotLookKind[] =>
  h.lots
    .get(lot)!
    .looks.filter(
      (l) => l.kind !== LOT_LOOK.mark && l.kind !== LOT_LOOK.tag && at >= l.from && at < l.to
    )
    .map((l) => l.kind);
const hiddenAt = (h: HistoryPlan, lot: string, at: Day) =>
  h.lots.get(lot)!.hide.some((e) => at >= e.day && (e.until === undefined || at < e.until));
const drawnOn = (p: BuildingPlan, at: Day) =>
  p.arrival !== null && at >= p.arrival && at < p.drawnUntil;

/** The map's state and floors for a plan on a day (evalPart on each slot). */
function drawnAt(p: BuildingPlan, at: Day, stories: number) {
  for (const slot of p.slots) {
    const stage = (s: (typeof STAGE_ORDER)[number]) => slot.stages[s] ?? OPEN_DAY;
    const e = evalPart(
      {
        partFrom: slot.window[0],
        partTo: slot.window[1],
        ghostFrom: Math.min(...STAGE_ORDER.map(stage)),
        endDay: slot.end.day,
        permitDay: Math.min(...STAGE_ORDER.filter((s) => TINT_GROUP[s] === 'permit').map(stage)),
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

const first = (fields: Partial<NewBuilding>) => building('b1', ['L'], fields);
const second = (fields: Partial<NewBuilding>) => building('b2', ['L'], fields);
const torn = demolition('d1', ['L'], { issued: '2014-01-01', completed: '2014-06-01' });

describe('a lot through more than one building', () => {
  it('ends a delivered building at a later demolition, before the next one (Critical 1)', () => {
    const b1 = first({ issued: '2005-02-01', workBegan: '2005-03-01', delivered: '2007-01-01' });
    const b2 = second({ issued: '2014-09-01', workBegan: '2015-01-01', delivered: '2017-01-01' });
    const h = plan([b1, torn, b2], [{ id: 'L' }]);
    const one = buildingPlan(h, 'b1');
    expect(one.drawnUntil).toBe(day('2014-06-01'));
    expect(one.slots.at(-1)!.window[1]).toBe(day('2014-06-01'));
    expect(buildingPlan(h, 'b2').shared).toBe(false);
    expect(
      [day('2014-05-31'), day('2014-06-01'), day('2014-06-02')].map((d) => flatAt(h, 'L', d))
    ).toEqual([[LOT_LOOK.demolition], [LOT_LOOK.cleared], [LOT_LOOK.cleared]]);
    expect(flatAt(h, 'L', day('2015-01-01'))).toEqual([]);
    // Ruling of 17 December 2026: the tape of a demolition that ends b1 shows round it.
    expect(flatAt(h, 'L', day('2014-01-01'))).toEqual([LOT_LOOK.demolition]);
    expect(flatAt(h, 'L', day('2013-12-31'))).toEqual([]);

    const alone = plan([b1, torn], [{ id: 'L' }]);
    expect(buildingPlan(alone, 'b1').drawnUntil).toBe(day('2014-06-01'));
    expect(flatAt(alone, 'L', day('2026-01-01'))).toEqual([LOT_LOOK.cleared]);

    const tiled = plan(
      [b1, torn, second({ workBegan: '2015-01-01', delivered: '2017-01-01' })],
      [{ id: 'L', tile: true }]
    );
    expect(buildingPlan(tiled, 'b1').drawnUntil).toBe(day('2014-06-01'));
    expect(buildingPlan(tiled, 'b2').drawnUntil).toBe(day('2017-04-01'));
    expect(tiled.lots.get('L')!.hide).toEqual([
      { parcelId: 'L', day: R, until: day('2017-04-01') }
    ]);
  });

  it('keeps a demolition dated after the start out from under the new building (Critical 2)', () => {
    const b = first({ workBegan: '2016-01-01', delivered: '2018-01-01', project: 'p' });
    const d = demolition('d1', ['L'], {
      project: 'p',
      issued: '2016-02-01',
      completed: '2016-06-01'
    });
    const h = plan([b, d], [{ id: 'L' }]);
    for (const at of [day('2016-02-01'), day('2016-06-01'), day('2016-06-02'), day('2020-01-01')])
      expect(flatAt(h, 'L', at)).toEqual([]);
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(OPEN_DAY);
  });

  it('keeps a demolition issued before the completion and done after it from ending the building', () => {
    const b = first({ workBegan: '2016-01-01', delivered: '2018-01-01', project: 'p' });
    const d = demolition('d1', ['L'], {
      project: 'p',
      issued: '2017-06-01',
      completed: '2018-06-01'
    });
    const h = plan([b, d], [{ id: 'L' }]);
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(OPEN_DAY);
    expect(flatAt(h, 'L', day('2019-01-01'))).toEqual([]);
  });

  it('shows the old tile building until the clearing, before a new one that ends after the survey', () => {
    const d = demolition('d1', ['L'], { issued: '2021-06-01', completed: '2022-01-01' });
    const b = first({ workBegan: '2022-06-01', delivered: '2024-01-01' });
    const h = plan([d, b], [{ id: 'L', tile: true }]);
    expect(h.lots.get('L')!.hide).toEqual([{ parcelId: 'L', day: day('2022-01-01') }]);
    expect(flatAt(h, 'L', day('2022-03-01'))).toEqual([LOT_LOOK.cleared]);
  });

  it('keeps the tile hidden while another building of the lot still stands', () => {
    const things = [
      building('o', ['L'], { workBegan: '2008-01-01', delivered: '2009-01-01' }),
      building('x', ['L'], { workBegan: '2008-06-01', delivered: '2012-01-01' }),
      demolition('d1', ['L'], { issued: '2011-01-01', completed: '2016-01-01' })
    ];
    const h = plan(things, [{ id: 'L', tile: true }]);
    expect(buildingPlan(h, 'o').drawnUntil).toBe(day('2016-01-01'));
    expect(buildingPlan(h, 'x').drawnUntil).toBe(day('2016-01-01'));
    expect(hiddenAt(h, 'L', day('2014-01-01'))).toBe(true);
    expect(hiddenAt(h, 'L', day('2016-01-01'))).toBe(false);
  });

  it('lets buildings that hand over together on a lot leave together, across lots', () => {
    const things = [
      building('x', ['A', 'B'], { workBegan: '2008-06-01', delivered: '2012-01-01' }),
      building('y', ['A'], { workBegan: '2009-01-01', delivered: '2010-01-01' }),
      building('o', ['B'], { workBegan: '2008-01-01', delivered: '2009-01-01' }),
      demolition('d1', ['B'], { issued: '2011-01-01', completed: '2016-01-01' })
    ];
    const lots = [
      { id: 'A', tile: true },
      { id: 'B', tile: true }
    ];
    const h = plan(things, lots);
    expect(buildingPlan(h, 'x').drawnUntil).toBe(day('2016-01-01'));
    expect(buildingPlan(h, 'y').drawnUntil).toBe(day('2016-01-01'));
    expect(h.lots.get('A')!.hide).toEqual([{ parcelId: 'A', day: R, until: day('2016-01-01') }]);
  });

  it('shows the tile building only after the last building is demolished, with nothing next (Important 3)', () => {
    const b1 = first({ workBegan: '2005-03-01', delivered: '2007-01-01' });
    const h = plan([b1, torn], [{ id: 'L', tile: true }]);
    expect(h.lots.get('L')!.hide).toEqual([{ parcelId: 'L', day: R, until: day('2014-06-01') }]);
    expect(h.lots.get('L')!.panelNote).toBe('next-not-recorded');
    for (const at of [day('2007-01-01'), day('2010-01-01'), day('2014-05-31')]) {
      expect(hiddenAt(h, 'L', at)).toBe(true);
      expect(drawnOn(buildingPlan(h, 'b1'), at)).toBe(true);
    }
    expect(hiddenAt(h, 'L', day('2014-06-01'))).toBe(false);
  });

  it('shows the tile building after two demolitions or a permit that never began (Important 4)', () => {
    const twice = plan(
      [
        demolition('d1', ['L'], { issued: '2008-01-01', completed: '2008-06-01' }),
        demolition('d2', ['L'], { issued: '2012-01-01', completed: '2012-06-01' })
      ],
      [{ id: 'L', tile: true }]
    );
    expect(twice.lots.get('L')!.hide).toEqual([
      { parcelId: 'L', day: R, until: day('2012-06-01') }
    ]);
    expect(flatAt(twice, 'L', day('2010-01-01'))).toEqual([LOT_LOOK.cleared]);
    expect(flatAt(twice, 'L', day('2012-06-01'))).toEqual([]);

    const stale = plan(
      [
        first({ issued: '2006-01-01' }),
        demolition('d1', ['L'], { issued: '2009-06-01', completed: '2010-01-01' })
      ],
      [{ id: 'L', tile: true }]
    );
    expect(stale.lots.get('L')!.hide).toEqual([
      { parcelId: 'L', day: R, until: day('2010-01-01') }
    ]);
    expect(stale.lots.get('L')!.panelNote).toBe('next-not-recorded');
  });

  it('leaves the tile building standing under the unknown-next mark (Important 5)', () => {
    const h = plan(
      [demolition('d1', ['L'], { issued: '2008-01-01', completed: '2008-06-01' })],
      [{ id: 'L', tile: true }]
    );
    const done = day('2008-06-01');
    expect([done - 1, done, done + 1].map((d) => hiddenAt(h, 'L', d))).toEqual([
      true,
      false,
      false
    ]);
    const marks = h.lots.get('L')!.looks.filter((l) => l.kind === LOT_LOOK.mark && l.from === done);
    expect(marks).toEqual([
      expect.objectContaining({ to: done + 180, markOf: LOT_LOOK.demolition })
    ]);
  });

  it('agrees on one hand-over for a building beside a shared one (Important 8)', () => {
    const things = [
      building('b0', ['L2'], { workBegan: '2005-03-01', delivered: '2006-06-01' }),
      building('b3', ['L1'], { workBegan: '2006-06-01', delivered: '2008-01-01' }),
      building('b2', ['L1', 'L2'], { workBegan: '2008-01-01', delivered: '2010-01-01' })
    ];
    const lots = [
      { id: 'L1', tile: true },
      { id: 'L2', tile: true }
    ];
    const h = plan(things, lots);
    expect(buildingPlan(h, 'b2').shared).toBe(true);
    const b3 = buildingPlan(h, 'b3');
    expect(b3.drawnUntil).toBe(day('2008-01-01') + 90);
    expect(h.lots.get('L1')!.hide).toEqual([{ parcelId: 'L1', day: R, until: b3.drawnUntil }]);
    expect(h.lots.get('L2')!.hide.some((e) => e.day <= day('2009-01-01'))).toBe(true);

    const later = plan(
      [
        things[0],
        things[1],
        demolition('d3', ['L1'], { issued: '2011-06-01', completed: '2012-06-01' }),
        building('b2', ['L1', 'L2'], { workBegan: '2015-01-01', delivered: '2016-01-01' })
      ],
      lots
    );
    expect(buildingPlan(later, 'b3').drawnUntil).toBe(day('2012-06-01'));
    expect(hiddenAt(later, 'L1', day('2012-06-01'))).toBe(false);
    expect(hiddenAt(later, 'L1', day('2020-01-01'))).toBe(false);
  });

  it('takes the earlier of the start and the completion as the arrival (Important 9)', () => {
    const h = plan([first({ delivered: '2012-01-01', workBegan: '2012-06-01' })], [{ id: 'L' }]);
    expect(buildingPlan(h, 'b1').arrival).toBe(day('2012-01-01'));
    expect(flatAt(h, 'L', day('2011-12-31'))).toEqual([LOT_LOOK.before]);
    expect(flatAt(h, 'L', day('2012-01-01'))).toEqual([]);
  });

  it('counts an image clearing between two buildings as a removal for sharing', () => {
    const b1 = first({ workBegan: '2005-03-01', delivered: '2007-01-01' });
    const b2 = second({ workBegan: '2012-01-01', delivered: '2013-01-01' });
    const facts: LotFacts[] = [{ lot: 'L', oldBuildingGone: { day: '2010-01-01' } }];
    const h = plan([b1, b2], [{ id: 'L' }], facts);
    expect(buildingPlan(h, 'b2').shared).toBe(false);
    // A lot fact never ends a building (ruling): b1 stands until b2 arrives.
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(day('2012-01-01'));
    expect(buildingPlan(plan([b1, b2], [{ id: 'L' }]), 'b2').shared).toBe(true);
  });

  it('does not hide a lot under a building that shares another of its lots', () => {
    const h = plan(
      [
        building('b0', ['L2'], { workBegan: '2005-03-01', delivered: '2006-06-01' }),
        building('b2', ['L1', 'L2'], { workBegan: '2015-01-01', delivered: '2016-01-01' })
      ],
      [
        { id: 'L1', tile: true },
        { id: 'L2', tile: true }
      ]
    );
    expect(buildingPlan(h, 'b2').shared).toBe(true);
    expect(h.lots.get('L1')!.hide).toEqual([]);
  });
});

describe('starts and stalls', () => {
  it('starts at a stated ground-break and keeps the pause after it (Important 6)', () => {
    const b = first({
      issued: '2015-01-01',
      documents: [
        { stated: 'ground-broken', by: { day: '2016-01-01' } },
        { stated: 'paused', by: { day: '2017-01-01' } }
      ]
    });
    const start = startOf(b, null);
    expect(start).toEqual({
      day: day('2016-01-01'),
      by: 'document',
      recorded: { day: '2016-01-01' }
    });
    expect(stallsOf(b, start, null)).toEqual([{ from: day('2017-01-01'), to: OPEN_DAY }]);
    const seenLater: NewBuilding = {
      ...b,
      images: [{ event: 'work-seen', after: null, by: { day: '2018-06-01' } }]
    };
    expect(startOf(seenLater, null)?.day).toBe(day('2016-01-01'));
    expect(stallsOf(seenLater, startOf(seenLater, null), null)).toHaveLength(1);
    // Before the lot's clearing a stated ground-break is demolition work, as images are.
    expect(startOf(b, day('2016-06-01'))).toBeNull();
  });

  it('moves the second slot by the pause after the floors began only (Important 7)', () => {
    const b = first({
      stories: 10,
      imageRead: true,
      delivered: '2020-01-01',
      images: [
        { event: 'work-seen', after: null, by: { day: '2016-01-01' } },
        { event: 'work-stopped', after: null, by: { day: '2017-01-01' } },
        { event: 'work-resumed', after: null, by: { day: '2018-01-01' } },
        { event: 'structure-seen', after: null, by: { day: '2018-06-01' } }
      ]
    });
    const h = plan([b], [{ id: 'L' }]);
    const p = buildingPlan(h, 'b1');
    expect(p.slots).toHaveLength(2);
    expect(p.slots[1].stages.construction).toBe(day('2018-06-01'));
    for (const at of [day('2019-05-01'), day('2019-12-31')])
      expect(drawnAt(p, at, 10).floors).toBe(floorsDrawn(b, at, p.start!, p.stalled));
  });

  it('makes no stall of a stop and a resumption on the same day (Important 10)', () => {
    const b = first({
      workBegan: '2016-01-01',
      delivered: '2019-01-01',
      documents: [
        { stated: 'paused', by: { day: '2017-01-01' } },
        { stated: 'resumed', by: { day: '2017-01-01' } }
      ]
    });
    expect(stallsOf(b, startOf(b, null), null)).toEqual([]);
    expect(buildingPlan(plan([b], [{ id: 'L' }]), 'b1').slots).toHaveLength(1);
  });

  it('keeps a stall with a stated ending drawn', () => {
    const b = first({
      workBegan: '2016-01-01',
      ended: { how: 'expired', day: '2019-01-01' },
      documents: [{ stated: 'paused', by: { day: '2017-01-01' } }]
    });
    const h = plan([b], [{ id: 'L' }]);
    expect(buildingPlan(h, 'b1').stalled).toEqual([
      expect.objectContaining({ from: day('2017-01-01'), to: OPEN_DAY })
    ]);
    expect(flatAt(h, 'L', day('2020-01-01'))).toEqual([LOT_LOOK.stalledFloors, LOT_LOOK.unbuilt]);
  });
});

describe('small orders (the Minors)', () => {
  it('emits no hide range that ends at or before its start (Minor 1)', () => {
    const h = plan(
      [first({ workBegan: '2003-01-01', delivered: '2004-06-01' })],
      [{ id: 'L', tile: true }]
    );
    expect(h.lots.get('L')!.hide).toEqual([]);
  });

  it('counts a stated ground-break for a marked stop only on or after the clearing (Minor 3)', () => {
    const b = first({ documents: [{ stated: 'ground-broken', by: { day: '2015-01-01' } }] });
    expect(stopIsStall(b, day('2017-01-01'), true, day('2016-01-01'))).toBe(false);
    expect(stopIsStall(b, day('2017-01-01'), true, day('2014-01-01'))).toBe(true);
  });

  it('lets no image begin the work for a stop marked noWorkSeenBefore', () => {
    const b = first({ images: [{ event: 'work-seen', after: null, by: { day: '2016-01-01' } }] });
    expect(stopIsStall(b, day('2017-01-01'), false, null)).toBe(true);
    expect(stopIsStall(b, day('2017-01-01'), true, null)).toBe(false);
  });

  it('starts the second building after its own clearing, not the first one (Minor 4)', () => {
    const b1 = first({ workBegan: '2005-03-01', delivered: '2007-01-01' });
    const b2 = second({
      imageRead: true,
      images: [
        { event: 'work-seen', after: null, by: { day: '2011-01-01' } },
        { event: 'old-building-gone', after: null, by: { day: '2012-01-01' } },
        { event: 'work-seen', after: null, by: { day: '2013-01-01' } }
      ]
    });
    const facts: LotFacts[] = [{ lot: 'L', cleared: { day: '2006-01-01' } }];
    const h = plan([b1, b2], [{ id: 'L' }], facts);
    expect(buildingPlan(h, 'b2').start?.day).toBe(day('2013-01-01'));
  });

  it('keeps a dated ending of a oneBuilding group over an undated one (Minor 5)', () => {
    const a = building('a', ['L'], { oneBuilding: ['b'], ended: { how: 'expired', day: null } });
    const b = building('b', ['L'], {
      oneBuilding: ['a'],
      ended: { how: 'expired', day: '2018-01-01' }
    });
    expect(mergeOneBuilding([a, b], 'a').ended).toEqual({ how: 'expired', day: '2018-01-01' });
  });

  it('takes the tape away QUIET_DAYS after a demolition issued with nothing after (Minor 6)', () => {
    const h = plan([demolition('d1', ['L'], { issued: '2015-01-01' })], [{ id: 'L', tile: true }]);
    const tape = h.lots.get('L')!.looks.filter((l) => l.kind === LOT_LOOK.demolition);
    expect(tape).toEqual([
      expect.objectContaining({ from: day('2015-01-01'), to: day('2015-01-01') + QUIET_DAYS })
    ]);
  });
});

// Re-review 1's findings, on the reviewer's inputs, and the rulings of fix round 2.
describe('clearing images, chains of lots and unfinished buildings', () => {
  const marksOn = (h: HistoryPlan, lot: string) =>
    h.lots.get(lot)!.looks.filter((l) => l.kind === LOT_LOOK.mark);

  it('never ends a building at its own clearing image, even dated after it (new Critical 1)', () => {
    const b = first({
      workBegan: '2014-03-01',
      delivered: '2015-06-01',
      imageRead: true,
      images: [{ event: 'old-building-gone', after: null, by: { year: 2015 } }]
    });
    const h = plan([b], [{ id: 'L' }]);
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(OPEN_DAY);
    expect(flatAt(h, 'L', day('2016-06-01'))).toEqual([]);

    const facts: LotFacts[] = [{ lot: 'L', cleared: { year: 2015 } }];
    const tiled = plan(
      [first({ workBegan: '2014-03-01', delivered: '2015-06-01' })],
      [{ id: 'L', tile: true }],
      facts
    );
    expect(buildingPlan(tiled, 'b1').drawnUntil).toBe(day('2015-06-01') + 90);
    expect(tiled.lots.get('L')!.panelNote).not.toBe('next-not-recorded');
    expect(
      marksOn(tiled, 'L').filter((m) => m.markOf === LOT_LOOK.cleared && m.from > day('2015-06-01'))
    ).toEqual([]);
  });

  it("ends a building at another's clearing image only when its earlier image is after the delivery", () => {
    const b1 = first({ workBegan: '2008-01-01', delivered: '2010-01-01' });
    const gone = (after: string) =>
      second({
        workBegan: '2014-01-01',
        delivered: '2015-01-01',
        images: [{ event: 'old-building-gone', after: { day: after }, by: { day: '2013-01-01' } }]
      });
    expect(buildingPlan(plan([b1, gone('2012-01-01')], [{ id: 'L' }]), 'b1').drawnUntil).toBe(
      day('2013-01-01')
    );
    expect(buildingPlan(plan([b1, gone('2009-06-01')], [{ id: 'L' }]), 'b1').drawnUntil).toBe(
      day('2014-01-01')
    );
  });

  it('keeps a building on a chain of lots until every one of its tile lots hands over (new Important 1)', () => {
    const things = [
      building('b1', ['A', 'B'], { workBegan: '2007-01-01', delivered: '2009-01-01' }),
      building('b2', ['B', 'C'], { workBegan: '2007-06-01', delivered: '2012-01-01' }),
      building('b3', ['C'], { workBegan: '2007-03-01', delivered: '2024-01-01' })
    ];
    const h = plan(things, [
      { id: 'A', tile: true },
      { id: 'B', tile: true },
      { id: 'C', tile: true }
    ]);
    expect(buildingPlan(h, 'b2').drawnUntil).toBe(OPEN_DAY);
    // b1 hands over with b2 on B, so it stays too, and the tiles on A and B stay hidden.
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(OPEN_DAY);
    for (const lot of ['A', 'B', 'C']) expect(hiddenAt(h, lot, day('2015-01-01'))).toBe(true);
    expect(drawnOn(buildingPlan(h, 'b2'), day('2015-01-01'))).toBe(true);
  });

  it("keeps an unfinished building's start when a later removal follows it (new Important 2)", () => {
    const b = first({
      imageRead: true,
      images: [
        { event: 'work-seen', after: null, by: { day: '2016-03-01' } },
        { event: 'work-stopped', after: null, by: { day: '2017-06-01' } }
      ]
    });
    const h = plan(
      [
        demolition('d0', ['L'], { completed: '2015-01-01' }),
        b,
        demolition('d9', ['L'], { completed: '2019-01-01' })
      ],
      [{ id: 'L' }]
    );
    const p = buildingPlan(h, 'b1');
    expect(p.start?.day).toBe(day('2016-03-01'));
    expect(p.stalled).toEqual([expect.objectContaining({ from: day('2017-06-01'), to: OPEN_DAY })]);
  });

  it('ends a building at a demolition issued on its delivery day and completed later (new Minor 1)', () => {
    const h = plan(
      [
        first({ workBegan: '2008-01-01', delivered: '2010-05-01' }),
        demolition('d1', ['L'], { issued: '2010-05-01', completed: '2012-05-01' })
      ],
      [{ id: 'L' }]
    );
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(day('2012-05-01'));
    expect(flatAt(h, 'L', day('2011-01-01'))).toEqual([LOT_LOOK.demolition]);
  });

  it('shows the tape round a standing building it ends, without a tile too (new Minor 2)', () => {
    const h = plan(
      [first({ workBegan: '2005-03-01', delivered: '2007-01-01' }), torn],
      [{ id: 'L' }]
    );
    expect(
      [day('2013-12-31'), day('2014-01-01'), day('2014-06-01')].map((d) => flatAt(h, 'L', d))
    ).toEqual([[], [LOT_LOOK.demolition], [LOT_LOOK.cleared]]);
  });

  it('draws no unknown-next mark where a shared building follows (new Minor 3)', () => {
    const lots = [
      { id: 'L1', tile: true },
      { id: 'L2', tile: true }
    ];
    const h = plan(
      [
        building('b0', ['L2'], { workBegan: '2005-03-01', delivered: '2006-06-01' }),
        building('b3', ['L1'], { workBegan: '2006-06-01', delivered: '2008-01-01' }),
        demolition('d3', ['L1'], { issued: '2011-06-01', completed: '2012-06-01' }),
        building('b2', ['L1', 'L2'], { workBegan: '2015-01-01', delivered: '2016-01-01' })
      ],
      lots
    );
    expect(buildingPlan(h, 'b2').shared).toBe(true);
    expect(marksOn(h, 'L1').filter((m) => m.from === day('2012-06-01'))).toEqual([]);
  });

  it("ends an unfinished building when another project's building arrives on its lot", () => {
    const b1 = first({
      project: 'p1',
      workBegan: '2009-01-01',
      documents: [{ stated: 'paused', by: { day: '2010-01-01' } }]
    });
    const b2 = second({
      project: 'p2',
      workBegan: '2015-01-01',
      documents: [{ stated: 'paused', by: { day: '2016-01-01' } }]
    });
    const d = demolition('d1', ['L'], { completed: '2014-06-01' });
    const h = plan([b1, d, b2], [{ id: 'L' }]);
    const one = buildingPlan(h, 'b1');
    expect(one.drawnUntil).toBe(day('2015-01-01'));
    expect(one.stalled).toEqual([
      expect.objectContaining({ from: day('2010-01-01'), to: day('2015-01-01') })
    ]);
    const stalledAt = (at: Day) =>
      h.lots
        .get('L')!
        .looks.filter(
          (l) =>
            (l.kind === LOT_LOOK.stalledFloors || l.kind === LOT_LOOK.slab) &&
            at >= l.from &&
            at < l.to
        );
    expect(stalledAt(day('2017-01-01'))).toHaveLength(1);

    // An event of its own after that day keeps it; so does a building of its own project.
    const resumed: NewBuilding = {
      ...b1,
      documents: [...b1.documents, { stated: 'resumed', by: { day: '2016-06-01' } }]
    };
    expect(buildingPlan(plan([resumed, d, b2], [{ id: 'L' }]), 'b1').drawnUntil).toBe(OPEN_DAY);
    const sameProject = { ...b2, project: 'p1' };
    expect(buildingPlan(plan([b1, d, sameProject], [{ id: 'L' }]), 'b1').drawnUntil).toBe(OPEN_DAY);
  });

  // Found by the rules read apart (fixtures/oracle.ts) and decided from the rulings.
  it('takes a tape followed only by more issues away QUIET_DAYS after the last issue', () => {
    const h = plan(
      [
        demolition('d1', ['L'], { issued: '2015-01-01' }),
        demolition('d2', ['L'], { issued: '2016-01-01' })
      ],
      [{ id: 'L' }]
    );
    const tape = h.lots.get('L')!.looks.filter((l) => l.kind === LOT_LOOK.demolition);
    expect(tape).toEqual([
      expect.objectContaining({ from: day('2015-01-01'), to: day('2016-01-01') + QUIET_DAYS })
    ]);
  });

  // Fix round 3: re-review 2's findings, on the reviewer's inputs.
  it("clears an unfinished building's lot at its project's earliest demolition (Important A)", () => {
    const site = first({
      project: 'p',
      imageRead: true,
      images: [
        { event: 'work-seen', after: null, by: { day: '2016-03-01' } },
        { event: 'work-stopped', after: null, by: { day: '2017-06-01' } }
      ]
    });
    const d0 = demolition('d0', ['L'], {
      project: 'p',
      issued: '2014-01-01',
      completed: '2015-01-01'
    });
    const d1 = demolition('d1', ['L'], {
      project: 'p',
      issued: '2015-06-01',
      completed: '2016-09-01'
    });
    const p = buildingPlan(plan([d0, site, d1], [{ id: 'L' }]), 'b1');
    expect(p.start?.day).toBe(day('2016-03-01'));
    expect(p.stalled).toEqual([expect.objectContaining({ from: day('2017-06-01'), to: OPEN_DAY })]);

    // With one demolition, work seen before it completed is demolition work: cleared, not stalled.
    const h = plan([site, d1], [{ id: 'L' }]);
    expect(buildingPlan(h, 'b1').start).toBeNull();
    expect(buildingPlan(h, 'b1').stalled).toEqual([]);
    expect(flatAt(h, 'L', day('2017-07-01'))).toEqual([LOT_LOOK.cleared]);
  });

  it("takes a building's own clearing image as no later than its first structure seen (Minor B)", () => {
    const b = first({
      imageRead: true,
      authorised: '2014-02-01',
      delivered: '2018-06-01',
      images: [
        { event: 'work-seen', after: null, by: { day: '2014-10-15' } },
        { event: 'structure-seen', after: null, by: { day: '2015-06-15' } },
        { event: 'work-stopped', after: null, by: { day: '2016-03-15' } },
        { event: 'work-resumed', after: null, by: { day: '2017-03-15' } },
        { event: 'old-building-gone', after: { month: '2014-06' }, by: { month: '2018-08' } }
      ]
    });
    const p = buildingPlan(plan([b], [{ id: 'L' }]), 'b1');
    expect(p.start).toEqual(expect.objectContaining({ day: day('2015-06-15'), by: 'images' }));
    expect(p.stalled).toEqual([
      expect.objectContaining({ from: day('2016-03-15'), to: day('2017-03-15') })
    ]);
  });

  it('ends an unfinished building at a shared arrival and lets the tile stand (Minor C)', () => {
    const lots = [
      { id: 'A', tile: true },
      { id: 'B', tile: true }
    ];
    const b0 = building('b0', ['B'], { workBegan: '2005-06-01', delivered: '2006-06-01' });
    const b1 = building('b1', ['A'], {
      project: 'p',
      workBegan: '2009-01-01',
      documents: [{ stated: 'paused', by: { day: '2010-01-01' } }]
    });
    const b2 = building('b2', ['A', 'B'], {
      project: 'q',
      workBegan: '2015-01-01',
      delivered: '2017-01-01'
    });
    const d = demolition('d1', ['A'], { completed: '2008-06-01' });
    const h = plan([d, b1, b0, b2], lots);
    expect(buildingPlan(h, 'b2').shared).toBe(true);
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(day('2015-01-01'));
    expect(buildingPlan(h, 'b1').stalled).toEqual([
      expect.objectContaining({ from: day('2010-01-01'), to: day('2015-01-01') })
    ]);
    expect(
      [day('2014-12-31'), day('2015-01-01'), day('2020-01-01')].map((t) => hiddenAt(h, 'A', t))
    ).toEqual([true, false, false]);

    // Standing on the survey day, so the tile is the old building; it stands again once it leaves.
    const later = plan(
      [
        b0,
        building('b1', ['A'], { project: 'p', workBegan: '2020-01-01' }),
        building('b2', ['A', 'B'], {
          project: 'q',
          workBegan: '2024-01-01',
          delivered: '2025-01-01'
        })
      ],
      lots
    );
    expect(buildingPlan(later, 'b1').drawnUntil).toBe(day('2024-01-01'));
    expect(
      [day('2023-06-01'), day('2024-01-01'), day('2026-01-01')].map((t) => hiddenAt(later, 'A', t))
    ).toEqual([true, false, false]);
  });

  it('lets the tile stand where only tape would show after an unfinished building leaves', () => {
    const h = plan(
      [
        building('b0', ['B'], { workBegan: '2005-06-01', delivered: '2006-06-01' }),
        building('b1', ['A'], { project: 'p', workBegan: '2010-01-01' }),
        demolition('d1', ['A'], { issued: '2023-06-01' }),
        building('b2', ['A', 'B'], {
          project: 'q',
          workBegan: '2024-01-01',
          delivered: '2025-01-01'
        })
      ],
      [
        { id: 'A', tile: true },
        { id: 'B', tile: true }
      ]
    );
    expect(buildingPlan(h, 'b1').drawnUntil).toBe(day('2024-01-01'));
    for (const t of [day('2024-02-01'), day('2026-01-01')]) expect(hiddenAt(h, 'A', t)).toBe(false);
  });

  it('lets a tile window that never opens end no look', () => {
    const h = plan(
      [
        first({ workBegan: '2003-01-01', delivered: '2006-05-16' }),
        demolition('d1', ['L'], { issued: '2006-06-01', completed: '2006-07-04' }),
        second({ workBegan: '2022-11-26', delivered: '2024-08-19' })
      ],
      [{ id: 'L', tile: true }]
    );
    expect(flatAt(h, 'L', day('2006-08-01'))).toEqual([LOT_LOOK.cleared]);
    expect(hiddenAt(h, 'L', day('2006-08-01'))).toBe(true);
  });

  it("counts every permit's events of a oneBuilding group for staying on", () => {
    const b0 = building('b0', ['L'], {
      project: 'p',
      issued: '2005-06-01',
      workBegan: '2006-01-01',
      oneBuilding: ['b0x']
    });
    const b0x = building('b0x', ['L'], { project: 'p', oneBuilding: ['b0'], issued: '2016-01-01' });
    const b1 = building('b1', ['L'], {
      project: 'q',
      workBegan: '2013-01-01',
      delivered: '2014-01-01'
    });
    expect(buildingPlan(plan([b0, b0x, b1], [{ id: 'L' }]), 'b0').drawnUntil).toBe(OPEN_DAY);
    const alone = { ...b0, oneBuilding: undefined };
    expect(buildingPlan(plan([alone, b1], [{ id: 'L' }]), 'b0').drawnUntil).toBe(day('2013-01-01'));
  });
});
