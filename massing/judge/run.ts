import { fnv1a32 } from '../../src/lib/generator/seed';
import { meshSolids } from '../mesh/flatten';
import { triangleCount } from '../mesh/make';
import { edgeUseOfMesh } from '../mesh/open';
import type { Massing } from '../geom/massing';
import type { Population, ShapeSource } from '../population/types';
import type { Strategy, StrategyOutput } from '../strategies/types';
import { homesWanted, massingOfSolids } from './fitted';
import { foldsOf, type Fold } from './folds';

/** One hidden lot: what the strategy was asked for and what it gave. */
export interface LotRun {
  lotId: string;
  homes: number;
  /** Null when it returned nothing, gave no solids or threw. */
  output: StrategyOutput | null;
  /** The message when it threw. */
  error: string | null;
  /**
   * The message when the judge could not make the output's solids a height field: the lot is
   * invalid, not nothing, and kept out of the rows.
   */
  invalidReason: string | null;
  ms: number;
  /** The output's solids as a height field at DETAIL, as real buildings are kept. */
  massing: Massing | null;
  /** The triangles of the mesh the strategy gave; absent when it gave none. */
  triangles?: number;
  /** The edges of the strategy's mesh used one way more than the other (gaps); absent with no mesh. */
  openEdges?: number;
  /** The closed edges of its mesh used four times or more; absent with no mesh. */
  pinchedEdges?: number;
  /** What the strategy said of its choices (`StrategyOutput.description`); absent when none. */
  description?: unknown;
}

export interface StrategyRun {
  strategy: string;
  version: number;
  source: ShapeSource;
  detail: string;
  populationKey: string;
  seed: number;
  /** The hidden groups this run covers, sorted; all five for a whole run. */
  groups: number[];
  /** Fold by fold, each fold's hidden lots in its order. */
  lots: LotRun[];
}

const messageOf = (thrown: unknown): string =>
  thrown instanceof Error ? thrown.message : String(thrown);

const foldsByPopulation = new WeakMap<Population, Fold[]>();

/** The population's five folds, made once per population object. */
export function foldsFor(pop: Population): Fold[] {
  let folds = foldsByPopulation.get(pop);
  if (!folds) {
    folds = foldsOf(pop);
    foldsByPopulation.set(pop, folds);
  }
  return folds;
}

/**
 * Runs the strategy on every hidden lot of every fold, with the fold's library and the homes it
 * wants for the lot's real building, seeded `fnv1a32(lotId) ^ seed`. A lot that throws is caught,
 * kept as nothing with its message, and the run goes on; an output with no solids is nothing too.
 * Solids the judge cannot make a height field of make the lot invalid, with the message. A mesh
 * is flattened to solids (`meshSolids`) and dropped: the run keeps its triangle count and the
 * strategy's description, never the mesh, and counts the mesh's open and pinched edges. A mesh
 * given with solids, or one that will not flatten, makes the lot invalid. `ms` times the strategy
 * alone. With `groups`, only those groups' folds are run.
 */
export function runStrategy(
  pop: Population,
  s: Strategy,
  seed: number,
  opts: { groups?: readonly number[] } = {}
): StrategyRun {
  const lots: LotRun[] = [];
  const folds = foldsFor(pop).filter((fold) => !opts.groups || opts.groups.includes(fold.group));
  for (const fold of folds)
    for (const b of fold.hidden) {
      const homes = homesWanted(b, fold.library.floorPerHome);
      const lotSeed = (fnv1a32(b.id) ^ seed) >>> 0;
      let output: StrategyOutput | null;
      let massing: Massing | null = null;
      let error: string | null = null;
      let invalidReason: string | null = null;
      let triangles: number | undefined;
      let description: unknown;
      let openEdges: number | undefined;
      let pinchedEdges: number | undefined;
      const start = performance.now();
      let ms: number;
      try {
        output = s.run({ lot: b.lot, homes, seed: lotSeed, library: fold.library });
        ms = performance.now() - start;
        if (output?.mesh) {
          // the judge sees the mesh only as the plain form
          const { mesh, sources, solids } = output;
          triangles = triangleCount(mesh);
          description = output.description;
          try {
            ({ open: openEdges, pinched: pinchedEdges } = edgeUseOfMesh(mesh));
            if (solids.length) {
              invalidReason = 'a mesh and solids both given';
              output = { solids, sources };
            } else {
              output = { solids: meshSolids(mesh, b.lot), sources };
            }
          } catch (thrown) {
            invalidReason = messageOf(thrown);
            output = { solids: [], sources };
          }
        } else if (output) {
          description = output.description;
          if ('description' in output) output = { solids: output.solids, sources: output.sources };
        }
        if (output && invalidReason === null && !output.solids.length) output = null;
      } catch (thrown) {
        ms = performance.now() - start;
        output = null;
        error = messageOf(thrown);
      }
      if (output && invalidReason === null)
        try {
          // a mesh's massing is `judgedMassingOf`: its solids (`meshSolids`) read as any solids
          massing = massingOfSolids(output.solids);
        } catch (thrown) {
          invalidReason = messageOf(thrown);
        }
      lots.push({
        lotId: b.id,
        homes,
        output,
        error,
        invalidReason,
        ms,
        massing,
        // only a lot that gave a mesh or a description carries these: other lots' rows are as
        // they were before meshes
        ...(triangles === undefined ? {} : { triangles, openEdges, pinchedEdges }),
        ...(description === undefined ? {} : { description })
      });
    }
  return {
    strategy: s.id,
    version: s.version,
    source: pop.source,
    detail: pop.detail,
    populationKey: pop.key,
    seed,
    groups: folds.map((fold) => fold.group),
    lots
  };
}
