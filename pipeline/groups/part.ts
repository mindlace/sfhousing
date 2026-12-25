// What each part of the build gives back beside its files, all plain JSON, and how the two
// groups' parts become one report.
import type { BuildMode } from '../lib/build-mode';
import { BuildError } from '../lib/build-error';
import type { InvariantResult } from '../lib/invariant-result';
import type { Lock } from '../lib/lock';
import type { ChunkOut } from '../steps/chunks';
import type { DeckLists } from '../steps/deck-files';

export interface GroupInput {
  lock: Lock;
  rawDir: string;
  /** Raw files are `<rawDir>/<lock file name>` (fixture) instead of `<rawDir>/<sha256>`. */
  byName: boolean;
  mode: BuildMode;
  /** The shared tables, a DuckDB file. */
  tablesFile: string;
  /** The group's published files, by readable name. */
  outDir: string;
  /** What goes to `pipeline/.cache/derived/<v>/`. */
  workingDir: string;
  /** A folder of the part's own that the build removes. */
  scratch: string;
  skipTiles: boolean;
}

export interface PartBase {
  /** A group's start from the shared part's. */
  counts: Record<string, number>;
  /** A group's start from the shared part's. */
  warnings: string[];
  /** Milliseconds, of the part's own steps. */
  timings: Record<string, number>;
}

export type SharedPart = PartBase;

export interface GroupPart extends PartBase {
  /** How many of `warnings`, from the first, are the shared part's. */
  sharedWarnings: number;
}

export interface SimulationPart extends GroupPart {
  chunks: ChunkOut[];
  /** The chunks encoded a second time gave the same bytes. */
  reencodeIdentical: boolean;
  /** The projects step's checks, then the calibration's. */
  checks: InvariantResult[];
  /** Which files the group wrote, as the manifest names them. */
  wrote: {
    transit: boolean;
    scenarios: boolean;
    policy: boolean;
    options: boolean;
    cars: boolean;
  };
}

export interface MapPart extends GroupPart {
  /** Buildings by the Overture dataset they come from. */
  overtureContrib: { dataset: string; n: number }[];
  wrote: { meshTiles: boolean; ground: boolean };
  /** Of the decks.bin it wrote, for the manifest and the build report; absent without one. */
  decks?: {
    /** The ground grid's, WGS84: west, south, east, north. */
    bounds: [number, number, number, number];
    lists: DeckLists;
  };
}

/**
 * The report of both groups: every count, the simulation's warnings and then the map's, the shared
 * part's once. A count the groups give two values is a `BuildError`: they did not see the same
 * data.
 */
export function mergeParts(simulation: SimulationPart, map: MapPart): Omit<PartBase, 'timings'> {
  for (const [name, value] of Object.entries(map.counts)) {
    const other = simulation.counts[name];
    if (other !== undefined && other !== value) {
      throw new BuildError(
        `count ${name} is ${other} in the simulation and ${value} in the map. When a group was ` +
          'reused, other packages may have made it: build --fresh runs both'
      );
    }
  }
  return {
    counts: { ...simulation.counts, ...map.counts },
    warnings: [...simulation.warnings, ...map.warnings.slice(map.sharedWarnings)]
  };
}
