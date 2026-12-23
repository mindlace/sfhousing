import { describe, expect, it } from 'vitest';
import hand from './fixtures/hand.json';
import { dayOfText, type Day } from './days';
import { DYING_DAYS, OPEN_DAY } from '$lib/timelapse/time';
import { parseHistoryFile, ringOf, type HistoryFile } from './file';
import { CELL_M, historyFeed, type HistoryFeed } from './feed';
import { stalledDrawnOnce } from './feed-check';
import { planHistory, type HistoryPlan } from './lots';
import { building, demolition, historyFile } from './fixtures/build-file';
import { generator, makeCase } from './fixtures/random-lots';
import { FOOTPRINT_M } from '$lib/map/pack-timed';
import { normaliseRing } from '$lib/map/pack';
import { M_PER_DEG_LNG } from '$lib/plan/geometry';
import { validateTimedCell } from '$lib/map/timelapse/encode';
import { HISTORY_CELL_M } from '$lib/map/test/synthetic-history';
import {
  LOT_LOOK,
  SHARED_BUILDING_MARK,
  TYPOLOGY_ORDER,
  floorsTopM,
  validateLotLooks,
  type TimedPackedCell
} from '$lib/map/types';

// The page file into the map's input (docs/dev/history-page.md, "The map's input"), on the
// hand-built file and on seeded random lots. The plans decide every day; these tests hold that
// the feed carries them over as they are.

const file = parseHistoryFile(hand);
const plan = planHistory(file);
const feed = historyFeed(file);
const day = (text: string): Day => dayOfText(text);

interface SlotView {
  cell: TimedPackedCell;
  slot: number;
  parts: number[];
}

/** Every slot of a feed by its slot id. */
function slotsOf(f: HistoryFeed): Map<string, SlotView> {
  const out = new Map<string, SlotView>();
  for (const cell of f.update.cells)
    cell.slotProjectIds.forEach((id, slot) => {
      const parts: number[] = [];
      for (let k = 0; k < cell.partCount; k++) if (cell.partSlot[k] === slot) parts.push(k);
      out.set(id, { cell, slot, parts });
    });
  return out;
}
const slots = slotsOf(feed);

const buildingPlan = (id: string) => plan.buildings.find((p) => p.id === id)!;
const partWindow = (v: SlotView, k: number): [number, number] => [
  v.cell.partWindow[2 * k],
  v.cell.partWindow[2 * k + 1]
];
const ringAt = (v: SlotView, k: number): [number, number][] => {
  const ring: [number, number][] = [];
  for (let i = v.cell.startIndices[k]; i < v.cell.startIndices[k + 1]; i++)
    ring.push([v.cell.positions[2 * i], v.cell.positions[2 * i + 1]]);
  return ring;
};
/** The look records of a lot, in the feed's order. */
const looksOn = (lot: string) =>
  [...feed.looks.parcelId.keys()].filter((i) => feed.looks.parcelId[i] === lot);
const STAGE_COUNT = 7;

