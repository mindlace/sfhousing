import type { FeatureCollection } from 'geojson';
import type { Layer } from '@deck.gl/core';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { ParcelId } from '$lib/data/parcel';
import type { Manifest } from '$lib/data/manifest';
import type { BBox } from '$lib/plan';
import type { TypologyId } from '$lib/generator';
import type { TransitNetwork } from '$lib/data/transit';
import type { ViewPrefs } from '$lib/view/prefs';
import type { chanceTable, typicalMonths } from '$lib/timelapse/model';
import type { Day } from '$lib/timelapse/time';
import type { LimitOwner } from '$lib/sim/levers/source';
import type { MapGround } from './ground/map-ground';
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';

export type Theme = 'light' | 'dark';
export interface CameraFrame {
  center: [lng: number, lat: number];
  zoom: number;
  pitch: number;
  bearing: number;
}

/** I10 order. */
export const TYPOLOGY_ORDER = [
  'adu',
  'plex',
  'walkup',
  'podium',
  'midrise',
  'tower'
] as const satisfies readonly TypologyId[];

// Packed per-cell geometry. Built in the worker by packCell() (src/lib/map/pack.ts,
// pure, no DOM), posted to the main thread with every typed array transferred.
export interface PackedCell {
  cellId: string; // I12 chunks[].cellId
  parcelIds: ParcelId[]; // dense table; index = parcel slot
  parcelMeta: Uint32Array; // per parcel slot: [units, existingUnits, stories, typologyIdx]
  partCount: number;
  startIndices: Uint32Array; // length partCount + 1 (vertex index where each part starts; last = vertex count)
  positions: Float64Array; // [lng, lat]*, rings closed (last vertex repeats the first), CW
  partTopM: Float32Array; // per part: topM (ground-up rendering, §4.4)
  partSlot: Uint32Array; // per part → parcel slot
  partAppearance: Uint8Array; // tone + 4 for a roof accent
  partTypology: Uint8Array; // per part → index into TYPOLOGY_ORDER (I10 order)
  partGroundM?: Float32Array; // two a part: its stored ground and the lowest point of it, NaN for none
}

/** Bits of `TimedPackedCell.slotFlags`. */
export const SLOT_FLAG = { zoning: 1, money: 2 } as const;

/**
 * T7: a packed cell whose parts and slots carry the timelapse's time data.
 * `parcelMeta` rows describe the slot's final revision.
 */
export interface TimedPackedCell extends PackedCell {
  slotProjectIds: string[]; // render slots are keyed by project; parcelIds may repeat across slots
  partWindow: Float32Array; // per part: [fromDay, toDay) the part's revision is current; toDay = OPEN_DAY if open
  slotStages: Float32Array; // per slot: STAGE_ORDER.length entry days, NaN = never
  slotEnd: Float32Array; // per slot: [endDay, endKind] (0 open, 1 complete, 2 exit)
  slotPathway: Uint8Array; // index into ['discretionary','streamlined','permitOnly']
  slotCohort: Uint8Array; // per slot: 0 = fresh (new projects' lookups), 1 = in flight
  slotFlags?: Uint8Array; // per slot: SLOT_FLAG bits; absent (older producers, fixtures) = none
  /** Per slot: construction days to fill floors to FLOOR_CAP, overriding the lookups; NaN: lookups. Absent = lookups. */
  slotBuildDays?: Float32Array;
}

/** Index of a day in `CityDelta.days`, 3 per row. */
export const CITY_DAY = { approved: 0, started: 1, completed: 2 } as const;

/**
 * The citywide feed (map-citywide slice 6): one marker per project row the plan world holds that
 * has a T11 lot, loaded cell or not. Revision 0: every marker. Later: the rows that changed.
 */
