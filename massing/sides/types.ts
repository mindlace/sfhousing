import type { Pt } from '../geom/frame';
import type { Lot } from '../population/types';

export type SideLabel = 'street' | 'side' | 'rear';
export type SideRole = 'front' | 'back' | 'left' | 'right';

/** A run of edges of a lot's outer ring with one label and one direction. */
export interface Side {
  index: number;
  label: SideLabel;
  /** Where the side faces, from the lot's front: the frame's, or the longest side's on a fallback. */
  role: SideRole;
  /** Edge indices of lot.outer, in ring order; consecutive, wrapping. */
  edges: number[];
  /**
   * The side's points, frame coordinates, in ring order: the outline with kinks under
   * SIDES.kinkM taken out, from the first edge's start to the last edge's end.
   */
  path: Pt[];
  /** The length of `path`, the range of along in its coordinates. */
  lengthM: number;
  /** Outward unit normal of the whole side, frame coordinates. */
  normal: Pt;
}

export interface LabelledLot {
  lot: Lot;
  sides: Side[];
}
