import type { FaceFeatureKind } from '../geom/faces';
import type { SideLabel, SideRole } from '../sides/types';

/**
 * A side of a lot. `nth` is its place among the lot's sides of the same label and role, counted
 * round the ring from the front side (0 for the first). A builder resolves a reference on another
 * lot to the side with the same label, role and `nth`, or the last such side when there are fewer.
 */
export interface SideRef {
  label: SideLabel;
  role: SideRole;
  nth: number;
}
/** A point in a side's coordinates: along as a share of the side's length, in as metres. */
export interface SideShare {
  alongShare: number;
  inM: number;
}
/**
 * A polygon of an outline in a side's coordinates: its outer ring, then its holes. A ring is
 * simplified at `OUTLINE_SIMPLIFY_M` only as far as it keeps its area within 2%.
 */
export type OutlinePolygon = SideShare[][];
/**
 * A lower step of a part: where the building's columns inside the part stop below its top, grouped
 * by story count. `stories` counts as the part's own do (its top is the part's top less the
 * difference); `outline` is that ground in the part's side coordinates, the same form and area
 * guard as the part's outline. The rest of the part stands at its own height.
 */
export interface PartStep {
  stories: number;
  outline: OutlinePolygon[];
}
/** One copy of a repeated band, read where it stands: its own place, outline and steps. */
export interface RepeatCopy {
  fromShare: number;
  toShare: number;
  fromEndM: number;
  toEndM: number;
  inM: number;
  depthM: number;
  outline?: OutlinePolygon[];
  steps?: PartStep[];
}
export type BandKind = 'street-bar' | 'rear-bar' | 'side-wing' | 'deep-block';
export interface BandPart {
  kind: BandKind;
  side: SideRef;
  /** Along the side, from its first point: as shares of its length and as metres from each end. */
  fromShare: number;
  toShare: number;
  fromEndM: number;
  toEndM: number;
  /** In from the side, metres: where the part starts and how deep it is. */
  inM: number;
  depthM: number;
  fromStory: number;
  stories: number;
  /** Index in Layout.parts of the part it stands on; null on the ground. */
  on: number | null;
  /**
   * A run of like copies along the side: their count, the median clear gap, the source side's
   * length (m) and every copy as read, first along the side first (the first is this band's own
   * numbers). The reader always gives `sideM` and `copies`; a layout made by hand may leave them
   * out, and is then laid out as `count` copies of the first, `gapM` apart.
   */
  repeat: { count: number; gapM: number; sideM?: number; copies?: RepeatCopy[] } | null;
  /** 0 for the part's own side; 1, 2 ... for the pieces of one that turns a corner. */
  piece: number;
  /** Vertices of the part (piece 0 only) that no side holds; they are not in the numbers. */
  unplaced: number;
  /**
   * The piece's own ground as polygons (each block, its holes kept) in its side's coordinates,
   * within 2% of its area; the builder uses it in place of the box. Omitted when the piece is its
   * box within 2% of area.
   */
  outline?: OutlinePolygon[];
  /** Lower steps; omitted on a part of one height. */
  steps?: PartStep[];
}
export interface BasePart {
  kind: 'base';
  /** The side the base is read on: its `outline` is in this side's coordinates. */
  side: SideRef;
  /** As a band's: the base's own ground (a U round a court, separate blocks), omitted when it is
   * its box. */
  outline?: OutlinePolygon[];
  /** Lower steps, as a band's (a base with steps always carries its outline). */
  steps?: PartStep[];
  /**
   * The base's own ground on its source lot (m²), given with an outline: the builder keeps the
   * base within `BASE_GROWTH_MOST` times it on any lot. A layout made by hand may leave it out.
   */
  groundM2?: number;
  /** Least distance in from the nearest side of each label the lot has, metres. */
  backFrom: Partial<Record<SideLabel, number>>;
  stories: number;
}
export interface PlatePart {
  kind: 'tower' | 'stepped-top';
  widthM: number;
  depthM: number; // along and in from `side`
  side: SideRef;
  centre: SideShare;
  on: number | null;
  fromStory: number;
  stories: number;
  /** Vertices of the plate the side does not hold; they are not in the numbers. */
  unplaced: number;
  /** As a band's, in `side`'s coordinates; omitted when the plate is its box within 2% (and has
   * no steps). */
  outline?: OutlinePolygon[];
  /** Lower steps, as a band's. */
  steps?: PartStep[];
}
export type LayoutPart = BandPart | BasePart | PlatePart;
export interface OpenGround {
  /** Depth of the rear yard in from the back side; null with none. */
  rearYardM: number | null;
  courts: {
    side: SideRef;
    centre: SideShare;
    widthM: number;
    depthM: number;
    /** Walled by building on every side of its box in the cut; only these are cut by a builder. */
    enclosed: boolean;
  }[];
}
export interface FaceFeatureRead {
  kind: FaceFeatureKind;
  widthM: number;
  depthM: number;
  atShare: number;
}
export interface FaceFlair {
  side: SideRef;
  /** isFlair features and isEdgeJog steps of the face, in order along it. */
  features: FaceFeatureRead[];
  /** Median gap between the middles of like flair features; null with fewer than two. */
  pitchM: number | null;
}
/**
 * Plain numbers about the lot a layout was read on, for choosing sides on another
 * (`resolveSide`): nothing about the building.
 */
export interface SourceLot {
  /** The length of each side a part or court references, m, by `sideKey`. */
  sideLengthsM: Record<string, number>;
}
export interface Layout {
  sourceId: string;
  parts: LayoutPart[];
  open: OpenGround;
  flair: FaceFlair[];
  /**
   * The small roof parts only (`isSmallRoofPart`): the larger steps are plates in `parts`.
   */
  roofParts: { areaM2: number; riseStories: number }[];
  floorM2: number;
  peakStories: number;
  /** Vertices of band parts, plates and courts that no side holds, in all. */
  unplaced: number;
  /** The source lot's numbers; the reader always gives them, a layout made by hand may not. */
  source?: SourceLot;
}