export interface CityDelta {
  rows: number; // the world's row count now: markers at rows >= this are dropped
  /**
   * The drop floor (after a rewind; never in revision 0, which replaces every marker): before
   * applying this delta's rows, forget every marker at row >= from. Rows below it in the delta
   * are changed survivors; rows at or past it are re-created ones. Absent: nothing to forget.
   */
  from?: number;
  row: Int32Array; // changed rows, strictly ascending, each < rows
  lngLat: Float32Array; // 2 per changed row: the anchor lot's label point
  days: Float32Array; // 3 per changed row (CITY_DAY): NaN = not (yet)
  homes: Uint16Array; // per changed row: the final revision's units, capped at 65535
  /** Per changed row: the homes the project replaces after the dataset date, capped at 65535. 0 until it enters construction, and when it entered on or before the dataset date. */
  existing: Uint16Array;
  flags: Uint8Array; // per changed row: SLOT_FLAG bits
}

/** A lot's surveyed building is hidden on [day, until); `until` absent: from `day` on (today's). */
export interface HideEntry {
  parcelId: ParcelId;
  day: Day;
  until?: Day;
}

/** What a lot looks like between two days (docs/dev/map-interfaces.md "Lot looks"). */
export const LOT_LOOK = {
  before: 0,
  demolition: 1,
  cleared: 2,
  slab: 3,
  stalledFloors: 4,
  unbuilt: 5,
  tag: 6,
  mark: 7
} as const;
export type LotLookKind = (typeof LOT_LOOK)[keyof typeof LOT_LOOK];
/**
 * A mark's `markOf` for a building rising on a lot it shares with a standing building: the map
 * draws such a building as this mark alone (an upward triangle), at every zoom. No record has it
 * as its `kind`.
 */
export const SHARED_BUILDING_MARK = 9;

/**
 * The top of `floors` stalled floors above their base, metres: the generator's ground storey, then
 * its storeys (0 for none). A `stalledFloors` record's `topM` is its `baseM` plus this.
 */
export function floorsTopM(floors: number): number {
  return floors <= 0 ? 0 : GROUND_FTF_M + (floors - 1) * FTF_M;
}
/** How far a `stalledFloors` record's `topM` may miss its floors' top, metres. */
export const FLOORS_TOP_TOLERANCE_M = 0.1;

/** Struct of arrays, one entry per record; rings closed, CW, as PackedCell. */
export interface LotLooks {
  kind: Uint8Array; // LOT_LOOK
  from: Float32Array; // shown on [from, to); OPEN_DAY = open
  to: Float32Array;
  startIndices: Uint32Array; // records + 1, vertex index of each record's ring
  positions: Float64Array; // lng, lat
  baseM: Float32Array; // stalled floors' and the unbuilt wire's base
  topM: Float32Array; // their top; a tag's height
  floors: Uint8Array; // floor lines (stalledFloors)
  anchor: Float32Array; // lng, lat (marks, tags)
  homes: Int16Array; // a tag's gain or loss, never 0
  markOf: Uint8Array; // the look a mark stands for
  projectId: string[]; // picked as TimelinePick.projectId
  parcelId: ParcelId[];
  groundM?: Float32Array; // two a record, as PackedCell.partGroundM
}

/**
 * Throws a `RangeError` on a column of the wrong length, start indices that do not run from 0
 * up to the vertex count, a record with a NaN `from` or `to` or `from` after `to`, a kind above
 * `LOT_LOOK.mark`, a mark whose `markOf` is above `LOT_LOOK.stalledFloors` and not
 * `SHARED_BUILDING_MARK` (a mark stands for one of kinds 0 to 4 or a building on a shared lot: the
 * unbuilt outline has none, the stalled mark stands for the site; `markOf` is read on mark records
 * only), a tag of 0 homes (`homes` is read on tags only), or a
 * `stalledFloors` record whose `topM` is not its `baseM` plus `floorsTopM(floors)` to within
 * FLOORS_TOP_TOLERANCE_M.
 */
