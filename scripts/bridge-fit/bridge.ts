// What the tool knows of each bridge: its model, the part of the scan it is held to, the roads
// drawn on it, and its checks.
import type { Deck } from '../../src/lib/data/decks-codec';
import type { BridgeMesh, Pair } from '../../src/lib/map/bridges/parts';
import { BAY_BRIDGE_WEST } from './bay-bridge-west';
import type { Mask, PartCheck, Unlooked } from './fit';
import { GOLDEN_GATE } from './golden-gate';

/** Where a bridge's own frame lies: its origin in degrees, and how far u is turned from east. */
export interface Frame {
  at: Pair;
  turnDeg: number;
}

export interface DrawnRoad {
  name: string;
  /** Its decks, of the structure's, and how many run side by side. */
  holds: (deck: Deck) => boolean;
  count: number;
  /** The height it is held to over `range` of u, and by how much it may be off. */
  z: (u: number) => number;
  range: Pair;
  offM: number;
  /** The least and most from the bridge's axis to its edges, each side by itself. */
  edge?: Pair;
}

export interface FittedBridge {
  /** Its id in pipeline/structures.ts. */
  structure: string;
  mesh: () => BridgeMesh;
  roadZ: (u: number) => number;
  frame: Frame;
  /** What of the scan is read: all within `reachM` of a line of degrees. */
  scan: { line: readonly Pair[]; reachM: number };
  /** The parts whose faces must keep clear of the slabs' edges. */
  trusses: readonly string[];
  roads: readonly DrawnRoad[];
  /** Points of the scan a road is held to by themselves: (u, z). */
  readings?: readonly { road: string; at: readonly Pair[]; offM: number }[];
  checks: readonly PartCheck[];
  masks: readonly Mask[];
  /** Where a checked part's faces are in none of its boxes. */
  unlooked: readonly Unlooked[];
  /** Sizes of the table that stand off the scan on purpose. */
  builtOff: Readonly<Record<string, string>>;
  notChecked: Readonly<Record<string, string>>;
}

export const BRIDGES: Readonly<Record<'golden-gate' | 'bay-bridge-west', FittedBridge>> = {
  'golden-gate': GOLDEN_GATE,
  'bay-bridge-west': BAY_BRIDGE_WEST
};
