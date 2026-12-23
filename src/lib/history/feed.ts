/**
 * The page file into the map's input (docs/dev/history-page.md, "The map's input"): one timeline
 * update (revision 0, complete, no city feed) of slots in 3 km cells with their build days and
 * the lots' hide entries, and the lot looks. `planHistory` decides every day; this file only
 * carries its plans over: slots, build days, drawn-until, hides and looks as they are. Pure: no
 * clock, no IO.
 */
import type { GeneratedBuilding } from '$lib/generator';
import { drawnLevelM } from '$lib/map/mesh/ground-bits';
import { normaliseRing } from '$lib/map/pack';
import { FOOTPRINT_M, packTimedCell, type TimedPackInput } from '$lib/map/pack-timed';
import {
  LOT_LOOK,
  floorsTopM,
  type HideEntry,
  type LotLooks,
  type TimedPackedCell,
  type TimelineUpdate
} from '$lib/map/types';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import type { Schedule } from '$lib/sim/world/input/types';
import type { Day } from '$lib/timelapse/time';
import { EXIT_ORDER, type ExitReason } from '$lib/timelapse/types';
import { ringOf, type HistoryFile, type HistoryShapes, type NewBuilding, type Thing } from './file';
import { planHistory, type HistoryPlan, type LotLook, type PlanningOutline } from './lots';
import { medianBuildDays, type BuildingPlan, type BuildingSlot } from './phases';

/** The Grid decision: HISTORY_CELL_M, measured in Tasks 4 and 4c. */
export const CELL_M = 3000;
/** A cell holds at most this many slots; the rest go to `<cell>-1`, `<cell>-2` ... */
export const SLOTS_PER_CELL = 1500;
/** Cells count from here (the city's south-west corner), as the synthetic history's do. */
const CELL_ORIGIN: [number, number] = [-122.51, 37.708];
/** A tag's height where nothing stands on its lot that day (the Tags decision). */
const TAG_TOP_M = 10;

export interface HistoryFeed {
  update: TimelineUpdate;
  looks: LotLooks;
  /**
   * Map slot id (a pick's `projectId`) → project id. A building's slots are its thing id, then
   * `#2`, `#3` after each resumption; a Planning outline's its case id and `#2` ... for each time
   * it comes back. A look record's `projectId` is its project id, which maps to itself.
   */
  slotOf: Map<string, string>;
  /** Every parcelId of `update.demolish`, once each, sorted: SimMap's `historyLots`. */
  hideLots: string[];
  /** Ids of buildings, outlines and lots the feed cannot place: no lot in `shapes.lots`. */
  unplaced: string[];
}

type Shape = HistoryShapes['buildings'][string];
type Ring = [number, number][];
type Ground = [groundM: number, groundMinM: number];

/** A ring a building draws on. */
interface DrawnPart {
  ring: Ring;
  topM: number;
  /** Its stored ground, where it was copied from a building of the tiles. */
  ground?: Ground;
}

/** A slot's id: the thing's id, then `#2`, `#3` for its later slots. */
const slotId = (id: string, index: number) => (index === 0 ? id : `${id}#${index + 1}`);

/** The `CELL_M` square the anchor falls in, `h<col>_<row>`. */
function cellOf([lng, lat]: [number, number]): string {
  const col = Math.floor(((lng - CELL_ORIGIN[0]) * M_PER_DEG_LNG) / CELL_M);
  const row = Math.floor(((lat - CELL_ORIGIN[1]) * M_PER_DEG_LAT) / CELL_M);
  return `h${col}_${row}`;
}

/**
 * A building's shape. A oneBuilding group is drawn under its first shaped permit's id (lots.ts),
 * so the drawn id's own shape is the group's.
 */
const shapeOf = (f: HistoryFile, id: string): Shape | undefined => f.shapes.buildings[id];

/** A shape that knows no height: none, or the lot's ring (`by: 'lot'`). */
const flatShape = (shape: Shape | undefined) => !shape || shape.by === 'lot';

/**
 * Two floats an entry, its stored ground to the decimetre the tiles draw it at, NaN for none; null
 * when none has one (a file without the field gives the map what it always did).
 */
function groundsOf(grounds: (Ground | undefined)[]): Float32Array | null {
  if (!grounds.some(Boolean)) return null;
  return Float32Array.from(grounds.flatMap((g) => g?.map(drawnLevelM) ?? [NaN, NaN]));
}

