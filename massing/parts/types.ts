import type { Fitted } from '../judge/fitted';
import type { BandIndex } from '../population/types';

/** What a part of a building offers; `other` is what no rule takes. */
export type PartKind =
  | 'street-bar'
  | 'deep-block'
  | 'side-wing'
  | 'rear-bar'
  | 'base'
  | 'tower'
  | 'stepped-top'
  | 'court'
  | 'rear-yard'
  | 'other';

export type Change = 'kept' | 'stretched' | 'repeated';

export interface Part {
  kind: PartKind;
  cells: Uint32Array;
  fromStory: number;
  toStory: number;
  floorAreaM2: number;
  widthM: number;
  depthM: number;
  plateM2: number;
  frontageM: number;
  litSides: ('street' | 'yard' | 'court' | 'rear' | 'all')[];
  joins: number[];
  homesHeld: number;
  change: Change;
}

export interface PartCut {
  parts: Part[];
  voxelPart: Int16Array /* cell * maxStories + story */;
  /** Of gridFloorAreaM2. */
  otherShare: number;
}

export interface PartRecord {
  buildingId: string;
  band: BandIndex;
  kind: PartKind;
  widthM: number;
  depthM: number;
  stories: number;
  change: Change;
}

/** Library p5 to p95. */
export interface PartRanges extends Fitted {
  byKind: Record<
    PartKind,
    { widthM: [number, number]; depthM: [number, number]; stories: [number, number] }
  >;
}
