import type { FaceFeatureKind } from '../geom/faces';
import type { SidePoint } from '../sides/coords';
import type { SideLabel, SideRole } from '../sides/types';

export interface SideRef {
  label: SideLabel;
  role: SideRole;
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
  repeat: { count: number; gapM: number } | null;
}
export interface BasePart {
  kind: 'base';
  /** Least distance in from the nearest side of each label the lot has, metres. */
  backFrom: Partial<Record<SideLabel, number>>;
  stories: number;
}
export interface PlatePart {
  kind: 'tower' | 'stepped-top';
  widthM: number;
  depthM: number; // along and in from `side`
  side: SideRef;
  centre: SidePoint;
  on: number | null;
  fromStory: number;
  stories: number;
}
export type LayoutPart = BandPart | BasePart | PlatePart;
export interface OpenGround {
  /** Depth of the rear yard in from the back side; null with none. */
  rearYardM: number | null;
  courts: { side: SideRef; centre: SidePoint; widthM: number; depthM: number }[];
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
export interface Layout {
  sourceId: string;
  parts: LayoutPart[];
  open: OpenGround;
  flair: FaceFlair[];
  roofParts: { areaM2: number; riseStories: number }[];
  floorM2: number;
  peakStories: number;
}
