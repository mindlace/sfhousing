import { describe, expect, it } from 'vitest';
import hand from './fixtures/hand.json';
import { dayOfText, type Day } from './days';
import { parseHistoryFile, type NewBuilding } from './file';
import { MARK_HOLD_DAYS, TAG_DAYS, startOf, stallsOf } from './phases';
import { isShared, lotContexts, planHistory, type LotPlan } from './lots';
import { LOT_LOOK, SHARED_BUILDING_MARK, type LotLookKind } from '$lib/map/types';
import { COMPLETE_HOLD_DAYS } from '$lib/map/timelapse/constants';
import { building as permit, demolition as demolish, historyFile } from './fixtures/build-file';
import { OPEN_DAY } from '$lib/timelapse/time';

// Each test reads the hand-built file's lot for its rule (docs/dev/history-page.md) and looks at
// the day before, the day of and the day after each change.

const file = parseHistoryFile(hand);
const contexts = lotContexts(file);
const history = planHistory(file);
const day = (text: string): Day => dayOfText(text);
const around = (d: Day): [Day, Day, Day] => [d - 1, d, d + 1];
const RULER_START = day('2005-01-01');

function building(id: string): NewBuilding {
  const p = file.record.projects.find((q) => q.id === id)!;
  return p.things.find((t): t is NewBuilding => t.kind === 'building')!;
}
const lotPlan = (lot: string): LotPlan => history.lots.get(lot)!;

/** The flat or stalled looks (not marks) of a lot shown on a day. */
const looksAt = (lot: string, at: Day, plan: LotPlan = lotPlan(lot)): LotLookKind[] =>
  plan.looks
    .filter((l) => l.kind !== LOT_LOOK.mark && at >= l.from && at < l.to)
    .map((l) => l.kind)
    .sort();
/** The looks the marks shown on a day stand for. */
const marksAt = (lot: string, at: Day): (LotLookKind | typeof SHARED_BUILDING_MARK)[] =>
  lotPlan(lot)
    .looks.filter((l) => l.kind === LOT_LOOK.mark && at >= l.from && at < l.to)
    .map((l) => l.markOf!)
    .sort();
const hiddenAt = (lot: string, at: Day): boolean =>
  lotPlan(lot).hide.some((h) => at >= h.day && (h.until === undefined || at < h.until));

const { before, demolition, cleared, slab, stalledFloors, unbuilt } = LOT_LOOK;

