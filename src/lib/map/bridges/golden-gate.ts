// The Golden Gate Bridge, built from the table of sizes.
import { spans } from './golden-gate-spans';
import { towers } from './golden-gate-towers';
import { BridgeBuilder, type BridgeMesh } from './parts';

export function goldenGate(): BridgeMesh {
  const b = new BridgeBuilder();
  towers(b);
  spans(b);
  return b.finish();
}
