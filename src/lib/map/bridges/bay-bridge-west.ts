// The Bay Bridge's western span, built from the table of sizes.
import { ends } from './bay-bridge-west-ends';
import { spans } from './bay-bridge-west-spans';
import { centralAnchorage, towers } from './bay-bridge-west-towers';
import { BridgeBuilder, type BridgeMesh } from './parts';

export function bayBridgeWest(): BridgeMesh {
  const b = new BridgeBuilder();
  towers(b);
  centralAnchorage(b);
  spans(b);
  ends(b);
  return b.finish();
}
