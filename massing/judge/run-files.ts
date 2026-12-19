import { createHash } from 'node:crypto';
import { fnv1a32 } from '../../src/lib/generator/seed';
import type { Strategy } from '../strategies/types';
import { homesWanted } from './fitted';
import type { Fold } from './folds';

/** The folder of one scoring's run files: `<pop>-<measures>-<seed>`, and `-g<group>` for one group. */
export function runsDirName(
  populationKey: string,
  measuresKey: string,
  seed: number,
  group?: number | null
): string {
  const base = `${populationKey}-${measuresKey}-${seed}`;
  return group === undefined || group === null ? base : `${base}-g${group}`;
}

/** A strategy's run file: its id and version, so changed output never reads as an old run. */
export function runFileName(s: { id: string; version: number }): string {
  return `${s.id}.v${s.version}.json.gz`;
}

const mm = (m: number): number => Math.round(m * 1000);

/**
 * A strategy's output on the given lots, each run against the library of the fold that hides
 * it, at seed 0, as one sha256 hex: every lot's solids (rings to the millimetre, bottom, top,
 * stories), sources, and mesh positions and indices (when given) in lot order.
 */
export function sampleDigest(
  s: Strategy,
  folds: readonly Fold[],
  lotIds: readonly string[]
): string {
  const hash = createHash('sha256');
  for (const id of lotIds) {
    const fold = folds.find((f) => f.hidden.some((b) => b.id === id));
    if (!fold) throw new Error(`no fold hides ${id}`);
    const b = fold.hidden.find((h) => h.id === id)!;
    const homes = homesWanted(b, fold.library.floorPerHome);
    const seed = (fnv1a32(b.id) ^ 0) >>> 0;
    let output;
    try {
      output = s.run({ lot: b.lot, homes, seed, library: fold.library });
    } catch (thrown) {
      output = { thrown: thrown instanceof Error ? thrown.message : String(thrown) };
    }
    const record =
      output === null
        ? null
        : 'thrown' in output
          ? output
          : {
              solids: output.solids.map((solid) => ({
                ring: solid.ring.map(([x, y]) => [mm(x), mm(y)]),
                bottom: mm(solid.bottomM),
                top: mm(solid.topM),
                stories: solid.stories
              })),
              sources: output.sources,
              ...meshOf(output)
            };
    hash.update(JSON.stringify([id, record]));
  }
  return hash.digest('hex');
}

/** Mesh positions and indices, in millimetres, when an output carries a mesh. */
function meshOf(output: object): { mesh?: { positions: number[]; indices: number[] } } {
  const mesh = (output as { mesh?: { positions: ArrayLike<number>; indices: ArrayLike<number> } })
    .mesh;
  if (!mesh) return {};
  return { mesh: { positions: Array.from(mesh.positions, mm), indices: Array.from(mesh.indices) } };
}
