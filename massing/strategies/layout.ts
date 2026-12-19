import { volumeColumns, type Built, type Prism } from '../layout/build';
import { fitHomes, fitLimitsFor, type Fitted } from '../layout/fit';
import { layoutOf } from '../layout/read';
import type { BandPart, LayoutPart } from '../layout/types';
import { meshOfPrisms, toModelSpace } from '../mesh/make';
import type { PiecePlacement } from '../pieces/types';
import { bandOf, type Lot } from '../population/types';
import { labelSides } from '../sides/label';
import { nearestSide } from '../sides/coords';
import type { LabelledLot, Side } from '../sides/types';
import { floorWanted } from './shared';
import { candidatesOf, peakOf, pickSource, streetBar, type Candidate } from './refit';
import type { Strategy, StrategyInput, StrategyOutput } from './types';

export type LayoutStage = 'volume' | 'pieces' | 'mixed';

/** How many more candidates a spent fit tries after the pick (a fourth rescues nothing: measured). */
export const EXTRA_TRIES = 3;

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
  fitted: { wantedM2: number; floorM2: number; spent: boolean };
  /** True when the street bar stood in for a layout that built nothing. */
  fallback: boolean;
  /** Sources fitted: the pick, then any more tried while the fit ended spent (at most 4). */
  tried: number;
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

interface Attempt {
  candidate: Candidate;
  fitted: Fitted;
  handed: Map<Side, { id: string; part: LayoutPart }>;
}

/**
 * The ids of the borrowed buildings whose part stands in the columns: a prism past the layout's
 * own parts (`partIndex` from `partsLength`) belongs to a borrowed part, and is by the side it was
 * borrowed for (the nearest of `handed`'s sides to the middle of its ground). Each id once, in
 * the order of the prisms.
 */
export function survivingBorrowed(
  columns: readonly Prism[],
  partsLength: number,
  handed: ReadonlyMap<Side, { id: string }>
): string[] {
  const sides = [...handed.keys()];
  if (!sides.length) return [];
  const ids = new Set<string>();
  for (const prism of [...columns].sort((a, b) => a.partIndex - b.partIndex)) {
    if (prism.partIndex < partsLength) continue;
    const points = prism.rings.flat();
    if (!points.length) continue;
    const middle: [number, number] = [
      points.reduce((sum, p) => sum + p[0], 0) / points.length,
      points.reduce((sum, p) => sum + p[1], 0) / points.length
    ];
    ids.add(handed.get(nearestSide(sides, middle))!.id);
  }
  return [...ids];
}

/**
 * One candidate's layout fitted to the floor wanted: one fit, borrowing a street side's part from
 * the kept candidates after it. `handed` is what the borrow gave, by side.
 */
function attemptOf(
  candidate: Candidate,
  kept: readonly Candidate[],
  input: StrategyInput,
  lot: LabelledLot,
  wanted: number
): Attempt {
  const layout = layoutOf(candidate.source);
  const later = kept.filter((k) => k.rank > candidate.rank);
  const handed = new Map<Side, { id: string; part: LayoutPart }>();
  const asked = new Set<Side>();
  const borrow = (side: Side): LayoutPart | null => {
    if (!asked.has(side)) {
      asked.add(side);
      for (const other of later) {
        const part = layoutOf(other.source).parts.find(
          (p): p is BandPart =>
            isBand(p) && p.side.label === side.label && p.side.role === side.role
        );
        if (part) {
          handed.set(side, { id: other.source.id, part });
          break;
        }
      }
    }
    return handed.get(side)?.part ?? null;
  };
  const limits = fitLimitsFor(input.library, bandOf(wanted), lot, peakOf(candidate.source, wanted));
  const fitted = fitHomes(layout, lot, wanted, limits, { mirror: candidate.mirror, borrow });
  return { candidate, fitted, handed };
}

/**
 * The run every stage shares. Null with an empty library, and with a lot whose volume (and
 * street bar) has no column: the run then counts the lot as given nothing.
 */
export function layoutRun(input: StrategyInput, stage: LayoutStage): StrategyOutput | null {
  const pick = pickSource(input);
  if (!pick) return null;
  const lot = labelSides(input.lot);
  const wanted = floorWanted(input);
  const { kept } = candidatesOf(input);
  // the pick, then the other kept candidates by rank while the fit ends spent
  const order = [pick, ...kept.filter((k) => k !== pick && k.rank !== pick.rank)].slice(
    0,
    1 + EXTRA_TRIES
  );
  const attempts: Attempt[] = [];
  let chosen: Attempt | null = null;
  for (const candidate of order) {
    const attempt = attemptOf(candidate, kept, input, lot, wanted);
    attempts.push(attempt);
    if (!attempt.fitted.spent) {
      chosen = attempt;
      break;
    }
  }
  if (!chosen) {
    // all spent: the floor closest to the floor wanted, a tie to the earlier rank
    chosen = attempts.reduce((best, a) => {
      const off = Math.abs(a.fitted.floorM2 - wanted);
      const bestOff = Math.abs(best.fitted.floorM2 - wanted);
      return off < bestOff || (off === bestOff && a.candidate.rank < best.candidate.rank)
        ? a
        : best;
    });
  }
  const { fitted, candidate } = chosen;
  const { prisms, fallback } = volumeOrFallback(fitted.built, input.lot);
  const columns = volumeColumns(prisms);
  if (!columns.length) return null;
  const borrowed = survivingBorrowed(columns, fitted.layout.parts.length, chosen.handed);
  const mesh = toModelSpace(meshOfPrisms(columns), input.lot);
  const description: LayoutDescription = {
    stage,
    source: candidate.source.id,
    mirror: candidate.mirror,
    parts: fitted.layout.parts,
    pieces: [],
    swaps: [],
    borrowed,
    fitted: { wantedM2: fitted.wantedM2, floorM2: fitted.floorM2, spent: fitted.spent },
    fallback,
    tried: attempts.length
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
    version: 1,
    run: (input) => layoutRun(input, stage)
  };
}

/**
 * A library building picked as `refit` picks one, read as a layout, fitted to the lot and the
 * homes wanted (`fitHomes`), and handed to the judge as a mesh of its volume.
 */
export const layoutVolume: Strategy = layoutStrategy('volume');