describe('the feed: slots', () => {
  it('packs one slot per drawn building and two for a resumed stall', () => {
    const want = new Map<string, string>();
    for (const b of plan.buildings)
      b.slots.forEach((_, i) => want.set(i === 0 ? b.id : `${b.id}#${i + 1}`, b.project));
    for (const o of plan.outlines)
      o.windows.forEach((_, i) => want.set(i === 0 ? o.thing : `${o.thing}#${i + 1}`, o.project));
    expect(new Map([...slots.keys()].map((id) => [id, feed.slotOf.get(id)]))).toEqual(want);

    // 30 Van Ness's stand-in: paused and resumed, so two slots, the second from the resumption,
    // its construction day later by the pause.
    const pair = buildingPlan('permit:201508030033');
    expect(pair.slots).toHaveLength(2);
    const first = slots.get('permit:201508030033')!;
    const second = slots.get('permit:201508030033#2')!;
    expect(partWindow(first, first.parts[0])).toEqual([pair.slots[0].window[0], day('2017-06-01')]);
    expect(partWindow(second, second.parts[0])).toEqual([day('2018-09-04'), pair.drawnUntil]);
    const construction = (v: SlotView) => v.cell.slotStages[STAGE_COUNT * v.slot + 5];
    expect(construction(second) - construction(first)).toBe(day('2018-09-04') - day('2017-06-01'));
    // The oneBuilding pair's other permit draws nothing of its own.
    expect(slots.has('permit:201507010034')).toBe(false);
    // A stall with no resumption: one slot, ending at the stall.
    const stalled = slots.get('permit:201412010006')!;
    expect([...slots.keys()].filter((id) => id.startsWith('permit:201412010006'))).toEqual([
      'permit:201412010006'
    ]);
    expect(partWindow(stalled, stalled.parts[0])[1]).toBe(day('2017-01-30'));
    // A shared lot's building has no slot, only its mark.
    expect(buildingPlan('permit:201504060032').shared).toBe(true);
    expect([...slots.keys()].some((id) => id.startsWith('permit:201504060032'))).toBe(false);
    // A Planning outline that left and came back: a slot for each window.
    const left = slots.get('case:2006-000101PRJ')!;
    expect(partWindow(left, left.parts[0])[1]).toBe(day('2009-01-31'));
    const back = slots.get('case:2006-000101PRJ#2')!;
    expect(partWindow(back, back.parts[0])).toEqual([day('2011-09-15'), day('2014-03-01')]);
  });

  it('gives every slot build days and no flags', () => {
    for (const cell of feed.update.cells) {
      expect(cell.slotBuildDays, cell.cellId).toBeDefined();
      for (const v of cell.slotBuildDays!) {
        expect(Number.isNaN(v)).toBe(false);
        expect(v).toBeGreaterThan(0);
      }
      expect([...cell.slotFlags!].every((f) => f === 0)).toBe(true);
    }
    const buildDays = (id: string) => {
      const v = slots.get(id)!;
      return v.cell.slotBuildDays![v.slot];
    };
    for (const b of plan.buildings)
      b.slots.forEach((s, i) =>
        expect(buildDays(i === 0 ? b.id : `${b.id}#${i + 1}`)).toBe(Math.fround(s.buildDays))
      );
  });

  it("uses the survey shape where the shapes say so and the generator's otherwise", () => {
    const check = (id: string, by: string) => {
      const shape = file.shapes.buildings[id];
      expect(shape.by).toBe(by);
      const anchor = file.shapes.lots[buildingPlan(id).lots[0]].anchor;
      const v = slots.get(id)!;
      expect(v.parts).toHaveLength(shape.parts.length);
      v.parts.forEach((k, i) => {
        expect(v.cell.partTopM[k]).toBe(Math.fround(shape.parts[i].topM));
        expect(ringAt(v, k)).toEqual(normaliseRing(ringOf(shape.parts[i].ring, anchor)));
      });
      expect(v.cell.parcelMeta[4 * v.slot + 2]).toBe(shape.stories);
      expect(v.cell.parcelMeta[4 * v.slot + 3]).toBe(TYPOLOGY_ORDER.indexOf(shape.typology));
    };
    check('permit:201501120003', 'survey');
    check('permit:201412010006', 'generator');
  });

  it('draws a shape by the lot as a footprint, and a oneBuilding group by its shaped permit', () => {
    // homes-city-only: the lot's ring, topM 0 in the file, drawn flat, never a box with height.
    const lot = slots.get('permit:200702050031')!;
    expect(file.shapes.buildings['permit:200702050031'].by).toBe('lot');
    expect(lot.parts.map((k) => lot.cell.partTopM[k])).toEqual([FOOTPRINT_M]);
    expect(lot.cell.parcelMeta[4 * lot.slot + 2]).toBe(0);
    // 30 Van Ness: the shape of the permit that has one, on both slots.
    const shape = file.shapes.buildings['permit:201508030033'];
    for (const id of ['permit:201508030033', 'permit:201508030033#2']) {
      const v = slots.get(id)!;
      expect(v.cell.partTopM[v.parts[0]]).toBe(Math.fround(shape.parts[0].topM));
    }
    // A building with no shape: its lots' rings, flat.
    const f = historyFile(
      [building('x', ['A'], { issued: '2016-01-04' })],
      [{ id: 'A' }],
      [],
      ['x']
    );
    const bare = slotsOf(historyFeed(f)).get('x')!;
    expect(bare.parts.map((k) => bare.cell.partTopM[k])).toEqual([FOOTPRINT_M]);
    expect(ringAt(bare, bare.parts[0])).toEqual(
      normaliseRing(ringOf(f.shapes.lots.A.ring, f.shapes.lots.A.anchor))
    );
  });

  it('draws no volume for a building known by its lot on a large lot, only its mark (R93)', () => {
    // Golden Gate Park: a permit whose only shape is the park's outline.
    const f = historyFile(
      [building('x', ['A'], { issued: '2016-01-04', workBegan: '2017-01-04' })],
      [{ id: 'A', large: true }],
      [],
      [],
      ['x']
    );
    const fed = historyFeed(f);
    expect([...slotsOf(fed).keys()]).toEqual([]);
    const l = fed.looks;
    const marks = [...l.kind.keys()].filter(
      (i) => l.kind[i] === LOT_LOOK.mark && l.markOf[i] === SHARED_BUILDING_MARK
    );
    // One unbroken mark (R96): from its permit, as its ghost would have shown, through its work.
    expect(marks.map((i) => [l.projectId[i], l.from[i], l.to[i]])).toEqual([
      ['x', day('2016-01-04'), Math.fround(OPEN_DAY)]
    ]);
  });

  it('marks a never-begun building on a large lot on the days its ghost would show (R96)', () => {
    // 645 5th St: filed and permitted, never begun, then withdrawn.
    const f = historyFile(
      [
        building('y', ['A'], {
          filed: '2015-03-02',
          issued: '2017-05-01',
          ended: { how: 'withdrawn', day: '2020-06-01' }
        })
      ],
      [{ id: 'A', large: true }],
      [],
      [],
      ['y']
    );
    const fed = historyFeed(f);
    expect([...slotsOf(fed).keys()]).toEqual([]);
    const l = fed.looks;
    const marks = [...l.kind.keys()].filter(
      (i) => l.kind[i] === LOT_LOOK.mark && l.markOf[i] === SHARED_BUILDING_MARK
    );
    expect(marks.map((i) => [l.projectId[i], l.from[i], l.to[i]])).toEqual([
      // Its ghost's dying look ends DYING_DAYS after the ending.
      ['y', day('2015-03-02'), day('2020-06-01') + DYING_DAYS]
    ]);
    // The same building on a small lot: its ghost runs from its filing and fades at its ending.
    const small = planHistory(
      historyFile(
        [
          building('y', ['A'], {
            filed: '2015-03-02',
            issued: '2017-05-01',
            ended: { how: 'withdrawn', day: '2020-06-01' }
          })
        ],
        [{ id: 'A' }],
        [],
        [],
        ['y']
      )
    );
    expect(small.buildings[0].slots.map((s) => [s.window[0], s.end])).toEqual([
      [day('2015-03-02'), { day: day('2020-06-01'), kind: 2 }]
    ]);
  });

  it('ends each building on its drawnUntil, with no dying look at a hand-over', () => {
    for (const b of plan.buildings)
      b.slots.forEach((s, i) => {
        const v = slots.get(i === 0 ? b.id : `${b.id}#${i + 1}`)!;
        for (const k of v.parts) expect(partWindow(v, k)).toEqual(s.window.map(Math.fround));
        // The last slot ends on drawnUntil, unless a stall with no resumption ended it first.
        const open = b.stalled.some((st) => st.to === b.drawnUntil);
        if (i === b.slots.length - 1 && !open) expect(s.window[1]).toBe(b.drawnUntil);
      });
    // before-ended-by-start: completed, then the tile building from delivery plus 90 days. The
    // part leaves on that day and the lot's hide entry ends on the same day; the slot's end is
    // completed, so it never takes the dying look.
    const v = slots.get('permit:201501120003')!;
    const handOver = day('2017-02-28');
    expect(partWindow(v, v.parts[0])[1]).toBe(handOver);
    expect(v.cell.slotEnd[2 * v.slot + 1]).toBe(1);
    expect(feed.update.demolish.filter((h) => h.parcelId === '3512002')).toEqual([
      { parcelId: '3512002', day: day('2005-01-01'), until: handOver }
    ]);
  });

  it('lays out a plan already made the same as its own, and uses it rather than planning again', () => {
    const f = parseHistoryFile(hand);
    const plan = planHistory(f);
    const given = historyFeed(f, plan);
    expect(given.update.cells.map((c) => [c.cellId, c.slotProjectIds])).toEqual(
      feed.update.cells.map((c) => [c.cellId, c.slotProjectIds])
    );
    expect(given.looks.kind).toEqual(feed.looks.kind);
    // A plan with no buildings lays out no slots: the plan given is the one used.
    const empty = historyFeed(f, { ...plan, buildings: [], outlines: [] });
    expect(empty.update.cells.flatMap((c) => c.slotProjectIds)).toEqual([]);
  });

  it('puts slots in 3 km cells by the anchor of their first lot, the same on every run', () => {
    expect(CELL_M).toBe(HISTORY_CELL_M);
    for (const cell of feed.update.cells) expect(cell.cellId).toMatch(/^h-?\d+_-?\d+(-\d+)?$/);
    const again = historyFeed(parseHistoryFile(hand));
    expect(again.update.cells.map((c) => [c.cellId, c.slotProjectIds])).toEqual(
      feed.update.cells.map((c) => [c.cellId, c.slotProjectIds])
    );
    // Every slot is in one cell.
    const ids = feed.update.cells.flatMap((c) => c.slotProjectIds);
    expect(new Set(ids).size).toBe(ids.length);
    expect(feed.update).toMatchObject({ revision: 0, removedCells: [], complete: true });
    expect(feed.update.city).toBeUndefined();
  });

  it('places a slot by metres east and north of the corner, and splits a full cell', () => {
    // Lots set by metres from the city's south-west corner, each well inside its square.
    const at = (east: number, north: number): [number, number] => [
      -122.51 + east / (111_320 * Math.cos((37.708 * Math.PI) / 180)),
      37.708 + north / 111_320
    ];
    const where: [string, number, number, string][] = [
      ['A', 1500, 1500, 'h0_0'],
      ['B', 4500, 1500, 'h1_0'],
      ['C', 7400, 10_600, 'h2_3'],
      ['D', 1400, 4600, 'h0_1']
    ];
    const f = historyFile(
      where.map(([lot]) => building(`b${lot}`, [lot], { issued: '2016-01-04' })),
      where.map(([id]) => ({ id }))
    );
    for (const [lot, east, north] of where) f.shapes.lots[lot].anchor = at(east, north);
    const cellOfSlot = new Map(
      historyFeed(f).update.cells.flatMap((c) => c.slotProjectIds.map((id) => [id, c.cellId]))
    );
    expect(where.map(([lot]) => cellOfSlot.get(`b${lot}`))).toEqual(where.map((w) => w[3]));

    // 1,501 slots in one square: 1,500 in it, the last by id in the next.
    const ids = Array.from({ length: 1501 }, (_, i) => `b${String(i).padStart(4, '0')}`);
    const full = historyFeed(
      historyFile(
        ids.map((id) => building(id, ['A'], { issued: '2016-01-04' })),
        [{ id: 'A' }]
      )
    );
    expect(full.update.cells.map((c) => [c.cellId, c.slotProjectIds.length])).toEqual([
      [full.update.cells[0].cellId, 1500],
      [`${full.update.cells[0].cellId}-1`, 1]
    ]);
    expect(full.update.cells[1].slotProjectIds).toEqual(['b1500']);
  });

  it("draws a file where a slot's id is another project's id, the look's own project winning", () => {
    // Project p1's building has the id p2, and project p2 has looks. The build refuses such a file
    // (scripts/history-page/record.ts, checkProjectIds); should one come, the page still draws.
    const f = historyFile(
      [
        building('p2', ['A'], { project: 'p1', issued: '2016-01-04' }),
        demolition('d', ['B'], { project: 'p2', issued: '2015-01-05', completed: '2015-06-01' })
      ],
      [{ id: 'A' }, { id: 'B', tile: true }]
    );
    const fed = historyFeed(f);
    expect(fed.update.cells.length).toBeGreaterThan(0);
    expect([...fed.looks.projectId]).toContain('p2');
    expect(fed.slotOf.get('p2')).toBe('p2');
  });
});

