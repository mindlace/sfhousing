import type { Frame, Pt, Ring } from '../geom/frame';
import type { Massing } from '../geom/massing';

/** Size bands by floor area. */
export const BANDS = [
  { id: 'under-500', minM2: 0, maxM2: 500 },
  { id: '500-3000', minM2: 500, maxM2: 3000 },
  { id: '3000-10000', minM2: 3000, maxM2: 10000 },
  { id: '10000-plus', minM2: 10000, maxM2: Infinity }
] as const;
export type BandIndex = 0 | 1 | 2 | 3;
export const ERAS = ['1901-1945', '1946-1989', '1990-2022'] as const;
export type Era = (typeof ERAS)[number];
export type ShapeSource = 'building-boxes';

/**
 * What measuring a building reads of its lot, and all of it: the measuring functions take this
 * type, and the measuring memo keys on a value of it, so a measure that reads another field of
 * the lot does not compile.
 */
export type MeasuredLot = Pick<Lot, 'outer' | 'streetSides' | 'areaM2' | 'neighbours'>;

/** A map lot (one `parcels` row of `10_parcels.sql`), turned to face its street. */
export interface Lot {
  id: string;
  /** The map lot whose outline, label point and block this is: the id, or the largest twin. */
  outlineId: string;
  block: string;
  /** The largest part's outer ring in the lot's frame, CCW. */
  outer: Ring;
  /** Every part's rings in the frame, as a region (outers CCW, holes CW). */
  rings: Ring[];
  areaM2: number;
  /** One per edge of `outer`: edge i runs from outer[i] to outer[i + 1]. */
  streetSides: boolean[];
  /** No side faced a street: the front is the longest side, marked as a street side. */
  frameFallback: boolean;
  frame: Frame;
  label7131: Pt;
  labelLngLat: Pt;
  centre7131: Pt;
  neighbourhood: string;
  /** Buildings on adjoining lots, in this lot's frame, at DETAIL. */
  neighbours: Massing;
  /** The map lot each column of `neighbours` stands on, in order. */
  neighbourLots: string[];
}

export interface RealBuilding {
  id: string /* = lot id */;
  lot: Lot;
  homesRoll: number;
  year: number;
  era: Era;
  floorAreaM2: number;
  band: BandIndex;
  group: 0 | 1 | 2 | 3 | 4;
  homesFrom: 'roll' | 'completions';
  useClass: 'residential' | 'residential-hotel';
  source: ShapeSource;
  detail: string;
  /** In the lot's frame, at DETAIL. */
  massing: Massing;
  lidarIds: string[];
  /** Other map lots on the same ground, counted into this building. */
  twinIds: string[];
}

export type RemovalReason = 'no-lidar-shape' | 'under-20pct-built' | 'floor-per-home-outside';
export const REMOVAL_REASONS: readonly RemovalReason[] = [
  'no-lidar-shape',
  'under-20pct-built',
  'floor-per-home-outside'
];

export interface Removal {
  reason: RemovalReason;
  lotId: string;
}

/** The spec's table for one set of buildings. */
export interface BandEraTable {
  /** [band][era]. */
  byBandEra: number[][];
  /** Buildings 42 m or taller, by era. */
  tall42ByEra: number[];
  total: number;
  frameFallbacks: number;
  residentialHotels: number;
  completionsAdded: number;
  /** Buildings counted once over twin lots. */
  twinGroups: number;
}

export interface PopulationCounts {
  /** The whole filtered population, after the removals. */
  population: BandEraTable;
  sample: BandEraTable;
  /** Lots that passed the roll and completion rules, before the removals. */
  candidates: number;
  /** Lots added from the completion record, before the removals. */
  completionsAdded: number;
  removals: Record<RemovalReason, number>;
  /** Source rows refused where they were read, rows no lot takes and same-ground lots, by kind. */
  sourceCounts: Record<string, number>;
}

export interface Population {
  key: string;
  source: ShapeSource;
  detail: string;
  /** The sample: every large one, 600 per era in the small bands. */
  buildings: RealBuilding[];
  counts: PopulationCounts;
}

export function bandOf(floorAreaM2: number): BandIndex {
  const index = BANDS.findIndex((b) => floorAreaM2 >= b.minM2 && floorAreaM2 < b.maxM2);
  return (index < 0 ? 0 : index) as BandIndex;
}

export function eraOf(year: number): Era {
  if (year <= 1945) return '1901-1945';
  if (year <= 1989) return '1946-1989';
  return '1990-2022';
}