/**
 * The rings a building draws on, around its first lot's anchor, each with its top: its shape's
 * parts; a shape by the lot, or none, the lots' rings with a top of 0 (a footprint).
 */
function partsOf(f: HistoryFile, shape: Shape | undefined, lots: string[]): DrawnPart[] {
  const anchor = f.shapes.lots[lots[0]].anchor;
  if (shape && shape.parts.length > 0)
    return shape.parts.map((p) => ({
      ring: ringOf(p.ring, anchor),
      topM: shape.by === 'lot' ? 0 : p.topM,
      ground: p.ground
    }));
  return lots
    .filter((lot) => f.shapes.lots[lot])
    .map((lot) => ({ ring: ringOf(f.shapes.lots[lot].ring, f.shapes.lots[lot].anchor), topM: 0 }));
}

/**
 * The massing a slot packs. A shape by the survey or the generator as it is; a shape by the lot,
 * or none, flat: stories 0 and every part FOOTPRINT_M tall, never a box with height.
 */
function massingOf(
  f: HistoryFile,
  shape: Shape | undefined,
  lots: string[],
  units: number
): GeneratedBuilding {
  const flat = flatShape(shape);
  return {
    parcelId: lots[0],
    source: 'pipeline',
    typology: shape?.typology ?? 'walkup',
    composition: 'simple',
    parts: partsOf(f, shape, lots).map(({ ring, topM }) => ({
      footprint: ring,
      role: 'occupied',
      tone: 0,
      baseM: 0,
      topM: flat ? FOOTPRINT_M : topM
    })),
    stories: flat || !shape ? 0 : shape.stories,
    units,
    floorAreaM2: 0,
    replacesExisting: false
  };
}

/** The ending a slot's dying ghost names (the map reads only its kind and day). */
function exitReason(t: Thing | undefined): ExitReason {
  const how = t?.ended?.how;
  return (EXIT_ORDER as string[]).includes(how ?? '') ? (how as ExitReason) : 'cancelled';
}

function endOf(slot: BuildingSlot, t: Thing | undefined): Schedule['end'] {
  if (slot.end.kind === 1) return { kind: 'complete', day: slot.end.day };
  if (slot.end.kind === 2)
    return { kind: 'exit', stage: 'permitIssued', reason: exitReason(t), day: slot.end.day };
  return { kind: 'open' };
}

interface SlotItem {
  cell: string;
  input: TimedPackInput;
  /** [from, to): the days the slot's parts are drawn (`BuildingSlot.window`). */
  window: [Day, Day];
  /** By the part's place in its slot. */
  grounds?: (Ground | undefined)[];
}

function scheduleOf(
  id: string,
  lots: string[],
  stages: Schedule['entered'],
  end: Schedule['end'],
  from: Day,
  units: number,
  stories: number
): Schedule {
  return {
    projectId: id,
    origin: 'pipeline',
    parcelIds: lots,
    pathway:
      stages.filed !== undefined || stages.entitled !== undefined ? 'discretionary' : 'permitOnly',
    entered: stages,
    end,
    revisions: [{ day: from, units, stories }],
    existingUnits: 0,
    multiPhase: false,
    phase: null
  };
}

/** A building's slots, one per stretch of work, each with its window and build days. */
function buildingSlots(f: HistoryFile, b: BuildingPlan, things: Map<string, Thing>): SlotItem[] {
  const thing = things.get(b.id) as NewBuilding | undefined;
  const shape = shapeOf(f, b.id);
  const units = Math.max(0, thing?.homesPermitted ?? thing?.homes ?? 0);
  const massing = massingOf(f, shape, b.lots, units);
  const cell = cellOf(f.shapes.lots[b.lots[0]].anchor);
  return b.slots.map((s, i) => {
    const id = slotId(b.id, i);
    return {
      cell,
      window: s.window,
      grounds: shape?.parts.map((p) => p.ground),
      input: {
        schedule: scheduleOf(
          id,
          b.lots,
          s.stages,
          endOf(s, thing),
          s.window[0],
          units,
          massing.stories
        ),
        massings: [massing],
        pickParcelId: b.lots[0],
        buildDays: s.buildDays
      }
    };
  });
}

