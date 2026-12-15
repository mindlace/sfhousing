import type { Claim } from '../lib/claim';
import { allClaims, readEvidenceManifest } from '../lib/evidence';
import { buildIndex, type Index } from '../group/things';
import { readLots } from '../lots/run';
import { gather, type ThingClaims } from './gather';

const BATCH = 20_000;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The committed evidence in one pass: the grouping's index and the held claims by thing key, each
 * thing's claims sorted by id. `history ask` and `history` both read it here, so the requests the
 * one sends are the ones the other looks answers up for. `onClaim` sees every claim once.
 */
export function loadThings(
  dataDir: string,
  onClaim?: (c: Claim) => void
): { index: Index; things: Map<string, ThingClaims> } {
  readEvidenceManifest(dataDir);
  const things = new Map<string, ThingClaims>();
  let batch: Claim[] = [];
  const flush = (): void => {
    for (const [key, t] of gather(batch)) {
      const have = things.get(key);
      if (have) have.claims.push(...t.claims);
      else things.set(key, t);
    }
    batch = [];
  };
  function* feed(): Generator<Claim> {
    for (const c of allClaims(dataDir)) {
      onClaim?.(c);
      batch.push(c);
      if (batch.length >= BATCH) flush();
      yield c;
    }
  }
  const index = buildIndex(feed(), readLots(dataDir));
  flush();
  for (const t of things.values()) t.claims.sort((a, b) => cmp(a.id, b.id));
  return { index, things };
}
