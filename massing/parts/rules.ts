import type { Change, Part, PartKind } from './types';

/**
 * The cut's rules, set by looking at group 0's library (groups 1 to 4) only and frozen; every
 * value is written in docs/dev/massing-judge.md ("Parts").
 */
export const PART_RULES = {
  /** A base is 1 to this many stories. */
  baseMaxStories: 2,
  /** Its plate holds at least this share of the built cells. */
  baseCover: 0.5,
  /** Taller parts stand on under this share of its plate... */
  baseCarry: 0.5,
  /** ...or on up to this share, when what stands on it rises towerRise stories or more. */
  baseCarryTall: 0.8,
  /** And rise at least this many stories above it. */
  baseRise: 2,
  /** A tower's plate: both sides this long or more. */
  towerMinSideM: 12,
  /** Its long side under this many times its short side. */
  towerMaxAspect: 2.5,
  /** Its plate fills at least this share of its bounding box (a cross plan fills about 0.45). */
  towerFill: 0.4,
  /**
   * It rises this many stories or more above the median of what is built round it; a stepped
   * top rises fewer.
   */
  towerRise: 4,
  /** Its rise is at least this many times its plate's short side: a compact plate rising well. */
  towerTall: 0.8,
  /** With nothing built round it (open ground), it rises this many stories or more. */
  towerAloneStories: 8,
  /** With no base, it holds under this share of the built cells... */
  towerMaxShare: 0.5,
  /** ...unless it has towerAloneStories and the building covers under this share of its lot. */
  towerAloneCover: 0.5,
  /** A stepped top's plate is under this share of the plate below. */
  stepShare: 0.8,
  /** And set back from that plate's street face by this much, or inside it on every side. */
  stepBackM: 1.5,
  /** A bar ends where the built share falls under this share of its peak. */
  barDrop: 0.5,
  /**
   * A street bar takes light from behind within this depth of its own front: a mass with more
   * building behind it here, on most of its length, is a deep block.
   */
  barLitDepthM: 25,
  /** A deep block is dark behind along this length or more (a row house is narrower). */
  deepMinWidthM: 20,
  /**
   * Street sides stand back to back when their directions' cosine is under minus this: facing
   * each other, or meeting at under 60 degrees. A bar turning a corner is not back to back.
   */
  backToBackCos: 0.5,
  /** A piece behind a street bar this shallow or less is the bar's ragged back edge. */
  barRaggedM: 3,
  /** Street sides whose directions agree this closely (a cosine) are one street side. */
  sameSide: 0.95,
  /** A street bar or a deep block starts within this of its street side. */
  barMaxSetbackM: 8,
  /** A rear bar starts within this of the rear: the back of the building, past its rear yard. */
  rearMaxSetbackM: 8,
  /** A rear bar shorter than deep still is one across this share of the lot where it stands. */
  rearAcross: 0.6,
  /** A side wing is a strip at most this wide, running back no shorter than it is wide. */
  wingMaxWidthM: 15,
  /** A piece of a bar, wing or the rest under this (DETAIL's roof part) joins its neighbour. */
  minPartM2: 20,
  /** Like parts (same kind and stories) whose plates differ by under this share are a run. */
  likeShare: 0.15,
  /** Open ground walled on this many sides or more is a court. */
  courtSides: 3
} as const;

/**
 * How a part may change when it is not one of a run. Set on group 0's library: a kind whose
 * size along its run (a street bar's or deep block's frontage, a wing's length back, a rear bar's
 * length, else the long side) spreads from p5 to p95 over twice as much as its size across is
 * stretched. None does now: street bars spread 7.8 times along against 4.3 across, since their
 * depth is their own and uncapped (narrow deep houses are bars). Every kind is kept.
 */
export const CHANGE_BY_KIND: Record<PartKind, Change> = {
  'street-bar': 'kept',
  'deep-block': 'kept',
  'side-wing': 'kept',
  'rear-bar': 'kept',
  base: 'kept',
  tower: 'kept',
  'stepped-top': 'kept',
  court: 'kept',
  'rear-yard': 'kept',
  other: 'kept'
};

export const OPEN_KINDS: readonly PartKind[] = ['court', 'rear-yard'];

/** A part with floor: everything but courts and rear yards. */
export const isBuilt = (p: Part): boolean => !OPEN_KINDS.includes(p.kind);

export const isBuiltKind = (kind: PartKind): boolean => !OPEN_KINDS.includes(kind);
