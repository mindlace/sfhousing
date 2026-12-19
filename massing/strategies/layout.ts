import { footprintOf } from '../geom/faces';
import { OUTSIDE_FRAME_MESSAGE } from '../geom/grid';
import { area } from '../geom/rings';
import { volumeColumns, type BorrowedPart, type Built, type Prism } from '../layout/build';
import {
  floorPerHomeRange,
  judgedMassingOf,
  nearCopyOfBuilding,
  outsideFloorPerHomeRange,
  type FloorPerHomeBands
} from '../judge/fitted';
import {
  fitHomes,
  fitLimitsFor,
  seatLayout,
  type FitStep,
  type Fitted,
  type FloorRange
} from '../layout/fit';
import { layoutOf } from '../layout/read';
import type { BandPart, LayoutPart } from '../layout/types';
import { meshOfPrisms, toModelSpace } from '../mesh/make';
import type { ModelMesh } from '../mesh/types';
import type { PiecePlacement } from '../pieces/types';
import { bandOf, type Lot, type RealBuilding } from '../population/types';
import { labelSides } from '../sides/label';
import type { LabelledLot, Side } from '../sides/types';
import { floorWanted } from './shared';
import { candidatesOf, peakOf, pickSource, streetBar, type Candidate } from './refit';
import type { Strategy, StrategyInput, StrategyOutput } from './types';

export type LayoutStage = 'volume' | 'pieces' | 'mixed';

/** How many more candidates are seated after the pick, looking for one inside the range. */
export const EXTRA_TRIES = 3;

/** A seated build keeps its footprint when it covers this share of its source's footprint. */
export const FOOTPRINT_KEPT_SHARE = 0.9;
/** And no more than this share of it: one over it has spread its source over the lot. */
export const FOOTPRINT_KEPT_MAX_SHARE = 1.5;

/** A build keeps its source's footprint: from FOOTPRINT_KEPT_SHARE to FOOTPRINT_KEPT_MAX_SHARE. */
export const keepsFootprint = (share: number): boolean =>
  share >= FOOTPRINT_KEPT_SHARE && share <= FOOTPRINT_KEPT_MAX_SHARE;

/**
 * The rule that kept the build: `footprint`, a seated candidate inside the range, not a copy of
 * its source and keeping its footprint (`keepsFootprint`); `range`, the first inside and not
 * a copy; `copy-fallback`, the first inside that is a copy when no candidate inside is measured
 * not a copy; `unmeasured`, the first inside when no candidate inside could be measured (the lot
 * does not lie in its frame); `range`, `copy-fallback` and `unmeasured` only among seats keeping
 * no more than FOOTPRINT_KEPT_MAX_SHARE of the footprint; `fitted`, the pick fitted into the range
 * when none is inside, or every one inside is over that share (a fit may itself keep over it);
 * `spread-fallback`, that fit when every seat inside was over that share and the fit is too: kept
 * for want of any other.
 */
export type KeptBy =
  'footprint' | 'range' | 'copy-fallback' | 'unmeasured' | 'fitted' | 'spread-fallback';

/** What the copy test reads of a build: a copy of its source, not one, or not measurable. */
export type CopyReading = 'copy' | 'not-copy' | 'unmeasured';

/** A fit step, `peak` (the start moved by the fit's own peak) or `none` (nothing moved). */
export type DescribedStep = FitStep | 'peak' | 'none';

/** The steps a fit is described by: never empty (`LayoutDescription.fitted`). */
export function describedSteps(fit: Fitted, seatedM2: number): DescribedStep[] {
  const steps: DescribedStep[] = [...(fit.startM2 !== seatedM2 ? ['peak' as const] : [])];
  steps.push(...fit.steps);
  return steps.length ? steps : ['none'];
}

export interface LayoutDescription {
  stage: LayoutStage;
  source: string;
  mirror: boolean;
  parts: LayoutPart[];
  pieces: PiecePlacement[];
  /** Words of each swap made ('cross-section street-bar from 0129017'). */
  swaps: string[];
  /** Ids of library buildings a part was borrowed from. */
  borrowed: string[];
  /**
   * False when the kept build is a candidate as seated; else what the fit of the pick did, at
   * least one step: `peak` first when the fit's peak (taken at the aim) lowered a part and so
   * moved its start (`startM2`, the floor before any step) from the floor as seated, which no
   * peak lowers; then the fit's own steps; `none` alone when nothing moved the floor (the fit is
   * then spent).
   */
  fitted: false | { steps: DescribedStep[]; startM2: number; spent: boolean; outOfBuilds: boolean };
  /**
   * The floor wanted (whole stories, `floorWanted`) and built (as the guard reads it: each
   * column's area times its top over STORY_M), the floor per home built and the range of floor
   * per home used (the library's for the band of the floor built).
   */
  floor: {
    wantedM2: number;
    builtM2: number;
    perHomeM2: number;
    perHomeLowM2: number;
    perHomeHighM2: number;
  };
  /** True when the street bar stood in for a layout that built nothing. */
  fallback: boolean;
  /**
   * Candidates seated: the pick, then the next by rank until one meets the first rule
   * (`footprint`), at most 4.
   */
  tried: number;
  /** The rule that kept the build (`KeptBy`). */
  kept: KeptBy;
  /** The kept build's footprint over its source's footprint (`footprintShare`). */
  footprintShare: number;
}

