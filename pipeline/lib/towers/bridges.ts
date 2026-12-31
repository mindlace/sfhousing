// The mapped buildings that are part of a bridge with a hand-made model. That model is no shape
// file: the map draws it by itself, so `solids` puts nothing in their place.
import type { Duck } from '../duck.js';
import { lotsInData } from './draw.js';
import { shapeFileName, type ShapeFile } from './shape.js';
import { replacedBy } from './site.js';

const LIST = 'pipeline/lib/towers/bridges.ts';

/** A mapped building that a bridge's made model (src/lib/map/structures.ts) stands for. */
export interface BridgeBuilding {
  bid: string;
  /** The one lot it stands on in the data. */
  lot: string;
  /** The bridge's id in pipeline/structures.ts, which this code must not import. */
  structure: string;
}

export const BRIDGE_BUILDINGS: readonly BridgeBuilding[] = [
  // tower W2
  { bid: 'b7712d6a-ed17-481b-8363-33fd5dd5a925', lot: '9900024', structure: 'bay-bridge-west' }
];

/**
 * What stops them, a line each: not in the data, on other lots, or with a shape file that draws or
 * replaces it.
 */
export async function bridgeBuildingProblems(
  db: Duck,
  buildings: readonly BridgeBuilding[],
  files: ReadonlyMap<string, ShapeFile>
): Promise<string[]> {
  const inData = await lotsInData(
    db,
    buildings.map((b) => b.bid)
  );
  return buildings.flatMap(({ bid, lot }) => {
    const problems: string[] = [];
    const lots = inData.get(bid);
    if (!lots) problems.push(`the data has no building ${bid}`);
    else if (lots.join() !== lot)
      problems.push(
        `${bid} stands on ${lots.join(', ') || 'no lot'} in the data, on ${lot} in the list`
      );
    const own = files.get(bid);
    if (own) problems.push(`${bid} is drawn by ${shapeFileName(own)}`);
    for (const file of files.values())
      if (replacedBy(file).includes(bid))
        problems.push(`${bid} is replaced by ${shapeFileName(file)}`);
    return problems.map((problem) => `${LIST}: ${problem}`);
  });
}

/** What stops those of them that have a front, or null: only houses have one. */
export function bridgeFrontsProblem(
  buildings: readonly BridgeBuilding[],
  records: ReadonlyMap<string, unknown>
): string | null {
  const houses = buildings.filter(({ bid }) => records.has(bid)).map(({ bid }) => bid);
  if (!houses.length) return null;
  return `building-fronts have a record of ${houses.join(', ')}, a house: ${LIST} cannot list it`;
}
