import { allClaims, claimsBeforeSpace, SPACE_SOURCES } from '../lib/evidence';
import type { Claim } from '../lib/claim';
import { loadAllThings } from '../history/load';
import { readSpaceTable } from '../history/rules';
import {
  admitted,
  heldBefore,
  readHandReadSpace,
  readSpace,
  spaceReadings,
  spaceWanted
} from '../history/space';
import { readLots } from '../lots/run';
import { buildIndex, thingKey, type Index } from './things';

/** The permits that add or remove floor area, change a use or make homes from a garage. */
export interface SpaceMembers {
  /** Every permit the answers and the readers let in, by thing key. */
  admitted: ReadonlySet<string>;
  /** Those of them that no source but those of floor area and use holds. */
  added: ReadonlySet<string>;
}
export const NO_SPACE_MEMBERS: SpaceMembers = { admitted: new Set(), added: new Set() };

/**
 * The permits let in, as the history reads them (`admitted`). With no stored answer and no hand
 * reading there are none, and the evidence is not read for them.
 */
export function spaceMembers(repoRoot: string, dataDir: string): SpaceMembers {
  const answers = readSpace(dataDir);
  const hand = readHandReadSpace(repoRoot);
  if (answers.size === 0 && hand.length === 0) return NO_SPACE_MEMBERS;
  const table = readSpaceTable(repoRoot);
  const all = loadAllThings(dataDir);
  const held = heldBefore(all.things);
  const wanted = spaceWanted(all, held, table);
  const letIn = [...spaceReadings({ wanted, answers, table, hand }).values()]
    .filter(admitted)
    .map((r) => r.thing);
  return { admitted: new Set(letIn), added: new Set(letIn.filter((key) => !held.has(key))) };
}

/** The claims the grouping reads: those before space, then every claim about an added permit. */
export function* groupClaims(dataDir: string, m: SpaceMembers): Generator<Claim> {
  yield* claimsBeforeSpace(dataDir);
  if (m.added.size === 0) return;
  for (const c of allClaims(dataDir, { sources: [...SPACE_SOURCES] }))
    if (m.added.has(thingKey(c.about))) yield c;
}

/**
 * The index of those claims. A case that names an added permit named nothing held when its
 * questions were asked, and still does here (`Index.quiet`), so what they show does not change.
 */
export function groupIndex(dataDir: string, m: SpaceMembers): Index {
  return { ...buildIndex(groupClaims(dataDir, m), readLots(dataDir)), quiet: m.added };
}