describe('the feed: stalled sites', () => {
  // Paused a year and a quarter in, so some floors stand (docs/dev/history-page.md, "Stalled").
  const paused = (id: string, stories: number) =>
    building(id, ['A'], {
      issued: '2015-01-01',
      workBegan: '2015-03-01',
      stories,
      documents: [{ stated: 'paused', by: { day: '2016-06-01' } }]
    });
  const lotRing = (f: HistoryFile) =>
    normaliseRing(ringOf(f.shapes.lots.A.ring, f.shapes.lots.A.anchor));
  /** A project's records over its first stall (its before and tape looks left aside). */
  const recordsOf = (f: HistoryFeed, project: string, file: HistoryFile) => {
    const from = planHistory(file).buildings[0].stalled[0].from;
    return [...f.looks.kind.keys()].filter(
      (i) => f.looks.projectId[i] === project && f.looks.from[i] === from
    );
  };
  const ringOfRecord = (f: HistoryFeed, i: number) => {
    const ring: [number, number][] = [];
    for (let v = f.looks.startIndices[i]; v < f.looks.startIndices[i + 1]; v++)
      ring.push([f.looks.positions[2 * v], f.looks.positions[2 * v + 1]]);
    return ring;
  };

  it.each(['none', 'by the lot'])(
    'draws a stalled building with no known shape (%s) as the slab on its lot, with one mark',
    (kind) => {
      const f = historyFile([paused('s', 6)], [{ id: 'A' }], [], kind === 'none' ? ['s'] : []);
      if (kind === 'by the lot')
        f.shapes.buildings.s = {
          by: 'lot',
          typology: 'walkup',
          stories: 5,
          parts: [{ ring: f.shapes.lots.A.ring, topM: 0 }]
        };
      // The plan has floors standing; the map draws none of them.
      const stall = planHistory(f).buildings[0].stalled[0];
      expect(stall.floors).toBeGreaterThan(0);
      const fed = historyFeed(f);
      const l = fed.looks;
      const mine = recordsOf(fed, 's', f);
      expect(mine.map((i) => [l.kind[i], l.kind[i] === LOT_LOOK.mark ? l.markOf[i] : -1])).toEqual([
        [LOT_LOOK.slab, -1],
        [LOT_LOOK.mark, LOT_LOOK.slab]
      ]);
      const slab = mine[0];
      expect([l.baseM[slab], l.topM[slab], l.floors[slab]]).toEqual([0, 0, 0]);
      expect([l.from[slab], l.to[slab]]).toEqual([stall.from, Math.fround(stall.to)]);
      expect(ringOfRecord(fed, slab)).toEqual(lotRing(f));
      expectValid(fed);
    }
  );

  it('gives a shape of several rings a record per ring and one mark', () => {
    const f = historyFile([paused('s', 4)], [{ id: 'A' }]);
    f.shapes.buildings.s.parts = [
      { ring: [0, 0, 40, 0, 0, 40], topM: 13.8 },
      { ring: [50, 50, 90, 50, 50, 90], topM: 13.8 }
    ];
    const fed = historyFeed(f);
    const l = fed.looks;
    const mine = recordsOf(fed, 's', f);
    const count = (kind: number) => mine.filter((i) => l.kind[i] === kind).length;
    expect(count(LOT_LOOK.stalledFloors)).toBe(2);
    expect(count(LOT_LOOK.unbuilt)).toBe(2);
    expect(count(LOT_LOOK.mark)).toBe(1);
    const anchor = f.shapes.lots.A.anchor.map(Math.fround);
    for (const i of mine) expect([l.anchor[2 * i], l.anchor[2 * i + 1]]).toEqual(anchor);
  });

  it("stops a podium's floors at its own top, and outlines what is left of each part", () => {
    // A tower over a podium, with a canopy lower than one floor.
    const f = historyFile([paused('s', 10)], [{ id: 'A' }]);
    const parts = [
      { ring: [30, 30, 60, 30, 30, 60], topM: 33 },
      { ring: [0, 0, 90, 0, 0, 90], topM: 7 },
      { ring: [80, 80, 99, 80, 80, 99], topM: 2 }
    ];
    f.shapes.buildings.s = { by: 'survey', typology: 'midrise', stories: 10, parts };
    const floors = planHistory(f).buildings[0].stalled[0].floors;
    const fit = (topM: number) => {
      let k = floors;
      while (k > 0 && floorsTopM(k) > topM) k--;
      return k;
    };
    expect(fit(33)).toBe(floors);
    expect(fit(7)).toBeGreaterThan(0);
    expect(fit(7)).toBeLessThan(floors);
    expect(fit(2)).toBe(0);
    const fed = historyFeed(f);
    const l = fed.looks;
    const mine = recordsOf(fed, 's', f);
    const anchor = f.shapes.lots.A.anchor;
    const ringOfPart = (k: number) => normaliseRing(ringOf(parts[k].ring, anchor));
    const on = (k: number, kind: number) =>
      mine.filter((i) => l.kind[i] === kind && ringOfRecord(fed, i)[0][0] === ringOfPart(k)[0][0]);
    // Floors up to each part's own top, by whole floors; the canopy a slab.
    for (const k of [0, 1]) {
      const [solid] = on(k, LOT_LOOK.stalledFloors);
      expect(l.floors[solid]).toBe(fit(parts[k].topM));
      expect(l.topM[solid]).toBe(Math.fround(floorsTopM(fit(parts[k].topM))));
      expect(l.topM[solid]).toBeLessThanOrEqual(parts[k].topM);
    }
    expect(on(2, LOT_LOOK.stalledFloors)).toEqual([]);
    expect(on(2, LOT_LOOK.slab)).toHaveLength(1);
    // The outline of each part from what is drawn there to its top.
    for (const k of [0, 1, 2]) {
      const [wire] = on(k, LOT_LOOK.unbuilt);
      expect([l.baseM[wire], l.topM[wire]]).toEqual(
        [floorsTopM(fit(parts[k].topM)), parts[k].topM].map(Math.fround)
      );
    }
    expect(mine.filter((i) => l.kind[i] === LOT_LOOK.mark)).toHaveLength(1);
    expectValid(fed);
  });

  it('draws each of two buildings of one project that share a first lot and a stall (R92)', () => {
    // 878 La Salle Av: eight buildings of one project, paused on one day, two to a first lot.
    const twin = (id: string, lots: string[]) =>
      building(id, lots, {
        project: 'p',
        issued: '2015-01-01',
        workBegan: '2015-03-01',
        stories: 4,
        documents: [{ stated: 'paused', by: { day: '2016-06-01' } }]
      });
    const f = historyFile([twin('s1', ['A']), twin('s2', ['A', 'B'])], [{ id: 'A' }, { id: 'B' }]);
    f.shapes.buildings.s1.parts = [{ ring: [0, 0, 40, 0, 0, 40], topM: 13.8 }];
    f.shapes.buildings.s2.parts = [{ ring: [50, 50, 90, 50, 50, 90], topM: 13.8 }];
    const plan = planHistory(f);
    expect(plan.buildings.map((b) => b.stalled.length)).toEqual([1, 1]);
    const fed = historyFeed(f, plan);
    expect(stalledDrawnOnce(f, plan, fed)).toEqual([]);
    const anchor = f.shapes.lots.A.anchor;
    const sites = [...fed.looks.kind.keys()].filter(
      (i) => fed.looks.kind[i] === LOT_LOOK.slab || fed.looks.kind[i] === LOT_LOOK.stalledFloors
    );
    expect(sites.map((i) => ringOfRecord(fed, i)[0]).sort()).toEqual(
      [
        normaliseRing(ringOf(f.shapes.buildings.s1.parts[0].ring, anchor))[0],
        normaliseRing(ringOf(f.shapes.buildings.s2.parts[0].ring, anchor))[0]
      ].sort()
    );
  });
});

