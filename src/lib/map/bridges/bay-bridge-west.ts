// The Bay Bridge's western span, built from the table of sizes.
import { centralAnchorage, towers } from './bay-bridge-west-towers';
import { BridgeBuilder, type BridgeMesh } from './parts';

export function bayBridgeWest(): BridgeMesh {
  const b = new BridgeBuilder();
  towers(b);
  centralAnchorage(b);
  return b.finish();
}