/** A Planning outline's slots, one per window: its lots' rings, flat, in the planning tint. */
function outlineSlots(f: HistoryFile, o: PlanningOutline, homes: number): SlotItem[] {
  const lots = o.lots.filter((lot) => f.shapes.lots[lot]);
  const massing = massingOf(f, undefined, lots, homes);
  const cell = cellOf(f.shapes.lots[lots[0]].anchor);
  return o.windows.map(([from, to], i) => {
    const id = slotId(o.thing, i);
    return {
      cell,
      window: [from, to],
      input: {
        schedule: scheduleOf(id, lots, { filed: from }, { kind: 'open' }, from, homes, 0),
        massings: [massing],
        pickParcelId: lots[0],
        buildDays: medianBuildDays(null)
      }
    };
  });
}

/** Throws where a slot was packed in other parts than its grounds are given for. */
function checkGrounds(cell: TimedPackedCell, itemOf: ReadonlyMap<string, SlotItem>): void {
  const parts = new Uint32Array(cell.slotProjectIds.length);
  for (const slot of cell.partSlot) parts[slot]++;
  cell.slotProjectIds.forEach((id, slot) => {
    const given = itemOf.get(id)!.grounds?.length ?? parts[slot];
    if (given !== parts[slot])
      throw new Error(`feed: slot ${id} has ${parts[slot]} parts for ${given} grounds`);
  });
}

/**
 * Packs the slots by cell, each cell's slots in id order and split at SLOTS_PER_CELL, cells in
 * id order. A part's window ends where its slot's does: the slot leaves the map on that day (its
 * building's drawnUntil, a stall, or an outline leaving), with whatever look it had, so a
 * hand-over to the tile building shows no dying ghost. A copied part takes its stored ground, so
 * that building stands where it did.
 */
function packSlots(items: SlotItem[]): TimedPackedCell[] {
  const byCell = new Map<string, SlotItem[]>();
  for (const item of items) {
    const list = byCell.get(item.cell) ?? [];
    list.push(item);
    byCell.set(item.cell, list);
  }
  const cells: TimedPackedCell[] = [];
  for (const key of [...byCell.keys()].sort()) {
    const list = byCell
      .get(key)!
      .sort((x, y) => (x.input.schedule.projectId < y.input.schedule.projectId ? -1 : 1));
    for (let k = 0; k * SLOTS_PER_CELL < list.length; k++) {
      const chunk = list.slice(k * SLOTS_PER_CELL, (k + 1) * SLOTS_PER_CELL);
      const cell = packTimedCell(
        k === 0 ? key : `${key}-${k}`,
        chunk.map((i) => i.input)
      );
      const itemOf = new Map(chunk.map((i) => [i.input.schedule.projectId, i]));
      checkGrounds(cell, itemOf);
      const grounds: (Ground | undefined)[] = [];
      for (let p = 0, first = 0; p < cell.partCount; p++) {
        if (cell.partSlot[p] !== cell.partSlot[first]) first = p;
        const item = itemOf.get(cell.slotProjectIds[cell.partSlot[p]])!;
        cell.partWindow[2 * p + 1] = item.window[1];
        grounds.push(item.grounds?.[p - first]);
      }
      const partGroundM = groundsOf(grounds);
      cells.push(partGroundM ? { ...cell, partGroundM } : cell);
    }
  }
  return cells;
}

interface LookRow {
  kind: number;
  from: Day;
  to: Day;
  ring: Ring;
  anchor: [number, number];
  baseM: number;
  topM: number;
  floors: number;
  homes: number;
  markOf: number;
  project: string;
  lot: string;
  ground?: Ground;
}

const STALLED_KINDS = new Set<number>([LOT_LOOK.slab, LOT_LOOK.stalledFloors, LOT_LOOK.unbuilt]);
const isStalled = (l: LotLook) =>
  STALLED_KINDS.has(l.kind) ||
  (l.kind === LOT_LOOK.mark && (l.markOf === LOT_LOOK.slab || l.markOf === LOT_LOOK.stalledFloors));

/** The most whole floors, up to `floors`, whose top is at or under `topM`. */
function floorsUnder(floors: number, topM: number): number {
  let k = floors;
  while (k > 0 && floorsTopM(k) > topM + 1e-6) k--;
  return k;
}