describe("the feed: a copied building's stored ground", () => {
  const GROUND: [number, number] = [82.4, 79.1];
  const HIGHER: [number, number] = [85.2, 83];
  const rounded = (values: number[]) => values.map(Math.fround);
  /** A made building on A, then one copied on B: a tower on its podium and a house uphill. */
  const copiedFile = (fields: Parameters<typeof building>[2] = {}): HistoryFile => {
    const f = historyFile(
      [
        building('a', ['A'], { workBegan: '2015-01-01' }),
        building('b', ['B'], { workBegan: '2015-01-01', ...fields })
      ],
      [{ id: 'A' }, { id: 'B' }]
    );
    f.shapes.buildings.b = {
      by: 'survey',
      typology: 'midrise',
      stories: 10,
      parts: [
        { ring: [0, 0, 90, 0, 0, 90], topM: 7, ground: GROUND },
        { ring: [30, 30, 60, 30, 30, 60], topM: 33, ground: GROUND },
        { ring: [91, 0, 90, 0, 0, 90], topM: 7, ground: HIGHER }
      ]
    };
    return f;
  };
  const groundsOf = (values: Float32Array, at: number[]) =>
    at.map((k) => [...values.subarray(2 * k, 2 * k + 2)]);

  it('hands the map the stored ground', () => {
    const f = copiedFile();
    // The copied building alone, then beside the made one.
    delete f.shapes.buildings.a;
    f.record.projects = f.record.projects.filter((p) => p.id === 'b');
    const c = historyFeed(f).update.cells[0];
    expect([...c.partGroundM!.subarray(0, 2)]).toEqual(rounded([82.4, 79.1]));
    const both = slotsOf(historyFeed(copiedFile()));
    const { cell, parts } = both.get('b')!;
    expect(groundsOf(cell.partGroundM!, parts)).toEqual([GROUND, GROUND, HIGHER].map(rounded));
    expect(groundsOf(cell.partGroundM!, both.get('a')!.parts)).toEqual([[NaN, NaN]]);
    expect(() => validateTimedCell(cell)).not.toThrow();
  });

  it('gives every slot of a building that stopped and resumed its ground', () => {
    const f = copiedFile({
      documents: [
        { stated: 'paused', by: { day: '2016-06-01' } },
        { stated: 'resumed', by: { day: '2018-06-01' } }
      ],
      delivered: '2020-01-01'
    });
    const slots = slotsOf(historyFeed(f));
    for (const id of ['b', 'b#2']) {
      const { cell, parts } = slots.get(id)!;
      expect(groundsOf(cell.partGroundM!, parts)).toEqual([GROUND, GROUND, HIGHER].map(rounded));
    }
  });

  it('gives a stalled look of that building the same ground', () => {
    const f = copiedFile({
      stories: 10,
      documents: [{ stated: 'paused', by: { day: '2016-06-01' } }]
    });
    const { looks } = historyFeed(f);
    // What a record stands for: its kind, a mark's the look it marks.
    const lookOf = (i: number) =>
      looks.kind[i] === LOT_LOOK.mark ? looks.markOf[i] : looks.kind[i];
    const site: number[] = [LOT_LOOK.slab, LOT_LOOK.stalledFloors, LOT_LOOK.unbuilt];
    const [ofSite, others] = [true, false].map((wanted) =>
      [...looks.kind.keys()].filter(
        (i) => (looks.projectId[i] === 'b' && site.includes(lookOf(i))) === wanted
      )
    );
    const on = (...kinds: number[]) => ofSite.filter((i) => kinds.includes(looks.kind[i]));
    const three = [GROUND, GROUND, HIGHER].map(rounded);
    expect(groundsOf(looks.groundM!, on(LOT_LOOK.slab, LOT_LOOK.stalledFloors))).toEqual(three);
    expect(groundsOf(looks.groundM!, on(LOT_LOOK.unbuilt))).toEqual(three);
    expect(groundsOf(looks.groundM!, on(LOT_LOOK.mark))).toEqual([rounded(GROUND)]);
    // The lot's own looks (its before outline) are on the ground as it lies.
    expect(others.length).toBeGreaterThan(0);
    for (const pair of groundsOf(looks.groundM!, others)) expect(pair).toEqual([NaN, NaN]);
    expect(() => validateLotLooks(looks)).not.toThrow();
  });

  it('rounds it to the decimetre the tiles draw', () => {
    // A float32 of 82.45 is a little under it: left alone it would draw 0.1 m under the tile.
    const f = copiedFile();
    f.shapes.buildings.b.parts[0].ground = [82.45, 79.15];
    const { cell, parts } = slotsOf(historyFeed(f)).get('b')!;
    expect(groundsOf(cell.partGroundM!, parts)[0]).toEqual(rounded([82.5, 79.2]));
  });

  it('throws when a slot is packed in other parts than its grounds are', () => {
    // The packer joins a part of no height to one on the same ring.
    const f = copiedFile();
    const [first, second] = f.shapes.buildings.b.parts;
    Object.assign(first, { ring: second.ring, topM: 0 });
    expect(() => historyFeed(f)).toThrow('feed: slot b has 2 parts for 3 grounds');
  });

  it('gives a file without it no ground at all', () => {
    const f = copiedFile({ documents: [{ stated: 'paused', by: { day: '2016-06-01' } }] });
    for (const p of f.shapes.buildings.b.parts) delete p.ground;
    const fed = historyFeed(f);
    expect(fed.looks.kind.length).toBeGreaterThan(0);
    for (const cell of fed.update.cells) expect(cell).not.toHaveProperty('partGroundM');
    expect(fed.looks).not.toHaveProperty('groundM');
  });
});