/**
 * The prisms to make the mesh from: the built volume, or the street bar's columns as prisms
 * (bottom 0) when the built volume has no prism.
 */
export function volumeOrFallback(built: Built, lot: Lot): { prisms: Prism[]; fallback: boolean } {
  if (built.prisms.length) return { prisms: built.prisms, fallback: false };
  const prisms = streetBar(lot).map((c, partIndex) => ({
    rings: c.rings,
    bottomM: 0,
    topM: c.topM,
    partIndex
  }));
  return { prisms, fallback: true };
}

const isBand = (part: LayoutPart): part is BandPart => 'fromShare' in part;

/**
 * The ids of the borrowed buildings whose part stands in the columns: the `borrowedFrom` of each
 * column the builder made from a borrowed part, each id once, in the order of the prisms.
 */
export function survivingBorrowed(columns: readonly Prism[]): string[] {
  const ids = new Set<string>();
  for (const prism of [...columns].sort((a, b) => a.partIndex - b.partIndex))
    if (prism.borrowedFrom !== undefined) ids.add(prism.borrowedFrom);
  return [...ids];
}

/** The candidates in the order they are seated: the pick, then the other kept ones by rank. */
export function candidateOrder(
  input: StrategyInput
): { order: Candidate[]; kept: readonly Candidate[] } | null {
  const pick = pickSource(input);
  if (!pick) return null;
  const { kept } = candidatesOf(input);
  const order = [pick, ...kept.filter((k) => k !== pick && k.rank !== pick.rank)].slice(
    0,
    1 + EXTRA_TRIES
  );
  return { order, kept };
}

/** Floor per home inside the library's range for the band the floor lands in (the guard's). */
export const insideRange = (floorM2: number, homes: number, bands: FloorPerHomeBands): boolean =>
  !outsideFloorPerHomeRange(floorM2 / homes, bandOf(floorM2), bands);

/**
 * The range of floor a seated floor is kept in or fitted into: the homes times the library's
 * range of floor per home for the band the floor lands in; when the floor is outside it and the
 * bound nearest lands in another band, that band's range.
 */
export function floorRangeFor(
  floorM2: number,
  homes: number,
  bands: FloorPerHomeBands
): FloorRange {
  const rangeIn = (floor: number): FloorRange => {
    const perHome = floorPerHomeRange(bands, bandOf(floor));
    return { lowM2: homes * perHome.lowM2, highM2: homes * perHome.highM2 };
  };
  const own = rangeIn(floorM2);
  if (floorM2 >= own.lowM2 && floorM2 <= own.highM2) return own;
  const nearest = floorM2 < own.lowM2 ? own.lowM2 : own.highM2;
  return bandOf(nearest) === bandOf(floorM2) ? own : rangeIn(nearest);
}

/**
 * One candidate's layout seated on the lot (`fit` null) or fitted into `fit.range`, borrowing a
 * street side's part from the kept candidates after it; the builder marks each prism of a
 * borrowed part with its source. Seated, no part is lowered: the source keeps its own stories.
 * Off the source's own lot the first build is cleaned of slivers (`cleanFirst`), seated or
 * fitted; on its own lot it is the builder's build, unchanged.
 * Fitted, the peak is refit's for the source and the floor aimed at (the bound nearest the
 * seated floor). The limits are the library's for the band of the floor aimed at (the floor
 * wanted when seated).
 */
export function placeCandidate(
  candidate: Candidate,
  kept: readonly Candidate[],
  input: StrategyInput,
  lot: LabelledLot,
  fit: { range: FloorRange; aimM2: number } | null
): Fitted {
  const layout = layoutOf(candidate.source);
  const later = kept.filter((k) => k.rank > candidate.rank);
  const handed = new Map<Side, BorrowedPart | null>();
  const borrow = (side: Side): BorrowedPart | null => {
    let found = handed.get(side);
    if (found === undefined) {
      found = null;
      for (const other of later) {
        const part = layoutOf(other.source).parts.find(
          (p): p is BandPart =>
            isBand(p) && p.side.label === side.label && p.side.role === side.role
        );
        if (part) {
          found = { ...part, borrowedFrom: other.source.id };
          break;
        }
      }
      handed.set(side, found);
    }
    return found;
  };
  const aimM2 = fit ? fit.aimM2 : floorWanted(input);
  const peak = fit ? peakOf(candidate.source, aimM2) : Infinity;
  const limits = fitLimitsFor(input.library, bandOf(aimM2), lot, peak);
  const opts = {
    mirror: candidate.mirror,
    borrow,
    cleanFirst: candidate.source.lot.id !== input.lot.id
  };
  return fit
    ? fitHomes(layout, lot, fit.range, limits, opts)
    : seatLayout(layout, lot, limits, opts);
}

