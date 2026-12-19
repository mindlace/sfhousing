import { storiesOf } from '../geom/grid';
import { area } from '../geom/rings';
import type { Library } from '../judge/library';
import type { PartKind } from '../parts/types';
import type { BandIndex } from '../population/types';
import type { LabelledLot, Side } from '../sides/types';
import {
  partRangesFor,
  rearYardLow,
  storyLimits,
  type KindRange
} from '../strategies/parts-growth';
import { extentsOf } from '../strategies/shared';
import {
  buildLayout,
  copyAlong,
  resolveSide,
  spansOf,
  volumeColumns,
  type BuildOptions,
  type Built
} from './build';
import { seatLayout } from './seat';
import { distanceToPath, sideKey } from './sides-ref';
import type {
  BandPart,
  Layout,
  LayoutPart,
  OutlinePolygon,
  PartStep,
  RepeatCopy,
  SideRef
} from './types';

/**
 * Fitting a layout to the homes wanted: the layout seated on the lot (`seatLayout`), then grown or
 * cut in a fixed order until its floor (whole stories over the built ground, as the builder's
 * result and the judge count it) is within FIT_CLOSE of the floor wanted.
 */

export type FitStep = 'stories' | 'lengths' | 'repeats' | 'rear-yard' | 'add-part';
/** Growing runs this order; cutting back runs it reversed (builder's call, written in the doc). */
export const FIT_ORDER: readonly FitStep[] = [
  'stories',
  'lengths',
  'repeats',
  'rear-yard',
  'add-part'
];
/** Within this share of the floor wanted, fitting stops. */
export const FIT_CLOSE = 0.05;
/** Bisection rounds for a length or depth taken only as far as the floor needs. */
export const FIT_ROUNDS = 12;

/** What fitting may do: the library's numbers, passed in so tests can hand-build them. */
export interface FitLimits {
  ranges: Record<PartKind, KindRange>;
  /** No part rises past it (refit's peakOf for the source and the floor wanted). */
  peakStories: number;
  /** The rear yard is never shallower; null when the library has no yard to go by. */
  rearYardLowM: number | null;
  /** 'a|b', kinds sorted, for every two kinds one library building of the band shows together. */
  seenTogether: ReadonlySet<string>;
}

export interface Fitted {
  layout: Layout;
  built: Built;
  /** Each step that changed something, in the order taken. */
  steps: FitStep[];
  floorM2: number;
  wantedM2: number;
  /** True when every step was tried and the floor is still outside FIT_CLOSE. */
  spent: boolean;
}

/** Kinds that are stretched along their side. */
const STRETCHED: readonly PartKind[] = ['street-bar', 'rear-bar', 'side-wing'];
/** Kinds added, in this order, and taken off again by cutting. */
const ADDED: readonly PartKind[] = ['rear-bar', 'side-wing', 'tower'];
/** Parts within this of the furthest reach back are the ones the rear-yard step deepens (m). */
const REACH_TIE_M = 0.5;
/** A floor change under this is no change (m2). */
const NO_CHANGE_M2 = 1e-6;

const pairKey = (a: string, b: string): string => [a, b].sort().join('|');
const seenByLibrary = new WeakMap<Library, Map<BandIndex, ReadonlySet<string>>>();

/** Kinds the library shows side by side in one building, in this band. Used by Task 37 too. */
export function kindsSeenTogether(library: Library, band: BandIndex): ReadonlySet<string> {
  let byBand = seenByLibrary.get(library);
  if (!byBand) seenByLibrary.set(library, (byBand = new Map()));
  let seen = byBand.get(band);
  if (!seen) {
    const kinds = new Map<string, Set<PartKind>>();
    for (const p of library.parts) {
      if (p.band !== band) continue;
      let own = kinds.get(p.buildingId);
      if (!own) kinds.set(p.buildingId, (own = new Set()));
      own.add(p.kind);
    }
    const pairs = new Set<string>();
    for (const own of kinds.values()) {
      const list = [...own];
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) pairs.add(pairKey(list[i], list[j]));
    }
    seen = new Set([...pairs].sort());
    byBand.set(band, seen);
  }
  return seen;
}

