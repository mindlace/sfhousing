// The Bay Bridge's western span, built from the table of sizes.
import { spans } from './bay-bridge-west-spans';
import { centralAnchorage, towers } from './bay-bridge-west-towers';
import { BridgeBuilder, type BridgeMesh } from './parts';

export function bayBridgeWest(): BridgeMesh {
  const b = new BridgeBuilder();
  towers(b);
  centralAnchorage(b);
  spans(b);
  return b.finish();
}