describe('the feed: hides and looks', () => {
  it("turns a lot plan's hide entries and looks into the update and the looks", () => {
    const lots = [...plan.lots.keys()].sort();
    expect(feed.update.demolish).toEqual(lots.flatMap((lot) => plan.lots.get(lot)!.hide));
    expect(feed.hideLots).toEqual([...new Set(feed.update.demolish.map((h) => h.parcelId))].sort());

    const l = feed.looks;
    // Every record of a lot carries the lot's anchor.
    for (const lot of lots) {
      const anchor = file.shapes.lots[lot].anchor.map(Math.fround);
      for (const i of looksOn(lot)) expect([l.anchor[2 * i], l.anchor[2 * i + 1]]).toEqual(anchor);
    }
    // Flat looks on the lot's own ring, with the plan's days.
    const flat = plan.lots
      .get('3513001')!
      .looks.filter((x) => x.kind !== LOT_LOOK.mark)
      .map((x) => [x.kind, x.from, x.to]);
    const got = looksOn('3513001')
      .filter((i) => l.kind[i] !== LOT_LOOK.mark)
      .map((i) => [l.kind[i], l.from[i], l.to[i]]);
    expect(got).toEqual(flat);
    const ring = normaliseRing(
      ringOf(file.shapes.lots['3513001'].ring, file.shapes.lots['3513001'].anchor)
    );
    const i0 = looksOn('3513001')[0];
    expect([l.positions[2 * l.startIndices[i0]], l.positions[2 * l.startIndices[i0] + 1]]).toEqual(
      ring[0]
    );

    // The stalled floors: their top at their floors' top; the unbuilt outline from there to the
    // building's full height, over its own footprint.
    const floors = looksOn('3512008');
    const solid = floors.find((i) => l.kind[i] === LOT_LOOK.stalledFloors)!;
    const wire = floors.find((i) => l.kind[i] === LOT_LOOK.unbuilt)!;
    const shape = file.shapes.buildings['permit:201412010006'];
    expect(l.floors[solid]).toBeGreaterThan(0);
    expect(l.topM[solid]).toBe(Math.fround(floorsTopM(l.floors[solid])));
    expect(l.baseM[wire]).toBe(l.topM[solid]);
    expect(l.topM[wire]).toBe(Math.fround(shape.parts[0].topM));
    const footprint = normaliseRing(
      ringOf(shape.parts[0].ring, file.shapes.lots['3512008'].anchor)
    );
    expect(l.positions[2 * l.startIndices[wire]]).toBe(footprint[0][0]);
    // The slab: on the ground, its outline from the ground up.
    const slabLot = looksOn('3512009');
    const slab = slabLot.find((i) => l.kind[i] === LOT_LOOK.slab)!;
    const slabWire = slabLot.find((i) => l.kind[i] === LOT_LOOK.unbuilt)!;
    expect([l.baseM[slab], l.topM[slab]]).toEqual([0, 0]);
    expect(l.baseM[slabWire]).toBe(0);
    expect(l.topM[slabWire]).toBe(
      Math.fround(file.shapes.buildings['permit:201603010007'].parts[0].topM)
    );
    expect(l.from[slab]).toBe(day('2018-02-28'));
    const slabMarks = slabLot.filter(
      (i) => l.kind[i] === LOT_LOOK.mark && l.from[i] === l.from[slab]
    );
    expect(slabMarks.map((i) => [l.markOf[i], l.projectId[i]])).toEqual([
      [LOT_LOOK.slab, 'stalled-slab']
    ]);

    // Tags: the City's net with its sign, above what stands on the lot that day.
    const tags = looksOn('3512011').filter((i) => l.kind[i] === LOT_LOOK.tag);
    expect(tags.map((i) => [l.homes[i], l.from[i], l.topM[i]])).toEqual([
      [4, day('2008-07-01'), 26],
      [-1, day('2010-07-12'), 26]
    ]);
    const beside = looksOn('3512019').find((i) => l.kind[i] === LOT_LOOK.tag)!;
    expect([l.homes[beside], l.topM[beside]]).toEqual([7, Math.fround(13.8)]);

    // The shared lot's building: its own mark.
    const shared = looksOn('3512016').filter((i) => l.projectId[i] === 'two-lot-shared');
    expect(shared.map((i) => [l.kind[i], l.markOf[i]])).toEqual([
      [LOT_LOOK.mark, SHARED_BUILDING_MARK]
    ]);
  });

  it("hides a lot's twins with it: the same building under another lot id (W3)", () => {
    const f = historyFile(
      [
        building('b', ['A'], { workBegan: '2015-01-01' }),
        demolition('d', ['A'], { issued: '2014-01-01', completed: '2014-06-01' })
      ],
      [{ id: 'A', tile: true }]
    );
    f.shapes.lots.A.twins = ['A2'];
    const fed = historyFeed(f);
    const own = fed.update.demolish.filter((h) => h.parcelId === 'A');
    expect(own.length).toBeGreaterThan(0);
    expect(fed.update.demolish.filter((h) => h.parcelId === 'A2')).toEqual(
      own.map((h) => ({ ...h, parcelId: 'A2' }))
    );
    expect(fed.hideLots).toEqual(['A', 'A2']);
  });

  it('maps every slot and look record back to its project', () => {
    expectMapped(file, feed);
  });

  it('passes validateTimedCell and validateLotLooks for the hand-built file', () => {
    expectValid(feed);
  });
});

