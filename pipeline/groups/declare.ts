// What each part of the build reads (pipeline/groups/declare/), put together for the build, the keys
// and the tests. No part imports this file: it would put each group's list in the other's key.
import { MAP } from './declare/map.js';
import { SHARED } from './declare/shared.js';
import { SIMULATION } from './declare/simulation.js';
import type { Declaration, GroupName } from './declare/types.js';

export type { Declaration, GroupName };
export { SHARED };

export const GROUPS: Record<GroupName, Declaration> = { simulation: SIMULATION, map: MAP };

/** Every shared table a group asks for: what the shared part hands over. */
export const HANDED_TABLES: readonly string[] = [
  ...new Set([...GROUPS.simulation.tables, ...GROUPS.map.tables])
];