describe('looks of a lot', () => {
  it('keeps a lot cleared when every stop says noWorkSeenBefore', () => {
    expect(contexts.get('3512012')!.clearedOn).toBe(day('2014-06-15'));
    expect(around(day('2014-06-15')).map((d) => looksAt('3512012', d))).toEqual([
      [before],
      [cleared],
      [cleared]
    ]);
    for (const d of [...around(day('2016-06-20')), day(file.record.recordDate)]) {
      expect(looksAt('3512012', d)).toEqual([cleared]);
      expect(marksAt('3512012', d)).toEqual([cleared]);
    }
    expect(history.buildings.find((p) => p.project === 'cleared-no-work')!.stalled).toEqual([]);
  });

  it('counts work seen before the clearing as demolition work', () => {
    const b = building('demolition-work-before-clearing');
    const clearing = contexts.get('3512018')!.clearedOn;
    expect(clearing).toBe(day('2018-06-15'));
    expect(startOf(b, null)?.day).toBe(day('2016-06-20'));
    expect(startOf(b, clearing)).toBeNull();
    expect(stallsOf(b, startOf(b, clearing), clearing)).toEqual([]);
    expect(around(day('2018-06-15')).map((d) => looksAt('3512018', d))).toEqual([
      [before],
      [cleared],
      [cleared]
    ]);
    for (const d of around(day('2020-06-20'))) expect(looksAt('3512018', d)).toEqual([cleared]);
  });

  it("draws tape from the demolition's issue to its completion, then sand until the new start", () => {
    const lot = '3513001';
    expect(around(day('2014-03-10')).map((d) => looksAt(lot, d))).toEqual([
      [before],
      [demolition],
      [demolition]
    ]);
    expect(around(day('2015-01-20')).map((d) => looksAt(lot, d))).toEqual([
      [demolition],
      [cleared],
      [cleared]
    ]);
    expect(around(day('2016-02-01')).map((d) => looksAt(lot, d))).toEqual([[cleared], [], []]);
    expect(around(day('2015-01-20')).map((d) => marksAt(lot, d))).toEqual([
      [demolition],
      [cleared],
      [cleared]
    ]);
    expect(lotPlan(lot).panelNote).toBe('stood-not-recorded');
    expect(lotPlan(lot).hide).toEqual([]);
  });

  it('ends tape at the new start when the demolition never completed', () => {
    const lot = '3512020';
    expect(around(day('2014-05-05')).map((d) => looksAt(lot, d))).toEqual([
      [before],
      [demolition],
      [demolition]
    ]);
    expect(around(day('2016-04-04')).map((d) => looksAt(lot, d))).toEqual([[demolition], [], []]);
    expect(lotPlan(lot).looks.some((l) => l.kind === cleared)).toBe(false);
  });

  it('draws the before outline only while the tile building is hidden', () => {
    expect(looksAt('3512002', RULER_START)).toEqual([before]);
    expect(around(day('2015-03-02')).map((d) => looksAt('3512002', d))).toEqual([[before], [], []]);
    expect(around(day('2015-03-02')).map((d) => hiddenAt('3512002', d))).toEqual([
      true,
      true,
      true
    ]);
    // Where the tile building is the old one it stands, and no outline is drawn under it.
    expect(lotPlan('3512013').looks.some((l) => l.kind === before)).toBe(false);
    expect(around(day('2023-08-07')).map((d) => hiddenAt('3512013', d))).toEqual([
      false,
      true,
      true
    ]);
    expect(lotPlan('3512013').hide).toEqual([{ parcelId: '3512013', day: day('2023-08-07') }]);
  });

  it('shows the old tile building until the clearing when the new one is delivered after the survey', () => {
    const lot = '3512011';
    expect(lotPlan(lot).hide).toEqual([{ parcelId: lot, day: day('2023-11-20') }]);
    expect(around(day('2023-11-20')).map((d) => hiddenAt(lot, d))).toEqual([false, true, true]);
    expect(around(day('2023-06-05')).map((d) => looksAt(lot, d))).toEqual([
      [],
      [demolition],
      [demolition]
    ]);
    expect(around(day('2023-11-20')).map((d) => looksAt(lot, d))).toEqual([
      [demolition],
      [cleared],
      [cleared]
    ]);
    expect(around(day('2024-02-05')).map((d) => looksAt(lot, d))).toEqual([[cleared], [], []]);
    expect(lotPlan(lot).looks.some((l) => l.kind === before)).toBe(false);
    const plan = history.buildings.find((p) => p.project === 'short-certificates-city-at-permit')!;
    expect(plan.drawnUntil).toBe(OPEN_DAY);
  });

  it('hides the tile building until 90 days after delivery when it is the new one', () => {
    const lot = '3512002';
    const until = day('2016-11-30') + 90;
    expect(until).toBe(day('2017-02-28'));
    expect(lotPlan(lot).hide).toEqual([{ parcelId: lot, day: RULER_START, until }]);
    expect(around(until).map((d) => hiddenAt(lot, d))).toEqual([true, false, false]);
    const plan = history.buildings.find((p) => p.project === 'before-ended-by-start')!;
    expect(plan.drawnUntil).toBe(until);
    expect(plan.slots.at(-1)!.window[1]).toBe(until);
  });

  it("hides none of a two-lot building's lots when one is shared", () => {
    expect(isShared('3512016', contexts.get('3512016')!.things)).toBe(true);
    expect(isShared('3512015', contexts.get('3512015')!.things)).toBe(false);
    expect(contexts.get('3512016')!.shared).toBe(true);
    expect(lotPlan('3512016').hide).toEqual([]);
    expect(lotPlan('3512015').hide).toEqual([]);
    for (const d of around(day('2015-09-14'))) {
      expect(hiddenAt('3512015', d)).toBe(false);
      expect(hiddenAt('3512016', d)).toBe(false);
    }
    const plan = history.buildings.find((p) => p.project === 'two-lot-shared')!;
    expect(plan.shared).toBe(true);
    expect(plan.slots).toEqual([]);
  });

  it("marks a shared lot's building from start to 90 days after delivery", () => {
    const marks = lotPlan('3512016').looks.filter(
      (l) => l.kind === LOT_LOOK.mark && l.project === 'two-lot-shared'
    );
    expect(marks).toEqual([
      expect.objectContaining({ from: day('2015-09-14'), to: day('2018-06-25') + 90 })
    ]);
    expect(day('2018-06-25') + 90).toBe(day('2018-09-23'));
    const shown = (d: Day) => marksAt('3512016', d).length;
    expect(around(day('2015-09-14')).map(shown)).toEqual([0, 1, 1]);
    expect(around(day('2018-09-23')).map(shown)).toEqual([1, 0, 0]);
    expect(lotPlan('3512015').looks.filter((l) => l.project === 'two-lot-shared')).toEqual([]);
    expect(lotPlan('3512016').panelNote).toBe('shared');
  });

  it("gives a shared lot's building the map's mark of its own", () => {
    const marks = lotPlan('3512016').looks.filter((l) => l.project === 'two-lot-shared');
    expect(marks.map((l) => [l.kind, l.markOf])).toEqual([[LOT_LOOK.mark, SHARED_BUILDING_MARK]]);
  });

  it('shows a demolition mark then the tile building when nothing recorded came next', () => {
    const lot = '3512014';
    const done = day('2009-06-15');
    const until = done + MARK_HOLD_DAYS;
    expect(until).toBe(day('2009-12-12'));
    // Ruling of 17 December 2026: hidden until the completed day, then it stands, with the mark.
    expect(lotPlan(lot).hide).toEqual([{ parcelId: lot, day: RULER_START, until: done }]);
    expect(around(done).map((d) => hiddenAt(lot, d))).toEqual([true, false, false]);
    expect(around(done).map((d) => looksAt(lot, d))).toEqual([[demolition], [], []]);
    expect(around(done).map((d) => marksAt(lot, d))).toEqual([
      [demolition],
      [demolition],
      [demolition]
    ]);
    expect(around(until).map((d) => marksAt(lot, d))).toEqual([[demolition], [], []]);
    expect(lotPlan(lot).looks.some((l) => l.kind === cleared)).toBe(false);
    expect(lotPlan(lot).panelNote).toBe('next-not-recorded');

    // With no tile building the lot stays cleared.
    expect(lotPlan('3512021').hide).toEqual([]);
    expect(around(day('2012-10-01')).map((d) => looksAt('3512021', d))).toEqual([
      [demolition],
      [cleared],
      [cleared]
    ]);
    expect(lotPlan('3512021').looks.find((l) => l.kind === cleared)?.to).toBe(OPEN_DAY);
  });

  it('draws a stalled site on its lot: floors or a slab, the unbuilt outline and a mark', () => {
    expect(around(day('2017-01-30')).map((d) => looksAt('3512008', d))).toEqual([
      [],
      [stalledFloors, unbuilt],
      [stalledFloors, unbuilt]
    ]);
    expect(lotPlan('3512008').looks.find((l) => l.kind === stalledFloors)?.floors).toBe(5);
    expect(around(day('2018-02-28')).map((d) => looksAt('3512009', d))).toEqual([
      [],
      [slab, unbuilt],
      [slab, unbuilt]
    ]);
    expect(marksAt('3512009', day('2018-02-28'))).toEqual([slab]);
  });

  it("tags a listed alteration at the City's net on the City's day, and nothing at net 0", () => {
    const tags = lotPlan('3512011').looks.filter((l) => l.kind === LOT_LOOK.tag);
    expect(tags).toEqual([
      expect.objectContaining({
        from: day('2008-07-01'),
        to: day('2008-07-01') + TAG_DAYS,
        homes: 4
      }),
      expect.objectContaining({
        from: day('2010-07-12'),
        to: day('2010-07-12') + TAG_DAYS,
        homes: -1
      })
    ]);
    expect(lotPlan('3512015').looks.some((l) => l.kind === LOT_LOOK.tag)).toBe(false);
    expect(lotPlan('3512013').looks.filter((l) => l.kind === LOT_LOOK.tag)).toHaveLength(1);
    expect(lotPlan('3512001').looks.some((l) => l.kind === LOT_LOOK.tag)).toBe(false);
  });

  it('gives every look a project and every mark a kind the map takes', () => {
    for (const [lot, plan] of history.lots)
      for (const l of plan.looks) {
        expect(l.project, lot).not.toBe('');
        expect(l.from, lot).toBeLessThan(l.to);
        if (l.kind === LOT_LOOK.mark && l.markOf !== SHARED_BUILDING_MARK)
          expect(l.markOf, lot).toBeLessThanOrEqual(stalledFloors);
      }
  });
});

