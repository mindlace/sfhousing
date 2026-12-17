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
  /**
   * ...or it is a high-rise: this many stories or more and at least as tall as its longer side.
   */
  towerHighStories: 22,
  /** A stepped top's plate is under this share of the plate below. */
  stepShare: 0.8,
  /** And set back from that plate's street face by this much, or inside it on every side. */
  stepBackM: 1.5,
  /** A bar ends where the built share falls under this share of its peak. */
  barDrop: 0.5,
  /**
   * A deep block holds a solid core this far across both ways (a disc), so its middle is far
   * from light: the depth a street bar takes light within.
   */
  barLitDepthM: 25,
  /**
   * A hole enclosed by a mass no wider than this (inscribed) is a light well, solid for the
   * deep-block test only: too narrow to light a plan.
   */
  wellMaxM: 4,
  /** A piece of a mass left outside the core, all within this of it, joins the deep block. */
  coreReachM: 8,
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
 * How a part may change when it is not one of a run, frozen from group 0's library: a kind is
 * stretched when real parts of it come in many lengths, the p95 of its long-axis size 3 times its
 * p5 or more; else kept. The long axis is the one the part runs along: frontage for street bars,
 * deep blocks and bases, the run back for side wings, the width across the lot for rear bars, the
 * longer side for the rest. Only towers are kept (20.5 to 56.0 m, 2.7 times); the figures are in
 * docs/dev/massing-judge.md ("Parts").
 */
export const CHANGE_BY_KIND: Record<PartKind, Change> = {
  'street-bar': 'stretched',
  'deep-block': 'stretched',
  'side-wing': 'stretched',
  'rear-bar': 'stretched',
  base: 'stretched',
  tower: 'kept',
  'stepped-top': 'stretched',
  court: 'stretched',
  'rear-yard': 'stretched',
  other: 'stretched'
};

export const OPEN_KINDS: readonly PartKind[] = ['court', 'rear-yard'];

/** A part with floor: everything but courts and rear yards. */
export const isBuilt = (p: Part): boolean => !OPEN_KINDS.includes(p.kind);

export const isBuiltKind = (kind: PartKind): boolean => !OPEN_KINDS.includes(kind);