/**
 * A stalled look's records, drawn once, on its building's first lot, one mark. A building of
 * known shape: per part of its shape, the floors up to that part's own top by whole floors (a
 * part under one floor, or a stall with none, the slab) and the unbuilt outline from there to the
 * part's top where something is left to build. A building with no known shape (none, or the
 * lot's ring): the slab on its lots' rings, no outline, whatever its floors; the panel gives them.
 * A copied part's records have its stored ground, the mark the first part's.
 */
function stalledRows(
  f: HistoryFile,
  b: BuildingPlan,
  l: LotLook,
  anchor: [number, number]
): LookRow[] {
  const shape = shapeOf(f, b.id);
  const parts = partsOf(f, shape, b.lots);
  const flat = flatShape(shape);
  const floors = Math.min(255, l.floors ?? 0);
  const row = (kind: number, on: DrawnPart, baseM: number, topM: number, n = 0): LookRow => ({
    kind,
    from: l.from,
    to: l.to,
    ring: normaliseRing(on.ring),
    ground: on.ground,
    anchor,
    baseM,
    topM,
    floors: n,
    homes: 0,
    markOf: kind === LOT_LOOK.mark ? (l.markOf ?? 0) : 0,
    project: l.project,
    lot: b.lots[0]
  });
  // The floors each part shows: none where the shape is unknown.
  const shown = parts.map((p) => (flat ? 0 : floorsUnder(floors, p.topM)));
  if (l.kind === LOT_LOOK.mark) {
    const mark = row(LOT_LOOK.mark, parts[0], 0, 0);
    if (shown.every((n) => n === 0)) mark.markOf = LOT_LOOK.slab;
    return [mark];
  }
  if (l.kind === LOT_LOOK.slab || l.kind === LOT_LOOK.stalledFloors)
    return parts.map((p, k) =>
      shown[k] > 0
        ? row(LOT_LOOK.stalledFloors, p, 0, floorsTopM(shown[k]), shown[k])
        : row(LOT_LOOK.slab, p, 0, 0)
    );
  // The unbuilt outline: per part, only where something is left above what is drawn.
  if (flat) return [];
  return parts.flatMap((p, k) => {
    const base = floorsTopM(shown[k]);
    return p.topM > base ? [row(LOT_LOOK.unbuilt, p, base, p.topM, shown[k])] : [];
  });
}

/** What stands on a lot on a day, metres: the tile building if it stands, the buildings drawn. */
function standingTopM(
  f: HistoryFile,
  plan: HistoryPlan,
  things: Map<string, Thing>,
  lot: string,
  day: Day
): number {
  const hidden = plan.lots
    .get(lot)!
    .hide.some((h) => h.day <= day && (h.until === undefined || day < h.until));
  let top = hidden ? 0 : (f.shapes.lots[lot].tileTopM ?? 0);
  for (const b of plan.buildings) {
    if (b.shared || !b.lots.includes(lot)) continue;
    if (!b.slots.some((s) => s.window[0] <= day && day < s.window[1])) continue;
    for (const p of partsOf(f, shapeOf(f, b.id), b.lots)) top = Math.max(top, p.topM);
  }
  return top > 0 ? top : TAG_TOP_M;
}

function lookRows(
  f: HistoryFile,
  plan: HistoryPlan,
  things: Map<string, Thing>,
  lots: string[]
): LookRow[] {
  const rows: LookRow[] = [];
  // A stalled look names its building (ruling R92): buildings of one project can share a first
  // lot and a stall's days, and each is drawn.
  const byId = new Map(plan.buildings.map((b) => [b.id, b]));
  for (const lot of lots) {
    const shape = f.shapes.lots[lot];
    const anchor = shape.anchor;
    const ring = normaliseRing(ringOf(shape.ring, anchor));
    for (const l of plan.lots.get(lot)!.looks) {
      if (!(l.to > l.from)) continue;
      if (isStalled(l)) {
        // Drawn once, from the building's first lot; never without its building.
        const b = l.building === undefined ? undefined : byId.get(l.building);
        if (b && !b.shared && b.lots[0] === lot) rows.push(...stalledRows(f, b, l, anchor));
        continue;
      }
      rows.push({
        kind: l.kind,
        from: l.from,
        to: l.to,
        ring,
        anchor,
        baseM: 0,
        topM: l.kind === LOT_LOOK.tag ? standingTopM(f, plan, things, lot, l.from) : 0,
        floors: 0,
        homes: l.homes ?? 0,
        markOf: l.markOf ?? 0,
        project: l.project,
        lot
      });
    }
  }
  return rows;
}

