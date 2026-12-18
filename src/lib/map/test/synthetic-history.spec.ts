import { describe, expect, it } from 'vitest';
import {
  RECORD_EDGES_PER_FRAME,
  RECORD_HIDE_MIX,
  edgesPerFrame,
  FIXTURE_SURVEYED_LOTS,
  HISTORY_CELL_M,
  HISTORY_FROM,
  HISTORY_TO,
  historyShownAt,
  lookGeometryCounts,
  makeSyntheticHistory
} from './synthetic-history';
import { LOT_LOOK, validateLotLooks, type LotLooks, type TimedPackedCell } from '../types';
import { validateTimedCell } from '../timelapse/encode';
import { OPEN_DAY } from '$lib/timelapse/time';
import type { ParcelRecord } from '$lib/data/parcel';
import { STAGE_ORDER } from '$lib/timelapse/types';

const NS = STAGE_ORDER.length;
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');
const DAY_MS = 86_400_000;
const yearOf = (day: number) => new Date(day * DAY_MS).getUTCFullYear();

/** FNV-1a over every typed array's bytes and every string, in order: a cheap identity check. */
function digest(values: unknown[]): number {
  let h = 0x811c9dc5;
  const byte = (b: number) => (h = Math.imul(h ^ b, 0x01000193) >>> 0);
  for (const v of values) {
    if (ArrayBuffer.isView(v))
      for (const b of new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) byte(b);
    else for (const c of JSON.stringify(v)) byte(c.charCodeAt(0) & 0xff);
  }
  return h;
}
const digestOf = (h: ReturnType<typeof makeSyntheticHistory>) =>
  digest([
    ...h.update.cells.flatMap((c) => Object.values(c)),
    h.update.demolish,
    ...Object.values(h.looks)
  ]);

const history = makeSyntheticHistory(1);
/** The record's mix times 1.5: 3,287 + 531 + 243 + 174. */
const RECORD_HIDES = 4_235;
const slots = (cells: TimedPackedCell[]) => cells.reduce((a, c) => a + c.slotProjectIds.length, 0);
const kinds = (l: LotLooks) => {
  const n = new Map<number, number>();
  for (const k of l.kind) n.set(k, (n.get(k) ?? 0) + 1);
  return n;
};