describe('the feed on random lots', () => {
  it('passes the map validators on 400 seeded random files, every range after its start, every stall drawn once', () => {
    const rnd = generator(20261218);
    // Files where two buildings of one project share a first lot and a stall.
    let sharedStalls = 0;
    for (let i = 0; i < 400; i++) {
      const input = makeCase(rnd);
      // Every fourth file's buildings have no known shape.
      const noShape = i % 4 === 0 ? input.things.map((t) => t.id) : [];
      // Every other file, a twin of its first building: the same project, lots and days (R92).
      const first = input.things.find((t) => t.kind === 'building');
      if (i % 2 === 1 && first) input.things.push({ ...first, id: `${first.id}t` });
      const f = historyFile(input.things, input.lotSpecs, input.facts, noShape);
      // Each lot its own anchor, 200 m apart.
      input.lotSpecs.forEach(({ id }, k) => {
        f.shapes.lots[id].anchor = [-122.4 + (200 * k) / M_PER_DEG_LNG, 37.77];
      });
      // Each shape its own ring, none a lot's, so the records tell the buildings apart.
      Object.values(f.shapes.buildings).forEach((shape, k) => {
        shape.parts = [{ ring: [0, 0, 110 + 10 * k, 0, 0, 100], topM: shape.parts[0].topM }];
      });
      const plan = planHistory(f);
      const fed = historyFeed(f, plan);
      const why = `case ${i}: ${JSON.stringify(input)}`;
      expectValid(fed, why);
      expectMapped(f, fed, why);
      expectCarried(plan, fed, why);
      expect(stalledDrawnOnce(f, plan, fed), why).toEqual([]);
      const stalls = plan.buildings
        .filter((b) => !b.shared)
        .flatMap((b) => b.stalled.map((s) => `${b.project} ${b.lots[0]} ${s.from} ${s.to}`));
      if (new Set(stalls).size < stalls.length) sharedStalls++;
      // Every record of a lot carries that lot's anchor.
      fed.looks.parcelId.forEach((lot, r) => {
        const anchor = f.shapes.lots[lot].anchor.map(Math.fround);
        expect([fed.looks.anchor[2 * r], fed.looks.anchor[2 * r + 1]], why).toEqual(anchor);
      });
    }
    expect(sharedStalls).toBeGreaterThan(5);
  });
});