function lotLooksOf(rows: LookRow[]): LotLooks {
  const n = rows.length;
  const vertices = rows.reduce((sum, r) => sum + r.ring.length, 0);
  const groundM = groundsOf(rows.map((r) => r.ground));
  const l: LotLooks = {
    kind: new Uint8Array(n),
    from: new Float32Array(n),
    to: new Float32Array(n),
    startIndices: new Uint32Array(n + 1),
    positions: new Float64Array(2 * vertices),
    baseM: new Float32Array(n),
    topM: new Float32Array(n),
    floors: new Uint8Array(n),
    anchor: new Float32Array(2 * n),
    homes: new Int16Array(n),
    markOf: new Uint8Array(n),
    projectId: [],
    parcelId: [],
    ...(groundM ? { groundM } : {})
  };
  let v = 0;
  rows.forEach((r, i) => {
    l.kind[i] = r.kind;
    l.from[i] = r.from;
    l.to[i] = r.to;
    l.startIndices[i] = v;
    for (const [x, y] of r.ring) {
      l.positions[2 * v] = x;
      l.positions[2 * v + 1] = y;
      v++;
    }
    l.baseM[i] = r.baseM;
    l.topM[i] = r.topM;
    l.floors[i] = r.floors;
    l.anchor[2 * i] = r.anchor[0];
    l.anchor[2 * i + 1] = r.anchor[1];
    l.homes[i] = r.homes;
    l.markOf[i] = r.markOf;
    l.projectId.push(r.project);
    l.parcelId.push(r.lot);
  });
  l.startIndices[n] = v;
  return l;
}

/**
 * The map's input for a page file: revision 0, complete, no city feed. `plan`, where the caller
 * has made it already (`planHistory(f)`), is used rather than planned again.
 */
export function historyFeed(f: HistoryFile, plan: HistoryPlan = planHistory(f)): HistoryFeed {
  const things = new Map<string, Thing>();
  for (const p of f.record.projects) for (const t of p.things) things.set(t.id, t);
  const placed = (lots: string[]) => lots.length > 0 && f.shapes.lots[lots[0]] !== undefined;
  const slotOf = new Map<string, string>();
  const unplaced: string[] = [];
  const items: SlotItem[] = [];
  for (const b of plan.buildings) {
    if (b.slots.length === 0) continue;
    if (!placed(b.lots)) {
      unplaced.push(b.id);
      continue;
    }
    b.slots.forEach((_, i) => slotOf.set(slotId(b.id, i), b.project));
    items.push(...buildingSlots(f, b, things));
  }
  for (const o of plan.outlines) {
    const lots = o.lots.filter((lot) => f.shapes.lots[lot]);
    if (lots.length === 0) {
      unplaced.push(o.thing);
      continue;
    }
    const c = things.get(o.thing);
    const homes = c?.kind === 'case' ? c.homesAppliedFor : 0;
    o.windows.forEach((_, i) => slotOf.set(slotId(o.thing, i), o.project));
    items.push(...outlineSlots(f, { ...o, lots }, homes));
  }

  const lots = [...plan.lots.keys()].sort();
  // A lot's twins (the same tile building under another lot id) are hidden with it.
  const demolish: HideEntry[] = lots.flatMap((lot) => {
    const hide = plan.lots.get(lot)!.hide;
    const twins = f.shapes.lots[lot]?.twins ?? [];
    return [...hide, ...twins.flatMap((twin) => hide.map((h) => ({ ...h, parcelId: twin })))];
  });
  const drawnLots = lots.filter((lot) => {
    if (f.shapes.lots[lot]) return true;
    if (plan.lots.get(lot)!.looks.length > 0) unplaced.push(lot);
    return false;
  });
  const rows = lookRows(f, plan, things, drawnLots);
  // A look's projectId is its project's id. Slot ids are thing ids (`permit:`, `case:` ...) and
  // never a project's id: the build refuses a file where one is (`checkProjectIds`). Should one
  // come anyway, the look's own project wins, so the page still draws.
  for (const r of rows) slotOf.set(r.project, r.project);

  return {
    update: { revision: 0, cells: packSlots(items), removedCells: [], demolish, complete: true },
    looks: lotLooksOf(rows),
    slotOf,
    hideLots: [...new Set(demolish.map((h) => h.parcelId))].sort(),
    unplaced
  };
}