describe('makeSyntheticHistory', () => {
  it("gives 20,000 slots, the record's hides times 1.5 and 30,000 look records, the same for the same seed", () => {
    expect(slots(history.update.cells)).toBe(20_000);
    expect(history.update.demolish).toHaveLength(RECORD_HIDES);
    expect(history.looks.kind).toHaveLength(30_000);
    expect(history.from).toBe(HISTORY_FROM);
    expect(history.to).toBe(HISTORY_TO);
    expect(digestOf(makeSyntheticHistory(1))).toBe(digestOf(history));
    expect(digestOf(makeSyntheticHistory(2))).not.toBe(digestOf(history));
  });

  it('is a valid revision 0: every cell passes the timed check, build days on every slot', () => {
    expect(history.update.revision).toBe(0);
    for (const c of history.update.cells) {
      expect(() => validateTimedCell(c)).not.toThrow();
      expect(c.slotBuildDays).toHaveLength(c.slotProjectIds.length);
      expect(c.slotBuildDays!.every((d) => d > 0)).toBe(true);
      expect(c.slotProjectIds.length).toBeLessThanOrEqual(1500);
    }
    expect(() => validateLotLooks(history.looks)).not.toThrow();
  });

  it('starts and completes buildings in every year from 2005 to 2026', () => {
    const starts = new Set<number>();
    const completions = new Set<number>();
    for (const c of history.update.cells)
      c.slotProjectIds.forEach((_, s) => {
        const start = c.slotStages[NS * s + CONSTRUCTION];
        if (start >= HISTORY_FROM && start <= HISTORY_TO) starts.add(yearOf(start));
        const end = c.slotEnd[2 * s];
        if (c.slotEnd[2 * s + 1] === 1 && end >= HISTORY_FROM && end <= HISTORY_TO)
          completions.add(yearOf(end));
      });
    const years = Array.from({ length: 22 }, (_, i) => 2005 + i);
    expect([...starts].sort()).toEqual(years);
    expect([...completions].sort()).toEqual(years);
  });

  it('has buildings of 1 to 50 storeys', () => {
    const stories = history.update.cells.flatMap((c) =>
      c.slotProjectIds.map((_, s) => c.parcelMeta[4 * s + 2])
    );
    expect(Math.min(...stories)).toBe(1);
    expect(Math.max(...stories)).toBe(50);
  });

  it("hides the record's mix times 1.5, one edge each on the ruler, as bunched as the record", () => {
    const d = history.update.demolish;
    const m = RECORD_HIDE_MIX;
    const shown = d.filter((e) => e.until !== undefined);
    expect(shown).toHaveLength(
      Math.round(1.5 * m.shownAfterDelivery) + Math.round(1.5 * m.shownAtDemolition)
    );
    expect(shown.every((e) => e.day === 0 && e.until! >= HISTORY_FROM)).toBe(true);
    expect(new Set(d.map((e) => e.parcelId)).size).toBe(d.length);
    const edgeYears = new Set(
      d
        .flatMap((e) => [e.day, e.until ?? e.day])
        .filter((x) => x >= HISTORY_FROM && x <= HISTORY_TO)
        .map(yearOf)
    );
    expect(edgeYears.size).toBe(22);
    const f = edgesPerFrame(d);
    expect(f.edges).toBe(RECORD_HIDES);
    expect(f.mean).toBeGreaterThanOrEqual(1.5 * RECORD_EDGES_PER_FRAME.mean - 0.1);
    // As bunched as the record's, at its scale: p95 and max at or above the record's times 1.5.
    expect(f.p95).toBeGreaterThanOrEqual(1.5 * RECORD_EDGES_PER_FRAME.p95);
    expect(f.max).toBeGreaterThanOrEqual(1.5 * RECORD_EDGES_PER_FRAME.max);
    // The fixture's surveyed buildings (drawn by the buildings tiles) take the first entries.
    for (const id of FIXTURE_SURVEYED_LOTS) expect(d.some((e) => e.parcelId === id)).toBe(true);
  });

  it('keeps the 12,000-entry stress feed: half until a day, half from a day on', () => {
    const stress = makeSyntheticHistory(1, HISTORY_CELL_M, undefined, 'stress').update.demolish;
    expect(stress).toHaveLength(12_000);
    const until = stress.filter((e) => e.until !== undefined);
    expect(until).toHaveLength(6_000);
    expect(until.every((e) => e.until! > e.day)).toBe(true);
    for (const id of FIXTURE_SURVEYED_LOTS) {
      const own = stress.filter((e) => e.parcelId === id);
      expect(own.some((e) => e.until === undefined)).toBe(true);
      expect(own.some((e) => e.until !== undefined)).toBe(true);
    }
    expect(makeSyntheticHistory(1, HISTORY_CELL_M, undefined, 'none').update.demolish).toEqual([]);
  });

  it('covers every look kind, 2,000 stalled, a mark for every flat and stalled look', () => {
    const n = kinds(history.looks);
    for (const k of Object.values(LOT_LOOK)) expect(n.get(k) ?? 0).toBeGreaterThan(0);
    expect((n.get(LOT_LOOK.slab) ?? 0) + (n.get(LOT_LOOK.stalledFloors) ?? 0)).toBe(2_000);
    const marked = [
      LOT_LOOK.before,
      LOT_LOOK.demolition,
      LOT_LOOK.cleared,
      LOT_LOOK.slab,
      LOT_LOOK.stalledFloors
    ].reduce((a: number, k) => a + (n.get(k) ?? 0), 0);
    expect(n.get(LOT_LOOK.mark)).toBe(marked);
    // Tags show for 180 days each.
    const l = history.looks;
    for (let i = 0; i < l.kind.length; i++)
      if (l.kind[i] === LOT_LOOK.tag) expect(l.to[i] - l.from[i]).toBe(180);
  });

  it('gives every record of one lot one anchor', () => {
    const l = history.looks;
    const anchors = new Map<string, string>();
    let shared = 0;
    for (let i = 0; i < l.kind.length; i++) {
      const a = `${l.anchor[2 * i]},${l.anchor[2 * i + 1]}`;
      const had = anchors.get(l.parcelId[i]);
      if (had !== undefined) {
        expect(a).toBe(had);
        shared++;
      } else anchors.set(l.parcelId[i], a);
    }
    expect(shared).toBeGreaterThan(20_000);
  });

  it('lays lots close together, some large and curved', () => {
    const l = history.looks;
    let curved = 0;
    for (let i = 0; i < l.kind.length; i++)
      if (l.startIndices[i + 1] - l.startIndices[i] > 16) curved++;
    expect(curved).toBeGreaterThan(0);
    // Many lots in the dense quarter around the Mission (the zoom 15.5 bench camera).
    const shown = historyShownAt(history, 18_000, [-122.44, 37.75, -122.39, 37.79]);
    expect(shown.buildings).toBeGreaterThan(2_000);
  });

  it('shows a realistic share of looks and buildings on a day', () => {
    for (const day of [13_700, 16_800, 19_900]) {
      const s = historyShownAt(history, day);
      expect(s.looks).toBeGreaterThan(1_000);
      expect(s.looks).toBeLessThan(25_000);
      expect(s.buildings).toBeGreaterThan(1_000);
      expect(s.hiddenLots).toBeGreaterThan(100);
    }
    // At the record's date the stalled sites still open are shown.
    const l = history.looks;
    let open = 0;
    for (let i = 0; i < l.kind.length; i++)
      if (l.kind[i] === LOT_LOOK.stalledFloors && l.to[i] === OPEN_DAY) open++;
    expect(open).toBeGreaterThan(0);
  });

  it('counts the dashes and vertices the looks become', () => {
    const c = lookGeometryCounts(history.looks);
    expect(c.tapeDashes).toBeGreaterThan(10_000);
    expect(c.unbuiltDashes).toBeGreaterThan(10_000);
    expect(c.vertices).toBeGreaterThan(c.tapeDashes);
  });

  it('puts a Planning outline that left before a later building on 2,500 lots, two buildings on 500', () => {
    const slot = new Map<string, { first: number; end: number; kind: number; lot: string }>();
    for (const c of history.update.cells)
      c.slotProjectIds.forEach((id, s) => {
        let first = Infinity;
        for (let j = 0; j < NS; j++) {
          const d = c.slotStages[NS * s + j];
          if (d < first) first = d; // NaN: never
        }
        const lot = c.parcelIds[s];
        slot.set(id, { first, end: c.slotEnd[2 * s], kind: c.slotEnd[2 * s + 1], lot });
      });
    const outlines = [...slot].filter(([id]) => id.endsWith('-a'));
    const seconds = [...slot].filter(([id]) => id.endsWith('-b'));
    expect(outlines).toHaveLength(2_500);
    expect(seconds).toHaveLength(500);
    for (const [id, o] of outlines) {
      const later = slot.get(id.slice(0, -2))!;
      expect(o.lot).toBe(later.lot);
      expect(o.kind).toBe(2); // exit
      expect(o.end).toBeLessThan(later.first);
    }
    for (const [id, b] of seconds) expect(slot.get(id.slice(0, -2))!.lot).toBe(b.lot);
  });

  it('cells by anchor in squares of the cell size, HISTORY_CELL_M by default', () => {
    expect(HISTORY_CELL_M).toBe(3000);
    for (const c of history.update.cells) expect(c.cellId).toMatch(/^h\d+_\d+(-\d+)?$/);
    const fine = makeSyntheticHistory(1, 500);
    expect(fine.update.cells.length).toBeGreaterThan(4 * history.update.cells.length);
    expect(slots(fine.update.cells)).toBe(20_000);
  });

  it("puts every lot, slot, look and hide on the dataset's own surveyed lots when given them", () => {
    // 40,000 square lots on a grid over the city; one in seven has no surveyed building.
    const parcels: ParcelRecord[] = Array.from({ length: 40_000 }, (_, i) => ({
      id: `P${i}`,
      polygon: [
        [
          [-8, -8],
          [-8, 8],
          [8, 8],
          [8, -8],
          [-8, -8]
        ]
      ],
      labelPoint: [-122.51 + (i % 200) * 0.0007, 37.71 + Math.floor(i / 200) * 0.0005],
      areaM2: 256,
      existingUnits: 1,
      existingFloorAreaM2: 100,
      existingHeightM: i % 7 === 0 ? 0 : 10,
      landUse: 'RESIDENT',
      eligible: true,
      neighborhood: 'Mission'
    }));
    const surveyed = new Set(parcels.filter((p) => p.existingHeightM > 0).map((p) => p.id));
    const real = makeSyntheticHistory(1, HISTORY_CELL_M, parcels);
    expect(slots(real.update.cells)).toBe(20_000);
    expect(real.update.demolish).toHaveLength(RECORD_HIDES);
    expect(real.update.demolish.every((e) => surveyed.has(e.parcelId))).toBe(true);
    for (const c of real.update.cells)
      expect(c.parcelIds.every((id) => surveyed.has(id))).toBe(true);
    expect(real.looks.parcelId.every((id) => surveyed.has(id))).toBe(true);
    expect(() => validateLotLooks(real.looks)).not.toThrow();
    // Denser in the Mission and SoMa than an even draw would be (the weights saturate here, where
    // half the lots are drawn; the dataset has several surveyed lots for each one drawn).
    const inDense = ([x, y]: [number, number]) =>
      x >= -122.435 && x <= -122.385 && y >= 37.748 && y <= 37.79;
    const share = (ids: Iterable<string>) => {
      const list = [...ids];
      const byId = new Map(parcels.map((p) => [p.id, p]));
      return list.filter((id) => inDense(byId.get(id)!.labelPoint)).length / list.length;
    };
    expect(share(new Set(real.update.demolish.map((e) => e.parcelId)))).toBeGreaterThan(
      1.5 * share(surveyed)
    );
  });
});