describe('a flat building (by the lot, or no shape) takes no tile building off its lots (R65)', () => {
  // Golden Gate Park: one permit of unknown shape on a lot whose tile buildings stand throughout.
  const flat = permit('permit:flat', ['L'], { workBegan: '2009-03-01', delivered: '2010-06-01' });
  const drawnOn = (h: ReturnType<typeof planHistory>, id: string, at: Day) =>
    h.buildings.find((b) => b.id === id)!.slots.some((s) => at >= s.window[0] && at < s.window[1]);
  const lookKinds = (lp: LotPlan, at: Day) =>
    lp.looks.filter((l) => at >= l.from && at < l.to).map((l) => l.markOf ?? l.kind);

  it('hides nothing, shows no before outline and hands nothing over, by the lot or with no shape', () => {
    for (const [noShape, byLot] of [
      [[], ['permit:flat']],
      [['permit:flat'], []]
    ]) {
      const h = planHistory(historyFile([flat], [{ id: 'L', tile: true }], [], noShape, byLot));
      const lp = h.lots.get('L')!;
      expect(lp.hide).toEqual([]);
      expect(lp.looks.some((l) => l.kind === before)).toBe(false);
      const plan = h.buildings[0];
      expect(plan.drawnUntil).toBe(OPEN_DAY);
      // Not drawn while the tile building stands; its mark shows, as a shared building's does.
      expect(drawnOn(h, 'permit:flat', day('2009-06-01'))).toBe(false);
      expect(drawnOn(h, 'permit:flat', day('2020-01-01'))).toBe(false);
      const arrival = day('2009-03-01');
      const until = day('2010-06-01') + COMPLETE_HOLD_DAYS;
      expect(around(arrival).map((d) => lookKinds(lp, d))).toEqual([
        [],
        [SHARED_BUILDING_MARK],
        [SHARED_BUILDING_MARK]
      ]);
      expect(around(until).map((d) => lookKinds(lp, d))).toEqual([[SHARED_BUILDING_MARK], [], []]);
    }
  });

  it('draws it as its footprint while a demolition after the survey hides the tile building', () => {
    const torn = demolish('demolition:d', ['L'], { issued: '2023-06-01', completed: '2023-09-01' });
    const later = permit('permit:later', ['L'], {
      workBegan: '2024-01-15',
      delivered: '2025-06-01'
    });
    const h = planHistory(
      historyFile([torn, later], [{ id: 'L', tile: true }], [], [], ['permit:later'])
    );
    const lp = h.lots.get('L')!;
    expect(lp.hide).toEqual([{ parcelId: 'L', day: day('2023-09-01') }]);
    expect(around(day('2024-01-15')).map((d) => looksAt('L', d, lp))).toEqual([[cleared], [], []]);
    expect(drawnOn(h, 'permit:later', day('2024-01-15'))).toBe(true);
    expect(drawnOn(h, 'permit:later', day('2026-01-01'))).toBe(true);
  });

  it('leaves a shaped building on the same lot to hide and hand over by itself', () => {
    const shaped = permit('permit:shaped', ['L'], {
      workBegan: '2010-01-01',
      delivered: '2012-01-01'
    });
    const beside = permit('permit:beside', ['L'], {
      workBegan: '2011-01-01',
      delivered: '2013-01-01'
    });
    const h = planHistory(
      historyFile([shaped, beside], [{ id: 'L', tile: true }], [], [], ['permit:beside'])
    );
    const handOver = day('2012-01-01') + COMPLETE_HOLD_DAYS;
    expect(h.lots.get('L')!.hide).toEqual([{ parcelId: 'L', day: RULER_START, until: handOver }]);
    const plans = new Map(h.buildings.map((b) => [b.id, b]));
    expect(plans.get('permit:shaped')!.drawnUntil).toBe(handOver);
    expect(plans.get('permit:beside')!.drawnUntil).toBe(OPEN_DAY);
    // The flat one is drawn only while the shaped one keeps the tile building hidden.
    expect(drawnOn(h, 'permit:beside', handOver - 1)).toBe(true);
    expect(drawnOn(h, 'permit:beside', handOver)).toBe(false);
  });
  it('keeps the tile building standing over a flat arrival after an unfinished building left', () => {
    // left: unfinished, ended on M by another's arrival; then the lot is bare until next arrives.
    const left = permit('permit:left', ['L', 'M'], { workBegan: '2010-01-01' });
    const other = permit('permit:other', ['M'], { workBegan: '2015-01-01' });
    const flatOne = permit('permit:flat', ['L'], { workBegan: '2017-01-01' });
    const next = permit('permit:next', ['L'], {
      workBegan: '2019-01-01',
      delivered: '2020-01-01'
    });
    const h = planHistory(
      historyFile(
        [left, other, flatOne, next],
        [{ id: 'L', tile: true }, { id: 'M' }],
        [],
        [],
        ['permit:flat']
      )
    );
    const hide = h.lots.get('L')!.hide;
    // Shown from the day left left to next's arrival: the flat one's arrival does not close it.
    expect(hide.map((e) => [e.day, e.until])).toEqual([
      [RULER_START, day('2015-01-01')],
      [day('2019-01-01'), day('2020-01-01') + COMPLETE_HOLD_DAYS]
    ]);
    expect(drawnOn(h, 'permit:flat', day('2018-01-01'))).toBe(false);
  });
});