export function validateLotLooks(l: LotLooks): void {
  const n = l.kind.length;
  const want: [string, number, number][] = [
    ['from', l.from.length, n],
    ['to', l.to.length, n],
    ['startIndices', l.startIndices.length, n + 1],
    ['baseM', l.baseM.length, n],
    ['topM', l.topM.length, n],
    ['floors', l.floors.length, n],
    ['anchor', l.anchor.length, 2 * n],
    ['homes', l.homes.length, n],
    ['markOf', l.markOf.length, n],
    ['projectId', l.projectId.length, n],
    ['parcelId', l.parcelId.length, n]
  ];
  if (l.groundM) want.push(['groundM', l.groundM.length, 2 * n]);
  for (const [name, got, len] of want)
    if (got !== len) throw new RangeError(`lot looks: ${name} has ${got} entries, want ${len}`);
  const s = l.startIndices;
  if (s[0] !== 0 || 2 * s[n] !== l.positions.length)
    throw new RangeError(
      `lot looks: startIndices must run from 0 to ${l.positions.length / 2} vertices`
    );
  for (let i = 0; i < n; i++) {
    if (s[i + 1] < s[i]) throw new RangeError(`lot looks: startIndices fall at record ${i}`);
    if (Number.isNaN(l.from[i])) throw new RangeError(`lot looks: record ${i} has from NaN`);
    if (Number.isNaN(l.to[i])) throw new RangeError(`lot looks: record ${i} has to NaN`);
    if (l.from[i] > l.to[i])
      throw new RangeError(`lot looks: record ${i} has from ${l.from[i]} after to ${l.to[i]}`);
    if (l.kind[i] > LOT_LOOK.mark)
      throw new RangeError(`lot looks: record ${i} has kind ${l.kind[i]}, above ${LOT_LOOK.mark}`);
    if (
      l.kind[i] === LOT_LOOK.mark &&
      l.markOf[i] > LOT_LOOK.stalledFloors &&
      l.markOf[i] !== SHARED_BUILDING_MARK
    )
      throw new RangeError(
        `lot looks: mark record ${i} has markOf ${l.markOf[i]}, above ${LOT_LOOK.stalledFloors}`
      );
    if (l.kind[i] === LOT_LOOK.tag && l.homes[i] === 0)
      throw new RangeError(`lot looks: tag record ${i} has homes 0`);
    if (l.kind[i] === LOT_LOOK.stalledFloors) {
      const want = l.baseM[i] + floorsTopM(l.floors[i]);
      if (!(Math.abs(l.topM[i] - want) <= FLOORS_TOP_TOLERANCE_M))
        throw new RangeError(
          `lot looks: stalled floors record ${i} has topM ${l.topM[i]}, not its ${l.floors[i]} ` +
            `floors' top ${want.toFixed(2)}`
        );
    }
  }
}

/** T7: one timeline message (timelapse worker → SimMap). */
export interface TimelineUpdate {
  revision: number; // 0 = snapshot
  cells: TimedPackedCell[];
  removedCells: string[];
  demolish: HideEntry[]; // revision 0: the complete list (needs no geometry); later: entries newly known
  /** After revision 0: lots whose demolition no longer holds (applied before `demolish`). Ignored in revision 0. */
  restore?: ParcelId[];
  swap?: true; // revision 0 only: install over the cells on the map instead of clearing them
  complete?: boolean; // the run has packed every loaded cell (the timeline worker sets it)
  city?: CityDelta; // absent: no marker changed (and, in a revision 0, no feed: the page clears it)
}

/**
 * One message per worker revision (worker host → SimMap).
 *
 * Any size is safe to send as one update: a whole-city repaint, undo or erase included. map-view
 * applies an update in slices, one per animation frame. A slice closes at 2,000 hide ids or 4
 * cells (repacked + removed), whichever comes first, and a cell is never split (`planSlices`,
 * spec §4.5, §4.12). Each `hide.add` id is applied with the cell whose packs hold it, and each
 * `hide.remove` id with the cell that held the parcel in the previous revision. So an existing
 * building is never hidden before its replacement layer exists, and it is restored in the same
 * frame its generated replacement disappears. Updates small enough for one slice (≤ 2,000 ids and
 * ≤ 4 cells) apply synchronously in `applyGenerated`. Later updates queue behind earlier slices.
 */