export function fitLimitsFor(
  library: Library,
  band: BandIndex,
  lot: LabelledLot,
  peakStories: number
): FitLimits {
  return {
    ranges: partRangesFor(library, band),
    peakStories,
    rearYardLowM: rearYardLow(library, extentsOf(lot.lot).depth),
    seenTogether: kindsSeenTogether(library, band)
  };
}

/** Floor in whole stories over the built ground, the taller part keeping shared ground. */
const floorOf = (built: Built): number =>
  volumeColumns(built.prisms).reduce((sum, c) => sum + area(c.rings) * storiesOf(c.topM), 0);

const isBand = (part: LayoutPart): part is BandPart => 'fromShare' in part;
const middle = ([low, high]: [number, number]): number => (low + high) / 2;

/** An outline (or a step's) with each point moved by `point`. */
const mapOutline = (
  outline: OutlinePolygon[],
  point: (p: { alongShare: number; inM: number }) => { alongShare: number; inM: number }
): OutlinePolygon[] => outline.map((polygon) => polygon.map((ring) => ring.map(point)));
const mapSteps = (
  steps: PartStep[] | undefined,
  point: (p: { alongShare: number; inM: number }) => { alongShare: number; inM: number }
): PartStep[] | undefined =>
  steps?.map((step) => ({ stories: step.stories, outline: mapOutline(step.outline, point) }));

/** A copy with its along shares moved by `along`, end gaps and the rest as they are. */
function shiftCopy(copy: RepeatCopy, along: (share: number) => number): RepeatCopy {
  const point = (p: { alongShare: number; inM: number }) => ({
    alongShare: along(p.alongShare),
    inM: p.inM
  });
  const [a, b] = [along(copy.fromShare), along(copy.toShare)];
  const out: RepeatCopy = {
    fromShare: Math.min(a, b),
    toShare: Math.max(a, b),
    fromEndM: copy.fromEndM,
    toEndM: copy.toEndM,
    inM: copy.inM,
    depthM: copy.depthM
  };
  if (copy.outline) out.outline = mapOutline(copy.outline, point);
  const steps = mapSteps(copy.steps, point);
  if (steps) out.steps = steps;
  return out;
}

/** A copy deeper or shallower: its in-coordinates scaled about its street edge (`inM`). */
function deepenCopy(copy: RepeatCopy, scale: number): RepeatCopy {
  const inOf = (inM: number): number => copy.inM + (inM - copy.inM) * scale;
  const point = (p: { alongShare: number; inM: number }) => ({
    alongShare: p.alongShare,
    inM: inOf(p.inM)
  });
  const out: RepeatCopy = { ...copy, depthM: copy.depthM * scale };
  if (copy.outline) out.outline = mapOutline(copy.outline, point);
  const steps = mapSteps(copy.steps, point);
  if (steps) out.steps = steps;
  return out;
}

/** A band from its copies: the first copy is the band's own numbers. */
function bandOfCopies(part: BandPart, copies: RepeatCopy[], sideM: number): BandPart {
  const [first] = copies;
  const out: BandPart = {
    ...part,
    fromShare: first.fromShare,
    toShare: first.toShare,
    fromEndM: first.fromEndM,
    toEndM: first.toEndM,
    inM: first.inM,
    depthM: first.depthM,
    repeat: part.repeat
      ? { count: copies.length, gapM: part.repeat.gapM, sideM, copies }
      : copies.length > 1
        ? { count: copies.length, gapM: 0, sideM, copies }
        : null
  };
  delete out.outline;
  delete out.steps;
  if (first.outline) out.outline = first.outline;
  if (first.steps) out.steps = first.steps;
  return out;
}

/** The copies of a band, as the builder lays them; a band with no repeat is its one copy. */
const copiesOf = (part: BandPart): RepeatCopy[] => part.repeat?.copies ?? [part];

/**
 * A band written in shares of the side it is built on: each copy where the builder lays it on a
 * side of `lengthM` (end gaps kept in metres and the whole copies a shorter side keeps, as
 * `spansOf` gives them), its end gaps 0 and `sideM` that length. It builds the same; its shares
 * can then be scaled and shifted as they are built. Null when no copy is laid.
 */