/** The map's validators pass, and no range ends at or before its start. */
function expectValid(f: HistoryFeed, why = '') {
  for (const cell of f.update.cells) {
    expect(() => validateTimedCell(cell), why).not.toThrow();
    for (let k = 0; k < cell.partCount; k++)
      expect(cell.partWindow[2 * k + 1], why).toBeGreaterThan(cell.partWindow[2 * k]);
  }
  expect(() => validateLotLooks(f.looks), why).not.toThrow();
  for (let i = 0; i < f.looks.kind.length; i++)
    expect(f.looks.to[i], why).toBeGreaterThan(f.looks.from[i]);
  for (const h of f.update.demolish)
    if (h.until !== undefined) expect(h.until, why).toBeGreaterThan(h.day);
  expect(f.hideLots, why).toEqual([...new Set(f.update.demolish.map((h) => h.parcelId))].sort());
}

/** Every slot and look record names a project of the file, through slotOf. */
function expectMapped(file: HistoryFile, f: HistoryFeed, why = '') {
  const projects = new Set(file.record.projects.map((p) => p.id));
  for (const cell of f.update.cells)
    for (const id of cell.slotProjectIds) expect(projects.has(f.slotOf.get(id)!), why).toBe(true);
  // A lot known only from its own facts (no thing on it) has looks the plan gives no project:
  // they map to none, and only there.
  const thingLots = new Set(file.record.projects.flatMap((p) => p.things.flatMap((t) => t.lots)));
  f.looks.projectId.forEach((id, i) => {
    if (id === '') expect(thingLots.has(f.looks.parcelId[i]), why).toBe(false);
    else expect(projects.has(f.slotOf.get(id)!), why).toBe(true);
  });
}