export interface GeneratedUpdate {
  revision: number; // strictly +1 per message; 0 = full snapshot
  cells: { settled: PackedCell; rising: PackedCell | null }[]; // full repack of each touched cell
  removedCells: string[]; // cells that now hold no generated building
  hide: { add: ParcelId[]; remove: ParcelId[] }; // replacesExisting diff vs previous revision
}
export type ChunkStatus = 'loading' | 'ready' | 'error';

export interface SimMapHandle {
  /** The current map's ground: another object once a new manifest makes the map again. */
  readonly ground: MapGround;
  applyGenerated(u: GeneratedUpdate): void;
  setChunkStatus(cellId: string, s: ChunkStatus): void;
  setPanEnabled(enabled: boolean): void; // brush-tool: false in paint mode
  setBottomInset(px: number): void; // mobile sheets → map.setPadding
  getMap(): MapLibreMap | null; // brush-tool projects its ring
  /**
   * The place of the drawn ground at canvas CSS px; null where none is drawn (in the sky, before
   * the first frame) and before the map. A flat map gives its own `unproject`.
   */
  groundAtPixel(x: number, y: number): [lng: number, lat: number] | null;
  /**
   * Whether no hill hides the ground at a place as it is drawn now, by one ray cast; buildings do
   * not count. True where nothing says otherwise: off the view, on a flat map, before the ground.
   */
  groundInSight(lng: number, lat: number): boolean;
  setOverlayLayers(layers: Layer[]): void; // I17: brush ring and swath; [] clears
  onResyncNeeded(cb: () => void): void; // revision gap → worker host sends revision 0
  applyTimeline(u: TimelineUpdate): void; // T7: timelapse-render step 1 implements it
  setTime(day: Day): void; // T7
  // T7. `inFlight` (Call 15): the lookups for slots with slotCohort 1; absent = they read the
  // fresh set (the top level, new projects').
  setTimelineLookups(l: TimelineLookupSet & { inFlight?: TimelineLookupSet }): void;
  /**
   * Halos on stage changes after `from` (the dataset date) and marks on projects under your
   * policy; null (the default) draws none. Kept until the timeline controller exists, as setTime.
   */
  setHalos(o: { from: Day } | null): void;
  /**
   * 'street' (the default): today's bars, from zoom 15, growing to 48 by 8 px. 'far': from zoom
   * 12 at 32 by 6 px at every zoom. Kept until the timeline controller exists, as setTime.
   */
  setBarMode(mode: BarMode): void;
  /**
   * The win's pulse: the homes built in the run rise by a third and settle, as a sweep out from
   * `centre` over `durationMs` (docs/dev/map-interfaces.md "The win pulse"). A no-op before the
   * timeline controller exists; not kept for a later one, unlike setTime.
   */
  pulseBuilt(o: { centre: [lng: number, lat: number]; durationMs: number }): void;
  /**
   * The lots' looks between two days (docs/dev/map-interfaces.md "Lot looks"); null (the
   * default) draws none. `validateLotLooks` runs first: a `RangeError` keeps nothing. Kept until
   * the timeline controller exists, as setTime. Only the history page sends it.
   */
  setLotLooks(l: LotLooks | null): void;
  /** Map slot id → project id (the history feed's slotOf), so a project model stands in for every slot; null: slot ids are project ids. */
  setSlotProjects(m: ReadonlyMap<string, string> | null): void;
  /** The paint preview: the pack at opacity, drawn and never picked; null clears. Opacity alone posts nothing. */
  setPreview(p: { pack: PackedCell; opacity: number } | null): void;
  /**
   * Collapse the credit now, opened by hand or not, unless focus is inside it (Paint's strip
   * appearing); a no-op before the map.
   */
  collapseCredit(): void;
}