function onSide(part: BandPart, lengthM: number, mirror: boolean): BandPart | null {
  const copies: RepeatCopy[] = [];
  for (const { span, copy } of spansOf(part, lengthM, mirror)) {
    const along = copyAlong(copy, span, mirror);
    if (!along) continue;
    const share = (x: number): number => {
      const m = along(mirror ? 1 - x : x) / lengthM;
      return mirror ? 1 - m : m;
    };
    copies.push({ ...shiftCopy(copy, share), fromEndM: 0, toEndM: 0 });
  }
  if (!copies.length) return null;
  copies.sort((a, b) => a.fromShare - b.fromShare);
  return bandOfCopies(part, copies, lengthM);
}

/** One story more (`by` 1) or less (-1) on a part, its steps with it; a step at 0 goes. */
function restory<T extends LayoutPart>(part: T, by: number): T {
  const out = { ...part, stories: part.stories + by };
  const lift = (steps: PartStep[] | undefined): PartStep[] | undefined => {
    if (!steps) return undefined;
    const kept = steps
      .map((s) => ({ stories: s.stories + by, outline: s.outline }))
      .filter((s) => s.stories > 0);
    return kept.length ? kept : undefined;
  };
  const steps = lift(part.steps);
  if (steps) out.steps = steps;
  else delete out.steps;
  if (isBand(out) && out.repeat?.copies) {
    out.repeat = {
      ...out.repeat,
      copies: out.repeat.copies.map((c) => {
        const copy = { ...c };
        const own = lift(c.steps);
        if (own) copy.steps = own;
        else delete copy.steps;
        return copy;
      })
    };
  }
  return out;
}

/**
 * A layout fitted to the floor wanted on a lot: seated first, then, while its floor is under the
 * floor wanted less FIT_CLOSE, grown in FIT_ORDER, each step only as far as the floor needs (a
 * whole story at a time, a copy at a time, lengths and depths by FIT_ROUNDS of bisection); while
 * it is over by more than FIT_CLOSE, cut in the reverse order (after growing, without taking off
 * a part it added). A step that leaves the floor where it was is not taken.
 */