/**
 * Every plan's slots and every lot plan's hides and looks are in the feed, days as they are. A
 * stalled look is drawn once, on its building's first lot, so it is matched by its project.
 */
function expectCarried(plan: HistoryPlan, f: HistoryFeed, why = '') {
  const slots = slotsOf(f);
  for (const b of plan.buildings)
    b.slots.forEach((s, i) => {
      const v = slots.get(i === 0 ? b.id : `${b.id}#${i + 1}`);
      expect(v, why).toBeDefined();
      expect(partWindow(v!, v!.parts[0]), why).toEqual(s.window.map(Math.fround));
    });
  const lots = [...plan.lots.keys()].sort();
  expect(f.update.demolish, why).toEqual(lots.flatMap((lot) => plan.lots.get(lot)!.hide));
  const stalled = (kind: number, markOf: number | undefined) =>
    kind === LOT_LOOK.slab ||
    kind === LOT_LOOK.stalledFloors ||
    kind === LOT_LOOK.unbuilt ||
    (kind === LOT_LOOK.mark && (markOf === LOT_LOOK.slab || markOf === LOT_LOOK.stalledFloors));
  // A stalled site is matched by its project and days: its floors may be drawn as the slab
  // (no known shape, or a part below one floor), and its mark with them.
  const kindOf = (kind: number, markOf: number | undefined) => {
    if (!stalled(kind, markOf)) return `${kind} ${kind === LOT_LOOK.mark ? markOf : ''}`;
    if (kind === LOT_LOOK.mark) return 'site mark';
    return kind === LOT_LOOK.unbuilt ? 'outline' : 'site';
  };
  const key = (
    lot: string,
    kind: number,
    markOf: number | undefined,
    from: number,
    to: number,
    project: string
  ) => [stalled(kind, markOf) ? '' : lot, kindOf(kind, markOf), from, to, project].join(' ');
  const got = new Set<string>();
  const l = f.looks;
  for (let i = 0; i < l.kind.length; i++)
    got.add(
      key(l.parcelId[i], l.kind[i], l.markOf[i], l.from[i], l.to[i], f.slotOf.get(l.projectId[i])!)
    );
  for (const lot of lots)
    for (const x of plan.lots.get(lot)!.looks) {
      const want = key(lot, x.kind, x.markOf, x.from, Math.fround(x.to), x.project);
      // The unbuilt outline is left out where nothing is left to build, or no shape is known.
      const site = key(lot, LOT_LOOK.slab, undefined, x.from, Math.fround(x.to), x.project);
      if (x.kind === LOT_LOOK.unbuilt && !got.has(want))
        expect(got.has(site), `${why} ${want}`).toBe(true);
      else expect(got.has(want), `${why} ${want}`).toBe(true);
    }
}
