// timelapse-render internal types (spec §2.1). None alters a T-row.
import type { BarMode, SimMapHandle, Theme } from '../types';
import type { ParcelId } from '$lib/data/parcel';
import type { Day } from '$lib/timelapse/time';

/** T7: what `setTimelineLookups` receives (T12 `chanceTable` and `typicalMonths` outputs). */
export type TimelineLookups = Parameters<SimMapHandle['setTimelineLookups']>[0];

export type PartState =
  'hidden' | 'planning' | 'permit' | 'ready' | 'constructing' | 'complete' | 'dying';

/**
 * CPU record of one part's GPU attributes (§4.2.1), in table order: `tlA` = partFrom, partTo,
 * ghostFrom, endDay; `tlB` = permitDay, readyDay, constructionDay, completeDay; `tlC` = endKind,
 * constructionTypicalDays, stories, groundFtfM. "Never" days are `OPEN_DAY`.
 */
export interface PartAttrs {
  partFrom: number;
  partTo: number;
  ghostFrom: number;
  endDay: number;
  permitDay: number;
  readyDay: number;
  constructionDay: number;
  completeDay: number;
  endKind: number;
  constructionTypicalDays: number;
  stories: number;
  groundFtfM: number;
}

/** `evalPart` result: solid below `zCutM`, ghost above. */
export interface PartEval {
  state: PartState;
  alpha: number;
  zCutM: number;
}

/**
 * CPU record of one stage bar (§4.4.2): one per (slot, revision) with parts. "Never" days are
 * `OPEN_DAY`. The per-segment arrays are `segCount` long, in `BAR_SEGMENTS` order, with
 * `preApplication` prepended when the slot entered it.
 */
export interface BarAttrs {
  projectId: string;
  parcelId: ParcelId; // the slot's pick parcel
  units: number; // final revision's units (declutter priority)
  pathway: number; // index into PATHWAYS
  anchor: [lng: number, lat: number, z: number];
  from: Day; // max(ghostFrom, revision from)
  to: Day; // min(revision to, barEnd)
  barEnd: Day;
  endDay: Day;
  endKind: number; // 0 open, 1 complete, 2 exit
  completeDay: Day;
  segCount: number;
  segEntry: number[]; // effective entry day per segment
  segTypicalDays: number[]; // typical days per segment; OPEN_DAY if unknown
  segRow: number[]; // chance texture row per segment
  minZoom: number; // declutter's zoom gate (Task 6); BAR_MIN_ZOOM until then
  policy: boolean; // slotFlags[s] !== 0: under the person's policy (wins declutter collisions)
}

/** `evalBar` result (§4.4). */
export interface BarEval {
  visible: boolean;
  fill: number; // 0..1
  segCount: number;
  chance: number | null;
  dead: boolean;
  alpha: number;
}

/** Debug hook snapshot. */
export interface TimelineSnapshot {
  revision: number;
  cells: number;
  parts: number;
  bars: number;
  day: number;
  demolish: { total: number; applied: number };
  pending: number;
  /** Cells installed since construction, cumulative, never reset. */
  installs: number;
  layerIds: string[];
  /** Policy marks in the halo layer; 0 without one (`setHalos(null)`). */
  marks: number;
  /** Marks `evalHalo` shows on the clock's day at the map's zoom. */
  marksShown: number;
  /** Installed slots with parts and a flag (`slotFlags[s] !== 0`), halos on or off. */
  flagged: number;
  /** Distinct installed slots with parts. */
  projects: number;
  /** Rows the city store holds a marker for (halos on or off). */
  cityMarkers: number;
  /** Of them, with a `SLOT_FLAG` bit. */
  cityFlagged: number;
  /** `setBarMode`'s mode ('street' until it is called). */
  barMode: BarMode;
  /**
   * Bars `evalBar` shows on the clock's day at the zoom at each anchor (`barZoomAt`), anchors in
   * the map's view; without a map view, every bar in time.
   */
  barsShown: number;
  /** Lot look records (`setLotLooks`); 0 without them. */
  looks: number;
  /**
   * Of them, shown on the clock's day at the zoom at each gate point (`lookShown`, `flatShown`,
   * `markShown`), gate points in the map's view; without a map view, every record in time at zoom
   * Infinity.
   */
  looksShown: number;
}

/** Shared mutable clock read by the extension's `draw`; `setTime` writes `day`. */
export interface TimelineClock {
  day: Day;
  theme: Theme;
  /**
   * The win's pulse while it runs (`pulseBuilt`), else null: a sweep from `centre` (lng, lat),
   * `startMs` to `startMs + durationMs` on the controller's clock; `nowMs` is the frame's time.
   */
  pulse: { centre: [number, number]; startMs: number; durationMs: number; nowMs: number } | null;
}