/** How the progress bars draw (docs/dev/map-interfaces.md "Bar modes"). */
export type BarMode = 'street' | 'far' | 'off';

/** T7: one set of timeline lookups (T12 `chanceTable` and `typicalMonths` outputs). */
export interface TimelineLookupSet {
  chance: ReturnType<typeof chanceTable>;
  typicalMonths: ReturnType<typeof typicalMonths>;
}

/** The /sim tooltip's limits line: the plan's stories, what the lot's shape lets it build. */
export interface LotLimits {
  allowed: number;
  buildable: number | null;
  protected: boolean;
  /** The layer that sets `allowed` (a lever session only): a protected lot reads FZP. */
  owner?: LimitOwner;
}

export interface ParcelSummaryLike {
  parcelId: ParcelId;
  eligible: boolean;
  underwater?: boolean;
  existingUnits: number;
  generated: { typology: TypologyId; stories: number; units: number } | null;
  limits?: LotLimits;
}

export interface SimMapProps {
  manifest: Manifest;
  theme?: Theme;
  initialFrame?: CameraFrame | 'plan-bbox';
  planBBox?: BBox;
  requestParcelSummary?: (parcelId: ParcelId) => Promise<ParcelSummaryLike | null>;
  onRetryChunks?: () => void;
  onready?: (h: SimMapHandle) => void;
  /**
   * The map could not start, or stopped: no WebGL 2, a start-up error or a lost context. Its own
   * alert says so; called once each time it enters such a state.
   */
  onfailed?: () => void;
  /** Transit layer visibility (transit spec §6.3); default both on. */
  view?: ViewPrefs;
  /** Loads `manifest.transit`; tests inject. Default: fetch + decode. */
  fetchTransit?: (url: string) => Promise<TransitNetwork>;
  /**
   * Cars per household by zone at the playhead's month (`TimelineView.cars.zones[i]`, NaN for a
   * zone with no households); null for none. The cars layer draws it while `view.carsPerHousehold`.
   * Undefined (Paint, which shares the prefs record) keeps the layer off and fetches nothing.
   */
  carZones?: Float32Array | null;
  /** Loads `manifest.scenarios.fzp.carZones`; tests inject. Default: fetch + parse. */
  fetchCarZones?: (url: string) => Promise<FeatureCollection>;
  /**
   * T7: timeline part pick callback. When set, SimMap's built-in tooltip is suppressed over
   * timeline parts (implemented by timelapse-render step 1).
   */
  timelinePick?: (p: TimelinePick) => void;
  /**
   * A touch tap opens SimMap's own card (an existing building, a stop, a generated part) (default
   * true). /sim turns it off in Set Policy, where a tap selects a layer; turning it off closes an
   * open card. Hover tooltips and `timelinePick` reports are unaffected.
   */
  tapCards?: boolean;
  /**
   * How long the map's credit stays open once the map has loaded, ms (default: 0 in a VITE_E2E
   * build, else `CREDIT_SHOW_MS`, 5 s). 0 collapses it at once, when it is added.
   */
  creditShowMs?: number;
  /**
   * The history's hide lots: the parcels whose surveyed buildings the timeline's hide entries show
   * and hide (docs/dev/map-interfaces.md "The history's hide lots"). On the mesh layer a hide is
   * one texel of lot state and every lot draws in one opaque pass, so the input changes nothing
   * that is drawn. The simulation and Paint never send it.
   */
  historyLots?: readonly ParcelId[];
}

/**
 * T7: a timeline pick. A hit names the slot's project and pick parcel; a miss is
 * `{ projectId: null, kind }` (timelapse-render spec §4.8.1). `null` is never sent.
 */
export type TimelinePick =
  | { projectId: string; parcelId: ParcelId; x: number; y: number; kind: 'hover' | 'tap' }
  | { projectId: null; kind: 'hover' | 'tap' }; // a miss (§4.8.1)