const sourceFootprints = new WeakMap<RealBuilding, number>();

/** The ground of a build's columns over its source's footprint (`footprintOf` of its massing). */
export function footprintShare(columns: readonly Prism[], source: RealBuilding): number {
  let own = sourceFootprints.get(source);
  if (own === undefined) {
    own = area(footprintOf(source.massing));
    sourceFootprints.set(source, own);
  }
  const built = columns.reduce((sum, c) => sum + area(c.rings), 0);
  return own > 0 ? built / own : 0;
}

/**
 * The columns a build hands the judge: the fit's own (`Fitted.columns`, counted once), or, when
 * the build has no prism, the street bar's as prisms from the ground.
 */
function columnsOf(fitted: Fitted, lot: Lot): { columns: Prism[]; fallback: boolean } {
  if (fitted.built.prisms.length) return { columns: fitted.columns, fallback: false };
  const { prisms, fallback } = volumeOrFallback(fitted.built, lot);
  return { columns: volumeColumns(prisms), fallback };
}

/** The mesh of a build's columns in model space, as the run hands it to the judge. */
const meshOfColumns = (columns: readonly Prism[], lot: Lot): ModelMesh =>
  toModelSpace(meshOfPrisms(columns), lot);

/**
 * Whether a build is a near copy of its own source: the judge's near-copies test
 * (`nearCopyOfBuilding`, the one `score.ts` runs against the library) on the massing the judge
 * reads of the mesh (`judgedMassingOf`), against the source alone. `unmeasured` when the lot does
 * not lie in its frame, which the measures cannot read; any other error is thrown.
 */
export function copyOfSource(
  mesh: ModelMesh,
  source: RealBuilding,
  input: StrategyInput
): CopyReading {
  try {
    const massing = judgedMassingOf(mesh, input.lot);
    return nearCopyOfBuilding(massing, input.lot, input.homes, source, input.library)
      ? 'copy'
      : 'not-copy';
  } catch (error) {
    if (error instanceof Error && error.message === OUTSIDE_FRAME_MESSAGE) return 'unmeasured';
    throw error;
  }
}

/** A candidate as seated, inside the range, with what the rules read of it. */
interface Seat {
  candidate: Candidate;
  seated: Fitted;
  columns: Prism[];
  share: number;
  /** Made only for a candidate tested for a copy or kept. */
  mesh: ModelMesh | null;
  /** Null until the copy test is run: it runs only on a candidate that would be kept. */
  copy: CopyReading | null;
}

/**
 * The kept one of the seats inside the range when none met the first rule, among those keeping no
 * more than FOOTPRINT_KEPT_MAX_SHARE of their source's footprint: the first measured not a copy
 * (`range`), else the first measured a copy (`copy-fallback`), else the first (`unmeasured`).
 * `reading` is asked in order and only as far as the choice needs. Null with no seat, and when
 * every seat is over that share (the pick then goes to the fit).
 */
export function keptAfterFootprint<T extends { share: number }>(
  seats: readonly T[],
  reading: (seat: T) => CopyReading
): { seat: T; keptBy: KeptBy } | null {
  const inside = seats.filter((seat) => seat.share <= FOOTPRINT_KEPT_MAX_SHARE);
  if (!inside.length) return null;
  let firstCopy: T | null = null;
  for (const seat of inside) {
    const read = reading(seat);
    if (read === 'not-copy') return { seat, keptBy: 'range' };
    if (read === 'copy') firstCopy ??= seat;
  }
  return firstCopy !== null
    ? { seat: firstCopy, keptBy: 'copy-fallback' }
    : { seat: inside[0], keptBy: 'unmeasured' };
}

/**
 * The run every stage shares. The candidates are seated in order (`candidateOrder`) with no part
 * lowered; of those whose floor per home is inside the library's range for its band, the kept
 * one is the first not a copy of its source (`copyOfSource`) that keeps its source's footprint
 * (`keepsFootprint`: 0.9 to 1.5 of it; seating stops there), else, of those keeping no more than
 * 1.5 of it, the first not a copy, else the first. When none is inside, or every one inside keeps
 * over 1.5, the pick is fitted into the range (`floorRangeFor` of its seated floor), aiming at the
 * bound nearest, its parts lowered to the peak at that bound. A candidate is tested for a copy
 * only when it would otherwise be kept. Null with an empty library, and with a
 * lot whose volume (and street bar) has no column: the run then counts the lot as given nothing.
 */