describe('a large lot: one permit does not clear a park (R70)', () => {
  const removal = demolish('demolition:d', ['P'], {
    issued: '2012-01-10',
    completed: '2012-04-24'
  });
  const lookKinds = (plan: LotPlan, at: Day) =>
    plan.looks
      .filter((l) => l.kind !== LOT_LOOK.mark && at >= l.from && at < l.to)
      .map((l) => l.kind);
  const markKinds = (plan: LotPlan, at: Day) =>
    plan.looks
      .filter((l) => l.kind === LOT_LOOK.mark && at >= l.from && at < l.to)
      .map((l) => l.markOf);

  it('leaves the tile buildings up where no shaped building rises after or stands, with only the marks', () => {
    const park = permit('permit:hall', ['P'], { workBegan: '2009-03-01', delivered: '2010-06-01' });
    const plan = planHistory(
      historyFile([park, removal], [{ id: 'P', tile: true, large: true }], [], [], ['permit:hall'])
    ).lots.get('P')!;
    expect(plan.hide).toEqual([]);
    for (const at of ['2006-01-01', '2012-02-01', '2012-04-24', '2013-01-01', '2026-01-01'])
      expect(lookKinds(plan, day(at))).toEqual([]);
    // The marks keep the days the looks would have had: what stood before, then the tape.
    expect(markKinds(plan, day('2006-01-01'))).toEqual([before]);
    expect(markKinds(plan, day('2012-02-01'))).toEqual([demolition]);
    // The same demolition on a small lot still clears it.
    const small = planHistory(
      historyFile(
        [park, { ...removal, lots: ['Q'] }, { ...park, lots: ['Q'] }],
        [{ id: 'Q', tile: true }],
        [],
        [],
        ['permit:hall']
      )
    ).lots.get('Q')!;
    expect(small.hide.length).toBeGreaterThan(0);
  });

  it('clears it where a shaped building rises on it after the demolition', () => {
    const next = permit('permit:next', ['P'], { workBegan: '2013-01-01', delivered: '2014-06-01' });
    const plan = planHistory(
      historyFile([next, removal], [{ id: 'P', tile: true, large: true }])
    ).lots.get('P')!;
    expect(plan.hide).toEqual([
      { parcelId: 'P', day: RULER_START, until: day('2014-06-01') + COMPLETE_HOLD_DAYS }
    ]);
    expect(lookKinds(plan, day('2012-02-01'))).toEqual([demolition]);
    expect(lookKinds(plan, day('2012-06-01'))).toEqual([cleared]);
  });

  it('clears it where a shaped building stands there when the demolition ends it', () => {
    const stood = permit('permit:stood', ['P'], {
      workBegan: '2006-01-01',
      delivered: '2007-01-01'
    });
    const late = demolish('demolition:late', ['P'], {
      issued: '2015-06-01',
      completed: '2016-01-01'
    });
    const plan = planHistory(
      historyFile([stood, late], [{ id: 'P', tile: true, large: true }])
    ).lots.get('P')!;
    expect(plan.hide).toEqual([{ parcelId: 'P', day: RULER_START, until: day('2016-01-01') }]);
    expect(lookKinds(plan, day('2015-07-01'))).toEqual([demolition]);
  });
});

describe('a bare lot shows its tile building (R72)', () => {
  it('stands the tile building on a roofed lot with nothing drawn and no look (6572001)', () => {
    // g stands on A and B; a demolition on B ends it on both, and A would be bare.
    const g = permit('g', ['A', 'B'], { workBegan: '2015-01-01', delivered: '2024-01-01' });
    const d1 = demolish('d1', ['B'], { issued: '2024-06-01', completed: '2025-01-01' });
    const plan = planHistory(historyFile([g, d1], [{ id: 'A', tile: true }, { id: 'B' }]));
    const hide = plan.lots.get('A')!.hide;
    const hiddenOn = (at: Day) =>
      hide.some((h) => at >= h.day && (h.until === undefined || at < h.until));
    expect(hiddenOn(day('2020-01-01'))).toBe(true);
    expect(hiddenOn(day('2025-01-01'))).toBe(false);
    expect(hiddenOn(day('2026-01-01'))).toBe(false);
  });
});