export function fitHomes(
  layout: Layout,
  lot: LabelledLot,
  wantedM2: number,
  limits: FitLimits,
  opts: BuildOptions
): Fitted {
  const { mirror } = opts;
  const low = wantedM2 * (1 - FIT_CLOSE);
  const high = wantedM2 * (1 + FIT_CLOSE);
  const evaluate = (candidate: Layout): { layout: Layout; built: Built; floorM2: number } => {
    const built = buildLayout(candidate, lot, opts);
    return { layout: candidate, built, floorM2: floorOf(built) };
  };
  let state = evaluate(seatLayout(layout, lot));
  const steps: FitStep[] = [];
  const isClose = (floor: number): boolean => floor >= low && floor <= high;

  const sideOf = (ref: SideRef): Side =>
    resolveSide(lot, ref, mirror, state.layout.source?.sideLengthsM[sideKey(ref)]);
  const withParts = (parts: LayoutPart[]): Layout => ({ ...state.layout, parts });
  /** Takes a candidate; true when its floor moved. */
  const take = (next: ReturnType<typeof evaluate>): boolean => {
    if (Math.abs(next.floorM2 - state.floorM2) <= NO_CHANGE_M2) return false;
    state = next;
    return true;
  };

  /**
   * A change by an amount from 0 (none) to 1 (all of it), taken only as far as the floor needs:
   * all of it when that does not pass the floor wanted, else by bisection the amount nearest it.
   */
  const settle = (at: (amount: number) => Layout, growing: boolean): boolean => {
    const passes = (floor: number): boolean => (growing ? floor > wantedM2 : floor < wantedM2);
    const full = evaluate(at(1));
    if (!passes(full.floorM2)) {
      if (growing ? full.floorM2 <= state.floorM2 : full.floorM2 >= state.floorM2) return false;
      return take(full);
    }
    let best = full;
    let [from, to] = [0, 1];
    for (let round = 0; round < FIT_ROUNDS; round++) {
      const amount = (from + to) / 2;
      const next = evaluate(at(amount));
      if (Math.abs(next.floorM2 - wantedM2) < Math.abs(best.floorM2 - wantedM2)) best = next;
      if (isClose(next.floorM2)) break;
      if (passes(next.floorM2)) to = amount;
      else from = amount;
    }
    if (Math.abs(best.floorM2 - wantedM2) >= Math.abs(state.floorM2 - wantedM2)) return false;
    return take(best);
  };

  const rangeOf = (kind: PartKind): KindRange => limits.ranges[kind];
  const storyCap = (part: LayoutPart): [number, number] => {
    const [least, most] = storyLimits(rangeOf(part.kind).stories);
    // the peak counts from the ground: a part standing higher has fewer stories of its own to go
    const below = part.kind === 'base' ? 0 : Math.max(0, part.fromStory - 1);
    return [least, Math.min(most, limits.peakStories - below)];
  };

  /**
   * Whole stories, a round at a time (every part not at its cap one more, or one less): the
   * fewest rounds that reach the floor wanted less FIT_CLOSE (cutting, more FIT_CLOSE), one fewer
   * when that passes the other bound. The floor never falls with a round more, so the rounds are
   * searched by halving.
   */
  const stories = (growing: boolean): boolean => {
    const rounds: Layout[] = [state.layout];
    for (;;) {
      let moved = false;
      const parts = rounds[rounds.length - 1].parts.map((part) => {
        const [least, most] = storyCap(part);
        if (growing ? part.stories + 1 > most : part.stories - 1 < least) return part;
        moved = true;
        return restory(part, growing ? 1 : -1);
      });
      if (!moved) break;
      rounds.push({ ...state.layout, parts });
    }
    if (rounds.length < 2) return false;
    const known = new Map<number, ReturnType<typeof evaluate>>([[0, state]]);
    const at = (k: number) => {
      let found = known.get(k);
      if (!found) known.set(k, (found = evaluate(rounds[k])));
      return found;
    };
    const reaches = (k: number): boolean =>
      growing ? at(k).floorM2 >= low : at(k).floorM2 <= high;
    let [from, to] = [1, rounds.length - 1];
    if (reaches(to)) {
      while (from < to) {
        const k = (from + to) >> 1;
        if (reaches(k)) to = k;
        else from = k + 1;
      }
    }
    let k = to;
    if (growing ? at(k).floorM2 > high : at(k).floorM2 < low) k--;
    if (k < 1) return false;
    const next = at(k);
    if (growing ? next.floorM2 <= state.floorM2 : next.floorM2 >= state.floorM2) return false;
    return take(next);
  };

  /** Each stretched band on the side it is built on, with how far it may scale. */
  const lengths = (growing: boolean): boolean => {
    const plans: { index: number; band: BandPart; scale: number; centre: number }[] = [];
    state.layout.parts.forEach((part, index) => {
      if (!isBand(part) || !STRETCHED.includes(part.kind)) return;
      const lengthM = sideOf(part.side).lengthM;
      const band = onSide(part, lengthM, mirror);
      if (!band) return;
      const copies = copiesOf(band);
      const from = Math.min(...copies.map((c) => c.fromShare));
      const to = Math.max(...copies.map((c) => c.toShare));
      const lengthsM = copies.map((c) => (c.toShare - c.fromShare) * lengthM);
      const [least, most] = rangeOf(part.kind).widthM;
      const scale = growing
        ? Math.min(1 / Math.max(to - from, 1e-9), most / Math.max(...lengthsM))
        : Math.max(least / Math.max(Math.min(...lengthsM), 1e-9), 0);
      if (growing ? !(scale > 1 + 1e-9) : !(scale < 1 - 1e-9)) return;
      plans.push({ index, band, scale, centre: (from + to) / 2 });
    });
    if (!plans.length) return false;
    return settle((amount) => {
      const parts = [...state.layout.parts];
      for (const { index, band, scale, centre } of plans) {
        const by = 1 + amount * (scale - 1);
        const copies = copiesOf(band);
        const from = centre + (Math.min(...copies.map((c) => c.fromShare)) - centre) * by;
        const to = centre + (Math.max(...copies.map((c) => c.toShare)) - centre) * by;
        const shift = from < 0 ? -from : to > 1 ? 1 - to : 0;
        const along = (x: number): number => centre + (x - centre) * by + shift;
        parts[index] = bandOfCopies(
          band,
          copies.map((c) => shiftCopy(c, along)),
          band.repeat?.sideM ?? 0
        );
      }
      return withParts(parts);
    }, growing);
  };

  const repeats = (growing: boolean): boolean => {
    let changed = false;
    for (;;) {
      if (growing ? state.floorM2 >= low : state.floorM2 <= high) break;
      let tookOne = false;
      for (let index = 0; index < state.layout.parts.length; index++) {
        const part = state.layout.parts[index];
        if (!isBand(part) || !part.repeat) continue;
        const lengthM = sideOf(part.side).lengthM;
        const band = onSide(part, lengthM, mirror);
        if (!band) continue;
        const copies = copiesOf(band);
        let next: RepeatCopy[];
        if (growing) {
          const last = copies[copies.length - 1];
          const by = last.toShare - last.fromShare + part.repeat.gapM / lengthM;
          if (last.toShare + by > 1 + 1e-9) continue;
          next = [...copies, shiftCopy(last, (x) => x + by)];
        } else {
          if (copies.length < 2) continue;
          next = copies.slice(0, -1);
        }
        const parts = [...state.layout.parts];
        parts[index] = bandOfCopies(band, next, lengthM);
        const tried = evaluate(withParts(parts));
        if (growing ? tried.floorM2 > high : tried.floorM2 < low) continue;
        if (growing ? tried.floorM2 <= state.floorM2 : tried.floorM2 >= state.floorM2) continue;
        tookOne = take(tried) || tookOne;
        if (growing ? state.floorM2 >= low : state.floorM2 <= high) break;
      }
      if (!tookOne) break;
      changed = true;
    }
    return changed;
  };

  /** The bands on a front side reaching furthest back, deepened about their street edge. */
  const rearYard = (growing: boolean): boolean => {
    const reach: { index: number; band: BandPart; side: Side; reachM: number }[] = [];
    state.layout.parts.forEach((part, index) => {
      if (!isBand(part)) return;
      const side = sideOf(part.side);
      if (side.role !== 'front') return;
      const reachM = Math.max(...copiesOf(part).map((c) => c.inM + c.depthM));
      reach.push({ index, band: part, side, reachM });
    });
    if (!reach.length) return false;
    const furthest = Math.max(...reach.map((r) => r.reachM));
    const plans: { index: number; band: BandPart; scale: number }[] = [];
    for (const { index, band, side, reachM } of reach) {
      if (reachM < furthest - REACH_TIE_M) continue;
      const [least, most] = rangeOf(band.kind).depthM;
      const deepest = Math.max(...copiesOf(band).map((c) => c.depthM));
      const shallowest = Math.min(...copiesOf(band).map((c) => c.depthM));
      let scale: number;
      if (growing) {
        scale = most / Math.max(deepest, 1e-9);
        if (limits.rearYardLowM !== null) {
          const lotDepthM = Math.max(...lot.lot.outer.map((p) => distanceToPath(p, side.path)));
          const roomM = lotDepthM - limits.rearYardLowM;
          for (const c of copiesOf(band))
            scale = Math.min(scale, (roomM - c.inM) / Math.max(c.depthM, 1e-9));
        }
        if (!(scale > 1 + 1e-9)) continue;
      } else {
        scale = least / Math.max(shallowest, 1e-9);
        if (!(scale < 1 - 1e-9)) continue;
      }
      plans.push({ index, band, scale });
    }
    if (!plans.length) return false;
    return settle((amount) => {
      const parts = [...state.layout.parts];
      for (const { index, band, scale } of plans) {
        const by = 1 + amount * (scale - 1);
        const copies = copiesOf(band).map((c) => deepenCopy(c, by));
        parts[index] = band.repeat?.copies
          ? bandOfCopies(band, copies, band.repeat.sideM ?? 0)
          : { ...band, ...copies[0] };
      }
      return withParts(parts);
    }, growing);
  };

  /** True once this fit added a part: cutting after growing never takes it off. */
  let added = false;
  const addPart = (growing: boolean): boolean => {
    if (growing) {
      const there = new Set<string>(state.layout.parts.map((p) => p.kind));
      const kind = ADDED.find(
        (k) =>
          !there.has(k) &&
          rangeOf(k).widthM[1] > 0 &&
          [...there].every((other) => limits.seenTogether.has(pairKey(other, k)))
      );
      if (!kind) return false;
      const range = rangeOf(kind);
      const [least, most] = storyLimits(range.stories);
      const storiesOfNew = Math.max(
        least,
        Math.min(Math.round(middle([least, most])), most, limits.peakStories)
      );
      let part: LayoutPart;
      if (kind === 'tower') {
        const ref: SideRef = { label: 'street', role: 'front', nth: 0 };
        const side = sideOf(ref);
        const lotDepthM = Math.max(...lot.lot.outer.map((p) => distanceToPath(p, side.path)));
        part = {
          kind,
          widthM: middle(range.widthM),
          depthM: middle(range.depthM),
          side: ref,
          centre: { alongShare: 0.5, inM: lotDepthM / 2 },
          on: null,
          fromStory: 0,
          stories: storiesOfNew,
          unplaced: 0
        };
      } else {
        const ref: SideRef =
          kind === 'rear-bar'
            ? { label: 'rear', role: 'back', nth: 0 }
            : { label: 'side', role: 'left', nth: 0 };
        const lengthM = sideOf(ref).lengthM;
        const half = Math.min(0.5, middle(range.widthM) / Math.max(lengthM, 1e-9) / 2);
        part = {
          kind: kind as BandPart['kind'],
          side: ref,
          fromShare: 0.5 - half,
          toShare: 0.5 + half,
          fromEndM: 0,
          toEndM: 0,
          inM: 0,
          depthM: middle(range.depthM),
          fromStory: 0,
          stories: storiesOfNew,
          on: null,
          repeat: null,
          piece: 0,
          unplaced: 0
        };
      }
      const next = evaluate(withParts([...state.layout.parts, part]));
      if (next.floorM2 <= state.floorM2 + NO_CHANGE_M2) return false;
      added = take(next);
      return added;
    }
    // cutting: the last part of an added kind that nothing stands on goes, its pieces with it
    const parts = state.layout.parts;
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = parts[index];
      if (!ADDED.includes(part.kind) || (isBand(part) && part.piece !== 0)) continue;
      let end = index + 1;
      while (end < parts.length && isBand(parts[end]) && (parts[end] as BandPart).piece > 0) end++;
      const gone = end - index;
      if (
        parts.some(
          (p, k) =>
            (k < index || k >= end) && 'on' in p && p.on !== null && p.on >= index && p.on < end
        )
      )
        continue;
      const kept = [...parts.slice(0, index), ...parts.slice(end)].map((p) =>
        'on' in p && p.on !== null && p.on >= end ? { ...p, on: p.on - gone } : p
      );
      const next = evaluate(withParts(kept));
      if (next.floorM2 < low || next.floorM2 >= state.floorM2) return false;
      return take(next);
    }
    return false;
  };

  const run: Record<FitStep, (growing: boolean) => boolean> = {
    stories,
    lengths,
    repeats,
    'rear-yard': rearYard,
    'add-part': addPart
  };
  if (wantedM2 > 0 && state.floorM2 < low) {
    for (const step of FIT_ORDER) {
      if (state.floorM2 >= low) break;
      if (run[step](true)) steps.push(step);
    }
  }
  if (wantedM2 > 0 && state.floorM2 > high) {
    for (const step of [...FIT_ORDER].reverse()) {
      if (state.floorM2 <= high) break;
      if (step === 'add-part' && added) continue;
      if (run[step](false)) steps.push(step);
    }
  }
  return {
    layout: state.layout,
    built: state.built,
    steps,
    floorM2: state.floorM2,
    wantedM2,
    spent: !isClose(state.floorM2)
  };
}