export function layoutRun(input: StrategyInput, stage: LayoutStage): StrategyOutput | null {
  const candidates = candidateOrder(input);
  if (!candidates) return null;
  const { order, kept } = candidates;
  const lot = labelSides(input.lot);
  const wanted = floorWanted(input);
  const bands = input.library.floorPerHomeBands;
  const meshOf = (seat: Seat): ModelMesh => (seat.mesh ??= meshOfColumns(seat.columns, input.lot));
  const readingOf = (seat: Seat): CopyReading =>
    (seat.copy ??= copyOfSource(meshOf(seat), seat.candidate.source, input));
  const inside: Seat[] = [];
  let chosen: { seat: Seat; keptBy: KeptBy } | null = null;
  let tried = 0;
  let pickSeated: Fitted | null = null;
  for (const candidate of order) {
    const seated = placeCandidate(candidate, kept, input, lot, null);
    pickSeated ??= seated;
    tried++;
    if (!seated.built.prisms.length || !insideRange(seated.floorM2, input.homes, bands)) continue;
    const seat: Seat = {
      candidate,
      seated,
      columns: seated.columns,
      share: footprintShare(seated.columns, candidate.source),
      mesh: null,
      copy: null
    };
    inside.push(seat);
    if (keepsFootprint(seat.share) && readingOf(seat) === 'not-copy') {
      chosen = { seat, keptBy: 'footprint' };
      break;
    }
  }
  chosen ??= keptAfterFootprint(inside, readingOf);
  let candidate: Candidate;
  let fitted: Fitted;
  let range: FloorRange;
  let columns: Prism[];
  let fallback = false;
  let mesh: ModelMesh;
  let share: number;
  if (chosen) {
    ({ candidate, seated: fitted, columns, share } = chosen.seat);
    mesh = meshOf(chosen.seat);
    range = floorRangeFor(fitted.floorM2, input.homes, bands);
  } else {
    range = floorRangeFor(pickSeated!.floorM2, input.homes, bands);
    const aimM2 = pickSeated!.floorM2 < range.lowM2 ? range.lowM2 : range.highM2;
    candidate = order[0];
    fitted = placeCandidate(candidate, kept, input, lot, { range, aimM2 });
    ({ columns, fallback } = columnsOf(fitted, input.lot));
    if (!columns.length) return null;
    mesh = meshOfColumns(columns, input.lot);
    share = footprintShare(columns, candidate.source);
  }
  if (!columns.length) return null;
  const borrowed = survivingBorrowed(columns);
  const description: LayoutDescription = {
    stage,
    source: candidate.source.id,
    mirror: candidate.mirror,
    parts: fitted.layout.parts,
    pieces: [],
    swaps: [],
    borrowed,
    fitted: chosen
      ? false
      : {
          steps: describedSteps(fitted, pickSeated!.floorM2),
          startM2: fitted.startM2,
          spent: fitted.spent,
          outOfBuilds: fitted.outOfBuilds
        },
    floor: {
      wantedM2: wanted,
      builtM2: fitted.floorM2,
      perHomeM2: fitted.floorM2 / input.homes,
      perHomeLowM2: range.lowM2 / input.homes,
      perHomeHighM2: range.highM2 / input.homes
    },
    fallback,
    tried,
    kept: chosen
      ? chosen.keptBy
      : inside.length && share > FOOTPRINT_KEPT_MAX_SHARE
        ? 'spread-fallback'
        : 'fitted',
    footprintShare: share
  };
  return { solids: [], mesh, description, sources: [candidate.source.id, ...borrowed] };
}

const NAMES: Record<LayoutStage, string> = {
  volume: 'Layout, volume only',
  pieces: 'Layout, with pieces',
  mixed: 'Layout, mixed'
};
const IDS: Record<LayoutStage, string> = {
  volume: 'layout-volume',
  pieces: 'layout',
  mixed: 'layout-mixed'
};

export function layoutStrategy(stage: LayoutStage): Strategy {
  return {
    id: IDS[stage],
    name: NAMES[stage],
    version: 4,
    run: (input) => layoutRun(input, stage)
  };
}

/**
 * A library building picked as `refit` picks one, read as a layout, seated on the lot at its own
 * stories and kept when its floor per home is inside the library's range (preferring a build not
 * a near copy of its source that keeps its footprint), else fitted into that range (`fitHomes`),
 * and handed to the judge as a mesh of its volume.
 */
export const layoutVolume: Strategy = layoutStrategy('volume');
